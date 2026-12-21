import { apiError, rateLimited, resultResponse } from "@/lib/http";
import { notifyAfterCommit, notifyTaskChange } from "@/lib/notify";
import { requireTask } from "@/lib/route-guards";
import { MAX_ATTACHMENT_BYTES, projectStorageFull, setTaskFile } from "@/lib/tasks";
import type { ProjectAccess, TaskResult } from "@/lib/types";
import {
  ATTACHMENT_TOO_LARGE, PROJECT_STORAGE_FULL, UPLOAD_RATE_LIMIT, UPLOAD_RATE_WINDOW_MS, UPLOAD_TOO_FREQUENT, uploadBodyTooLarge,
  uploadRateKey,
} from "@/lib/upload-limits";

type Context = { params: Promise<{ id: string }> };

/** 첨부 변경은 "수정"으로 알린다(바뀐 게 있을 때만). */
async function respond(access: ProjectAccess, taskId: string, result: TaskResult<{ changed: boolean }>) {
  if (result.ok && result.value.changed) await notifyAfterCommit(() => notifyTaskChange({ actor: access.user, taskId, verbs: ["update"] }));
  return resultResponse(result);
}

/** 첨부 파일 바꾸기 — multipart 의 `file` 필드. 첨부가 없던 할 일에는 새로 붙는다. */
export async function PUT(request: Request, context: Context) {
  const found = await requireTask((await context.params).id);
  if (found instanceof Response) return found;
  // formData() 는 본문 전체를 메모리에 받으므로, 밝힌 길이가 한도를 넘으면 읽지 않고 끊는다(길이를 안 밝히면 앞단 Caddy 의 60MB 가 막는다).
  if (uploadBodyTooLarge(request.headers.get("content-length"))) return apiError(ATTACHMENT_TOO_LARGE, 413);
  const form = await request.formData().catch(() => null);
  const uploaded = form?.get("file");
  if (!(uploaded instanceof File) || uploaded.size === 0) return apiError("올릴 파일을 선택해 주세요.");
  if (uploaded.size > MAX_ATTACHMENT_BYTES) return apiError(ATTACHMENT_TOO_LARGE, 413);
  const { access, task } = found;
  if (await projectStorageFull(access.projectId, uploaded.size, task.id)) return apiError(PROJECT_STORAGE_FULL, 413);
  // 할 일 만들기(POST /api/projects/[id]/tasks)의 첨부와 같은 칸으로 센다 — 용량이 차서 거절한 것은 세지 않는다.
  if (rateLimited(uploadRateKey(access.user.id), UPLOAD_RATE_LIMIT, UPLOAD_RATE_WINDOW_MS)) return apiError(UPLOAD_TOO_FREQUENT, 429);
  const file = { name: uploaded.name, type: uploaded.type, bytes: Buffer.from(await uploaded.arrayBuffer()) };
  return respond(access, task.id, await setTaskFile(access, task.id, file));
}

/** 첨부 파일 지우기. */
export async function DELETE(_request: Request, context: Context) {
  const found = await requireTask((await context.params).id);
  if (found instanceof Response) return found;
  return respond(found.access, found.task.id, await setTaskFile(found.access, found.task.id, null));
}
