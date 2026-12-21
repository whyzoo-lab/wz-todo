"use client";

import { useState } from "react";
import { ChevronDown } from "lucide-react";
import type { TaskListProps } from "@/components/StageColumn";
import { TaskCard } from "@/components/TaskCard";
import type { TaskView } from "@/lib/types";

const storageKey = (stageId: string) => `wztodo:completed-open:${stageId}`;

/** 펼침 상태는 카드(단계)마다 이 기기에 기억한다. 저장소를 못 쓰면(사생활 보호 창 등) 접힌 채로 시작한다. */
function readOpen(stageId: string): boolean {
  try {
    return window.localStorage.getItem(storageKey(stageId)) === "1";
  } catch {
    return false;
  }
}

function writeOpen(stageId: string, open: boolean) {
  try {
    if (open) window.localStorage.setItem(storageKey(stageId), "1");
    else window.localStorage.removeItem(storageKey(stageId));
  } catch {
    // 기억하지 못해도 지금 화면에는 반영된다.
  }
}

/**
 * 카드 맨 아래 "완료된 항목 (n)". 누르면 그 아래로 완료된 할 일(최근에 끝낸 것부터)이 펼쳐진다.
 * 체크를 풀면 위 목록으로 돌아간다. 완료된 할 일은 끌지 않는다. n=0 이면 아무것도 그리지 않는다.
 */
export function CompletedTasks({ stage, doneIds, tasksById, members, onOpen, onToggleDone, onRename }: TaskListProps) {
  const [open, setOpen] = useState(() => readOpen(stage.id));
  const tasks = doneIds.map((id) => tasksById.get(id)).filter((task): task is TaskView => Boolean(task));
  if (tasks.length === 0) return null;
  const listId = `completed-${stage.id}`;

  function toggle() {
    setOpen(!open);
    writeOpen(stage.id, !open);
  }

  return (
    <div className="completed-tasks">
      <button type="button" className="completed-toggle" aria-expanded={open} aria-controls={listId} onClick={toggle}>
        <ChevronDown size={16} aria-hidden="true" className="completed-chevron" />
        완료된 항목 ({tasks.length})
      </button>
      {open && (
        <div className="completed-list" id={listId}>
          {tasks.map((task) => (
            <TaskCard
              key={task.id}
              task={task}
              members={members}
              onOpen={() => onOpen(task.id)}
              onToggleDone={() => onToggleDone(task)}
              onRename={(title) => onRename(task, title)}
            />
          ))}
        </div>
      )}
    </div>
  );
}
