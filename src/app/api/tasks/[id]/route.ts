import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, resultResponse } from "@/lib/http";
import { notifyAfterCommit, notifyTaskChange } from "@/lib/notify";
import { requireTask } from "@/lib/route-guards";
import { setCompleted, softDeleteTask, updateTask } from "@/lib/tasks";
import type { TaskVerb } from "@/lib/types";

type Context = { params: Promise<{ id: string }> };

const patchSchema = z
  .object({
    title: z.string().trim().min(1, "제목을 입력해 주세요.").max(200, "제목은 200자까지 쓸 수 있습니다.").optional(),
    content: z.string().max(5000, "내용은 5000자까지 쓸 수 있습니다.").optional(),
    linkUrl: z.string().max(1000, "링크가 너무 깁니다.").nullable().optional(),
    dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "마감일은 YYYY-MM-DD 형식이어야 합니다.").nullable().optional(),
    assigneeIds: z.array(z.string().min(1).max(100)).max(100).optional(),
    completed: z.boolean().optional(),
  })
  .refine((value) => Object.values(value).some((field) => field !== undefined), "변경할 내용이 없습니다.");

export async function PATCH(request: Request, context: Context) {
  const found = await requireTask((await context.params).id);
  if (found instanceof Response) return found;
  const parsed = patchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apiError(parsed.error.issues[0]?.message ?? "변경할 정보를 확인해 주세요.");
  const { completed, ...patch } = parsed.data;
  const { access, task } = found;

  let newlyAssigned: string[] = [];
  const verbs: TaskVerb[] = [];
  const notifyChanges = () => notifyAfterCommit(() => notifyTaskChange({ actor: access.user, taskId: task.id, verbs, newlyAssigned }));
  if (Object.values(patch).some((field) => field !== undefined)) {
    const updated = await updateTask(access, task.id, patch);
    if (!updated.ok) return resultResponse(updated);
    newlyAssigned = updated.value.newlyAssigned;
    if (updated.value.changed) verbs.push("update");
  }
  if (completed !== undefined) {
    const result = await setCompleted(access, task.id, completed);
    if (!result.ok) {
      // 앞의 수정은 이미 저장됐다 — 그 알림은 보낸다.
      if (verbs.length > 0) await notifyChanges();
      return resultResponse(result);
    }
    if (result.value.changed) verbs.push(completed ? "complete" : "reopen");
  }
  if (verbs.length > 0) await notifyChanges();
  return NextResponse.json({ ok: true, newlyAssigned });
}

export async function DELETE(_request: Request, context: Context) {
  const found = await requireTask((await context.params).id);
  if (found instanceof Response) return found;
  const { access, task } = found;
  const result = await softDeleteTask(access, task.id);
  if (result.ok) await notifyAfterCommit(() => notifyTaskChange({ actor: access.user, taskId: task.id, verbs: ["delete"] }));
  return resultResponse(result);
}
