// 프로젝트 보드 데이터를 서버와 맞추는 규칙(불러오기 순서·실시간 다시 붙기). 브라우저와 테스트가 함께 쓰는 순수 계산이다.

/** 불러오기 한 번의 표. seq 는 시작 순서, epoch 는 그때까지 성공한 변경 수. */
export type LoadTicket = { seq: number; epoch: number };
/** apply: 화면에 반영 / drop: 더 새것이 이미 반영됐으니 버림 / reload: 그 사이 변경이 성공했으니 버리고 다시 불러옴. */
export type LoadVerdict = "apply" | "drop" | "reload";

/**
 * 불러오기 응답을 반영해도 되는지 판정한다.
 * - 늦게 도착한 옛 응답(이미 반영한 것보다 먼저 시작한 것)은 버린다.
 * - 시작한 뒤에 변경(체크·옮기기 등)이 성공했다면, 그 응답은 변경 전 상태일 수 있으므로 버리고 다시 불러온다 —
 *   성공한 변경이 화면에서 잠깐 되돌아가 보이지 않게.
 */
export function createLoadGate() {
  let started = 0;
  let applied = 0;
  let epoch = 0;
  return {
    begin(): LoadTicket {
      started += 1;
      return { seq: started, epoch };
    },
    /** 변경이 서버에 저장됐다(성공한 응답을 받았다). */
    committed() {
      epoch += 1;
    },
    settle(ticket: LoadTicket): LoadVerdict {
      if (ticket.seq <= applied) return "drop";
      if (ticket.epoch < epoch) return "reload";
      applied = ticket.seq;
      return "apply";
    },
  };
}

export const RECONNECT_MIN_MS = 3_000;
export const RECONNECT_MAX_MS = 30_000;

/** 실시간 연결이 닫힌 뒤 다시 붙기까지 기다릴 시간: 처음 3초, 실패할 때마다 두 배, 최대 30초. */
export function nextReconnectDelay(previous: number | null): number {
  return previous === null ? RECONNECT_MIN_MS : Math.min(previous * 2, RECONNECT_MAX_MS);
}
