"use client";

import { useEffect } from "react";
import { RefreshCw } from "lucide-react";
import { clientErrorReport, sendClientError } from "@/lib/client-errors";

/** 화면을 그리다 난 오류(보드 밖). 서버 로그로 보고하고 한국어 안내 + 다시 시도 단추를 보인다(Next 기본 영어 화면 대신). */
export default function AppError({ error, unstable_retry }: { error: Error & { digest?: string }; unstable_retry: () => void }) {
  useEffect(() => {
    sendClientError(clientErrorReport(error, error.digest ? `digest ${error.digest}` : null, window.location.pathname));
  }, [error]);
  return (
    <section className="page-section">
      <div className="dashboard-empty" role="alert">
        <h2>화면을 불러오지 못했어요</h2>
        <p>저장된 내용은 그대로예요. 다시 시도해 주세요.</p>
        <div className="board-error-actions">
          <button type="button" className="primary-button compact" onClick={() => unstable_retry()}>
            <RefreshCw size={16} aria-hidden="true" /> 다시 시도
          </button>
        </div>
      </div>
    </section>
  );
}
