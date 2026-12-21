"use client";

import { Component, Fragment, type ErrorInfo, type ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import { autoRecovery, clientErrorReport, sendClientError } from "@/lib/client-errors";

type Props = { children: ReactNode };
type State = { failed: boolean; generation: number };

/**
 * 프로젝트 보드를 감싸는 오류 경계. 보드를 그리다 오류가 나면(끌기 도중의 일시적 오류 등) 서버 로그로 보고하고
 * 보드를 새로 그린다(데이터도 다시 불러온다) — 페이지 전체가 "This page couldn't load" 로 바뀌지 않게.
 * 30초 안에 세 번 넘게 되풀이되면 멈추고 다시 불러오기 단추를 보인다.
 */
export class BoardErrorBoundary extends Component<Props, State> {
  state: State = { failed: false, generation: 0 };
  private times: number[] = [];

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    sendClientError(clientErrorReport(error, info.componentStack, window.location.pathname));
    const decision = autoRecovery(this.times, Date.now());
    this.times = decision.times;
    if (decision.recover) this.setState((state) => ({ failed: false, generation: state.generation + 1 }));
  }

  render() {
    if (!this.state.failed) return <Fragment key={this.state.generation}>{this.props.children}</Fragment>;
    return (
      <section className="page-section">
        <div className="dashboard-empty" role="alert">
          <h2>보드를 그리다 문제가 생겼어요</h2>
          <p>저장된 내용은 그대로예요. 다시 불러와 주세요.</p>
          <div className="board-error-actions">
            <button type="button" className="primary-button compact" onClick={() => window.location.reload()}>
              <RefreshCw size={16} aria-hidden="true" /> 다시 불러오기
            </button>
          </div>
        </div>
      </section>
    );
  }
}
