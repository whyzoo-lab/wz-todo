import { get } from "@/lib/db";
import { apiError } from "@/lib/http";
import { getProjectAccess } from "@/lib/permissions";
import { requireUser } from "@/lib/route-guards";
import { isInlineViewable, openUpload, safeMimeType } from "@/lib/storage";

type Context = { params: Promise<{ id: string }> };

const NOT_FOUND = "파일을 찾을 수 없습니다.";

export async function GET(_request: Request, context: Context) {
  const { id } = await context.params;
  // 로그인부터 본다 — 로그인하지 않은 요청은 DB 를 건드리지 않는다(401).
  const user = await requireUser();
  if (user instanceof Response) return user;
  // 주소의 %00 은 NUL 로 풀린다. PostgreSQL 은 글자 칸의 NUL 을 오류(500)로 거절하므로 조회 전에 없는 파일로 답한다.
  if (id.includes("\u0000")) return apiError(NOT_FOUND, 404);
  const file = await get<{ project_id: string; original_name: string; stored_name: string; mime_type: string }>(
    "SELECT project_id, original_name, stored_name, mime_type FROM files WHERE id = ?", id,
  );
  if (!file) return apiError(NOT_FOUND, 404);
  // 프로젝트에 접근할 수 있는 사람만. 없는 파일과 접근 불가는 같은 404 로 답해 존재를 흘리지 않는다.
  const access = await getProjectAccess(file.project_id, user);
  if (!access) return apiError(NOT_FOUND, 404);
  // 삭제 표시된 할 일에 붙은 파일은 관리자만 본다.
  if (!access.isSiteAdmin) {
    const trashed = await get("SELECT 1 AS found FROM tasks WHERE file_id = ? AND deleted_at IS NOT NULL", id);
    if (trashed) return apiError(NOT_FOUND, 404);
  }
  let opened: Awaited<ReturnType<typeof openUpload>>;
  try {
    opened = await openUpload(file.stored_name);
  } catch {
    return apiError("파일을 불러올 수 없습니다.", 404);
  }
  // mime_type 은 올린 사람이 정한 값이라 먼저 검사하고, 허용 목록 밖은 모두 내려받기로 강제한다 —
  // 올린 .html·.svg 가 우리 출처에서 실행되면 안 된다.
  const mimeType = safeMimeType(file.mime_type);
  const inline = isInlineViewable(mimeType);
  const headers: Record<string, string> = {
    "Content-Type": mimeType,
    "Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(file.original_name)}`,
    "Content-Security-Policy": "sandbox;",
    "Cache-Control": "private, max-age=300",
    "X-Content-Type-Options": "nosniff",
  };
  if (opened.size !== null) headers["Content-Length"] = String(opened.size);
  // 파일 전체를 메모리에 올리지 않고 디스크에서 흘려 보낸다(파일당 한도 MAX_ATTACHMENT_BYTES 까지의 첨부를 여럿이 동시에 받아도 요청마다 조각만 잡힌다).
  return new Response(opened.stream, { headers });
}
