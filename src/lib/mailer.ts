import nodemailer from "nodemailer";

// 메일 보내기. next/headers 를 쓰지 않는다.
// - 운영: SMTP(같은 서버의 docker-mailserver, 127.0.0.1:587 STARTTLS). 127.0.0.1 로 붙어도 인증서 이름은
//   SMTP_TLS_SERVERNAME(mail.example.com)으로 확인한다 — 인증서 검증은 끄지 않는다.
// - 개발: MAIL_TRANSPORT=log 면 실제로 보내지 않고 서버 로그에 받는 사람·제목·본문을 남긴다(초대 토큰은 앞 8자만).
// - 설정이 없으면 보내지 않고 false. 보내기 실패도 던지지 않고 false — 메일은 초대를 막지도 되돌리지도 않는다.
// SMTP 비밀번호는 어떤 로그에도 남기지 않는다.

export type OutgoingMail = { to: string; subject: string; text: string; html: string };
/** 테스트가 끼워 넣는 전송기와 같은 모양(nodemailer Transporter 의 sendMail 일부). */
export type MailTransport = { sendMail(mail: OutgoingMail & { from: string }): Promise<unknown> };

export type MailSettings =
  | { mode: "smtp"; host: string; port: number; user: string | null; pass: string | null; from: string; servername: string | null }
  | { mode: "log"; from: string }
  | { mode: "off" };

type Env = Record<string, string | undefined>;

export const MAIL_TIMEOUT_MS = 15_000;
const DEV_FROM = "WZ todo <noreply@localhost>";

/** env 파일에 따옴표째 적혀 그대로 들어온 값(`"WZ todo <…>"`)의 바깥 따옴표를 벗긴다. */
function unquote(value: string | undefined): string {
  const trimmed = (value ?? "").trim();
  const match = /^(["'])(.*)\1$/.exec(trimmed);
  return match ? match[2].trim() : trimmed;
}

export function readMailSettings(env: Env = process.env): MailSettings {
  const host = unquote(env.SMTP_HOST);
  const port = Number(unquote(env.SMTP_PORT));
  const from = unquote(env.MAIL_FROM);
  const user = unquote(env.SMTP_USER);
  const pass = unquote(env.SMTP_PASS);
  // 개발에서 log 를 고르면 SMTP 설정이 있어도 실제로 보내지 않는다. 운영에서는 log 를 무시한다.
  if (unquote(env.MAIL_TRANSPORT) === "log" && env.NODE_ENV !== "production") return { mode: "log", from: from || DEV_FROM };
  const smtpReady = host !== "" && Number.isInteger(port) && port > 0 && port < 65_536 && from !== "" && (user === "") === (pass === "");
  if (!smtpReady) return { mode: "off" };
  return { mode: "smtp", host, port, user: user || null, pass: pass || null, from, servername: unquote(env.SMTP_TLS_SERVERNAME) || null };
}

/** 로그에 남기는 글에서 초대 토큰을 앞 8자만 남기고 가린다. */
export function redactInviteTokens(text: string): string {
  return text.replace(/(\/invite\/)([A-Za-z0-9_-]{8})[A-Za-z0-9_-]*/g, "$1$2…");
}

let injected: { transport: MailTransport; from: string } | null = null;

/** 테스트용: 전송기를 바꿔 끼운다(null 이면 env 설정으로 돌아간다). */
export function setMailTransport(transport: MailTransport | null, from = "WZ todo <noreply@example.test>"): void {
  injected = transport ? { transport, from } : null;
}

// SMTP 전송기는 설정이 같으면 다시 쓴다(설정이 바뀌면 새로 만든다). 키에는 비밀번호를 넣지 않는다.
let smtpCache: { key: string; transport: MailTransport } | null = null;

function smtpTransport(settings: Extract<MailSettings, { mode: "smtp" }>): MailTransport {
  const key = [settings.host, settings.port, settings.user ?? "", settings.servername ?? ""].join("|");
  if (smtpCache?.key === key) return smtpCache.transport;
  const transport = nodemailer.createTransport({
    host: settings.host,
    port: settings.port,
    secure: settings.port === 465,
    // 587 은 STARTTLS 가 반드시 되어야 한다 — 암호화 없이 로그인 정보를 보내지 않는다.
    requireTLS: settings.port !== 465,
    auth: settings.user && settings.pass ? { user: settings.user, pass: settings.pass } : undefined,
    tls: settings.servername ? { servername: settings.servername } : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: MAIL_TIMEOUT_MS,
  });
  smtpCache = { key, transport };
  return transport;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`메일 서버가 ${ms}ms 안에 답하지 않았습니다.`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** 보냈으면 true. 설정이 없거나, 실패하거나, 제한 시간(기본 15초)을 넘기면 false — 던지지 않는다. */
export async function sendMail(mail: OutgoingMail, options: { timeoutMs?: number } = {}): Promise<boolean> {
  const timeoutMs = options.timeoutMs ?? MAIL_TIMEOUT_MS;
  let transport: MailTransport;
  let from: string;
  if (injected) {
    ({ transport, from } = injected);
  } else {
    const settings = readMailSettings();
    if (settings.mode === "off") {
      console.warn("메일 설정(SMTP_HOST·SMTP_PORT·MAIL_FROM)이 없어 메일을 보내지 않았습니다.");
      return false;
    }
    if (settings.mode === "log") {
      console.info(`[메일:log] 받는 사람 ${mail.to}\n제목: ${mail.subject}\n${redactInviteTokens(mail.text)}`);
      return true;
    }
    transport = smtpTransport(settings);
    from = settings.from;
  }
  try {
    await withTimeout(transport.sendMail({ ...mail, from }), timeoutMs);
    return true;
  } catch (error) {
    // 오류 문구에는 비밀번호가 들어 있지 않다(nodemailer 는 AUTH 응답 코드만 싣는다). 그래도 본문·토큰은 찍지 않는다.
    console.error("메일을 보내지 못했습니다.", error instanceof Error ? redactInviteTokens(error.message) : "알 수 없는 오류");
    return false;
  }
}
