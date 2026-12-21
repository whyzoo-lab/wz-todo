import { apiError, rateLimited, resultResponse } from "@/lib/http";
import { notifyAfterCommit, notifyTaskChange } from "@/lib/notify";
import { requireProject } from "@/lib/route-guards";
import { createTask, MAX_ATTACHMENT_BYTES, projectStorageFull } from "@/lib/tasks";
import {
  ATTACHMENT_TOO_LARGE, PROJECT_STORAGE_FULL, UPLOAD_RATE_LIMIT, UPLOAD_RATE_WINDOW_MS, UPLOAD_TOO_FREQUENT, uploadBodyTooLarge,
  uploadRateKey,
} from "@/lib/upload-limits";

type Context = { params: Promise<{ id: string }> };

const text = (form: FormData, key: string) => {
  const value = form.get(key);
  return typeof value === "string" ? value : undefined;
};

/** 할 일 만들기 — multipart(첨부 파일을 함께 받는다). */
export async function POST(request: Request, context: Context) {
  const access = await requireProject((await context.params).id);
  if (access instanceof Response) return access;
  if (rateLimited(`task:${access.user.id}`, 30, 60_000)) return apiError("할 일을 너무 빠르게 만들고 있습니다.", 429);

  // formData() 는 본문 전체를 메모리에 받으므로, 밝힌 길이가 한도를 넘으면 읽지 않고 끊는다(길이를 안 밝히면 앞단 Caddy 의 60MB 가 막는다).
  if (uploadBodyTooLarge(request.headers.get("content-length"))) return apiError(ATTACHMENT_TOO_LARGE, 413);
  const form = await request.formData().catch(() => null);
  if (!form) return apiError("할 일 정보를 확인해 주세요.");
  const uploaded = form.get("file");
  const file = uploaded instanceof File && uploaded.size > 0 ? uploaded : null;
  if (file) {
    if (file.size > MAX_ATTACHMENT_BYTES) return apiError(ATTACHMENT_TOO_LARGE, 413);
    if (await projectStorageFull(access.projectId, file.size)) return apiError(PROJECT_STORAGE_FULL, 413);
    // 업로드 횟수는 첨부 바꾸기(PUT /api/tasks/[id]/file)와 같은 칸으로 센다 — 첨부 없는 할 일 만들기와 용량이 차서 거절한 것은 세지 않는다.
    if (rateLimited(uploadRateKey(access.user.id), UPLOAD_RATE_LIMIT, UPLOAD_RATE_WINDOW_MS)) return apiError(UPLOAD_TOO_FREQUENT, 429);
  }

  const rawLink = text(form, "linkUrl")?.trim();
  const rawDue = text(form, "dueDate")?.trim();
  const assigneeIds = form.getAll("assigneeIds").filter((value): value is string => typeof value === "string" && value !== "");
  const result = await createTask(access, {
    stageId: text(form, "stageId") ?? "",
    title: text(form, "title") ?? "",
    content: text(form, "content"),
    linkUrl: rawLink ? rawLink : null,
    dueDate: rawDue ? rawDue : null,
    assigneeIds,
    file: file ? { name: file.name, type: file.type, bytes: Buffer.from(await file.arrayBuffer()) } : undefined,
  });
  if (result.ok) {
    await notifyAfterCommit(() => notifyTaskChange({ actor: access.user, taskId: result.value, verbs: ["create"], newlyAssigned: assigneeIds }));
  }
  return resultResponse(result, (id) => ({ id }), 201);
}
