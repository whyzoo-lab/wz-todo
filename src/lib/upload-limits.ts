// 첨부 올리기의 한도와 안내 문구. 화면(TaskSheetFields)도 import 하므로 서버 모듈을 import 하지 않는다.
import { MAX_ATTACHMENT_BYTES } from "@/lib/attachments";

/** 화면·오류 문구에 쓰는 파일당 한도("50MB") — 숫자를 따로 적지 않는다. */
export const MAX_ATTACHMENT_LABEL = `${MAX_ATTACHMENT_BYTES / 1024 / 1024}MB`;
export const ATTACHMENT_TOO_LARGE = `파일은 최대 ${MAX_ATTACHMENT_LABEL}까지 올릴 수 있습니다.`;

/** multipart 본문에서 파일 밖(경계·머리·제목 같은 다른 칸)에 허용하는 여유. */
export const UPLOAD_BODY_SLACK_BYTES = 1024 * 1024;

/**
 * 본문을 읽기 전에 Content-Length 만 보고 끊을지. 밝힌 길이가 파일 한도 + 여유를 넘을 때만 true.
 * 길이가 없거나(청크 전송) 알아볼 수 없으면 false — 그때는 읽은 뒤 파일 크기로 다시 본다(앞단 Caddy 가 60MB 에서 자른다).
 */
export function uploadBodyTooLarge(contentLength: string | null): boolean {
  if (!contentLength || !/^\d+$/.test(contentLength.trim())) return false;
  return Number(contentLength) > MAX_ATTACHMENT_BYTES + UPLOAD_BODY_SLACK_BYTES;
}

/** 프로젝트 하나의 첨부 합계 상한(휴지통에 있는 할 일의 첨부도 디스크에 남아 있으므로 함께 센다). */
export const PROJECT_STORAGE_LIMIT_BYTES = 5 * 1024 * 1024 * 1024;
export const PROJECT_STORAGE_FULL =
  `이 프로젝트의 첨부 용량(${PROJECT_STORAGE_LIMIT_BYTES / 1024 / 1024 / 1024}GB)이 다 찼습니다. 쓰지 않는 첨부를 지운 뒤 다시 올려 주세요.`;

/** 회원 한 사람이 두 업로드 길(할 일 만들기·첨부 바꾸기)을 합쳐 10분에 올릴 수 있는 파일 수. 파일이 실제로 있을 때만 센다. */
export const UPLOAD_RATE_LIMIT = 20;
export const UPLOAD_RATE_WINDOW_MS = 10 * 60_000;
export const uploadRateKey = (userId: string) => `upload:${userId}`;
export const UPLOAD_TOO_FREQUENT = "파일을 너무 자주 올리고 있습니다. 잠시 뒤에 다시 올려 주세요.";
