// 초대 메일 본문(한국어 HTML + 텍스트). 외부 이미지·스타일시트 없이 인라인 스타일만 쓴다 — 메일 앱이 막지 않고, 열어 봤는지 추적하지 않는다.
// 프로젝트 이름·초대한 사람 이름은 회원이 쓴 글이라 HTML 에 넣기 전에 반드시 이스케이프한다.

export type InviteMailInput = {
  kind: "invited" | "member-added";
  projectTitle: string;
  inviterName: string;
  /** 초대 링크(가입) 또는 프로젝트 링크(이미 계정이 있을 때). APP_ORIGIN 으로 만든 절대 주소. */
  link: string;
  /** 초대장 만료 시각(ISO). 이미 계정이 있어 바로 멤버가 됐으면 null. */
  expiresAt: string | null;
  /** 초대장(invited)인데 이 주소로 승인을 기다리는 계정이 있으면 "승인 뒤 로그인해 링크로" 한 줄을 덧붙인다. */
  pendingApproval?: boolean;
};

export type InviteMail = { subject: string; text: string; html: string };

// 숫자만 꺼내 한국어로 직접 잇는다 — 런타임의 ICU 데이터에 따라 ko-KR 의 오전/오후가 AM/PM 으로 나오기도 한다.
const seoulParts = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Seoul", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit", hourCycle: "h23",
});

/** "2026년 11월 3일 오후 3:00" (서울 시각). */
export function formatKoreanDateTime(iso: string): string {
  const parts = Object.fromEntries(seoulParts.formatToParts(new Date(iso)).map((part) => [part.type, part.value]));
  const hour = Number(parts.hour) % 24;
  const clock = `${hour < 12 ? "오전" : "오후"} ${hour % 12 === 0 ? 12 : hour % 12}:${parts.minute}`;
  return `${parts.year}년 ${parts.month}월 ${parts.day}일 ${clock}`;
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] ?? ch);
}

/** 제목 줄에 들어가는 글은 한 줄로(헤더 줄바꿈 금지). */
const oneLine = (value: string) => value.replace(/[\r\n]+/g, " ").trim();

export function buildInviteMail(input: InviteMailInput): InviteMail {
  const project = oneLine(input.projectTitle);
  const inviter = oneLine(input.inviterName);
  const invited = input.kind === "invited";

  const subject = invited
    ? `[WZ todo] ${inviter}님이 '${project}' 프로젝트에 초대했어요`
    : `[WZ todo] ${inviter}님이 '${project}' 프로젝트 멤버로 추가했어요`;
  const lead = invited
    ? `${inviter}님이 WZ todo 의 '${project}' 프로젝트에 초대했어요.`
    : `${inviter}님이 WZ todo 의 '${project}' 프로젝트 멤버로 추가했어요.`;
  const guide = invited
    ? "아래 링크를 열어 이 이메일 주소로 가입하면 바로 프로젝트 팀원이 돼요. 이미 계정이 있다면 로그인한 뒤 참여할 수 있어요."
    : "아래 링크로 들어가 로그인하면 프로젝트를 바로 볼 수 있어요.";
  const notes = [
    invited && input.expiresAt ? `이 초대 링크는 ${formatKoreanDateTime(input.expiresAt)}까지 쓸 수 있고, 한 번 쓰면 사라져요.` : null,
    invited && input.pendingApproval
      ? "이 주소로 가입 신청한 계정이 승인을 기다리고 있다면, 관리자가 승인한 뒤 로그인해 이 링크를 열어 주세요."
      : null,
    "초대받을 일이 없었다면 이 메일은 무시해도 돼요.",
  ].filter((note): note is string => note !== null);
  const button = invited ? "초대 받고 가입하기" : "프로젝트 열기";

  const text = [lead, "", guide, "", `${button}: ${input.link}`, "", ...notes, "", "— WZ todo"].join("\n");

  const href = escapeHtml(input.link);
  const html = `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:24px;background:#f4f6fa;font-family:'Apple SD Gothic Neo','Malgun Gothic',sans-serif;color:#1f2937">
<div style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:12px;padding:28px">
<p style="margin:0 0 6px;font-size:13px;color:#64748b">WZ todo</p>
<h1 style="margin:0 0 16px;font-size:20px;line-height:1.4">${escapeHtml(lead)}</h1>
<p style="margin:0 0 24px;font-size:15px;line-height:1.6">${escapeHtml(guide)}</p>
<p style="margin:0 0 24px"><a href="${href}" style="display:inline-block;padding:12px 20px;border-radius:8px;background:#2f6df0;color:#ffffff;font-weight:700;text-decoration:none">${escapeHtml(button)}</a></p>
<p style="margin:0 0 16px;font-size:13px;line-height:1.6;color:#475569;word-break:break-all">버튼이 열리지 않으면 이 주소를 붙여 넣으세요:<br>${href}</p>
${notes.map((note) => `<p style="margin:0 0 6px;font-size:13px;line-height:1.6;color:#64748b">${escapeHtml(note)}</p>`).join("\n")}
</div>
</body></html>`;

  return { subject, text, html };
}
