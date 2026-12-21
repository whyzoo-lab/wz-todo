"use client";

import { createContext, useContext } from "react";
import { labelsOfTask } from "@/lib/board-view";
import { labelDisplayName, labelStyle } from "@/lib/label-colors";
import type { LabelView } from "@/lib/types";

/** 보드의 라벨 목록 — 할 일 줄마다 props 로 내려 보내지 않으려고 context 로 둔다(ProjectBoard 가 채운다). */
export const BoardLabelsContext = createContext<LabelView[]>([]);

/**
 * 할 일 줄 제목 위의 얇은 색 막대(Trello 처럼 라벨마다 하나). 단추가 아니라 표시라서 누를 수 없고,
 * 이름은 마우스를 올리면(title) 보이고 화면 낭독기는 묶음 이름으로 읽는다. 붙은 라벨이 없으면 아무것도 그리지 않는다.
 */
export function LabelBars({ labelIds }: { labelIds: string[] }) {
  const labels = labelsOfTask({ labelIds }, useContext(BoardLabelsContext));
  if (labels.length === 0) return null;
  const names = labels.map(labelDisplayName);
  return (
    <span className="task-card-labels" role="img" aria-label={`라벨: ${names.join(", ")}`}>
      {labels.map((label, index) => (
        <span key={label.id} className="label-bar" style={labelStyle(label.color)} title={names[index]} />
      ))}
    </span>
  );
}
