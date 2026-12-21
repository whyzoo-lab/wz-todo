import { requireProject } from "@/lib/route-guards";
import { supportsRealtimePush } from "@/lib/runtime";
import { projectEventStream } from "@/lib/sse";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

/**
 * 프로젝트 채널: 이 프로젝트가 바뀔 때마다 `data: {"type":"update"}` 를 보낸다(내용은 없다 — 받으면 다시 불러온다).
 * 스트림이 열려 있는 동안 이 회원은 "보고 있는 사람"이다 — 열 때와 보는 사람이 바뀔 때 `{"type":"presence","users":[…]}` 를 보낸다.
 * 멤버에서 빠지거나 프로젝트가 지워지면 다음 신호를 보내기 전에 닫힌다(projectEventStream).
 */
export async function GET(request: Request, context: Context) {
  // 프로세스 내 pub/sub 은 다른 인스턴스에 닿지 않는다 — 서버리스에서는 클라이언트가 주기적으로 불러온다.
  if (!supportsRealtimePush()) return new Response(null, { status: 501 });
  const access = await requireProject((await context.params).id);
  if (access instanceof Response) return access;
  return projectEventStream(access, request.signal);
}
