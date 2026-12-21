// 서버가 뜰 때 한 번 불린다(Next.js instrumentation). 실제 일은 instrumentation-node.ts 에 있다:
// 운영 설정 점검, 삭제 표시된 지 30일이 지난 할 일을 기동 때 한 번·이후 6시간마다 지우기.
// Edge 런타임에서는 DB·파일 시스템·process.exit 를 쓸 수 없으므로 Node.js 일 때만 가져온다.

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { registerNode } = await import("./instrumentation-node");
    await registerNode();
  }
}
