"use client";

import { firstStep, type AgentReceipt, type AgentReply } from "@/lib/agent-types";
import { relativeDay } from "@/lib/dates";

export default function AgentPlan({ reply, receipt, undone, disabled, mayBeQuestion, onApply, onUndo, onDismiss, onAskNotes, onOpenDay }: { reply: AgentReply; receipt?: AgentReceipt; undone?: boolean; disabled: boolean; mayBeQuestion: boolean; onApply: () => void; onUndo: () => void; onDismiss: () => void; onAskNotes: () => void; onOpenDay: (day: string) => void }) {
  if (reply.kind === "clarification") return <div className="chat-answer agent-plan"><p className="chat-answer-text">{reply.summary}</p><div className="agent-actions"><button className="button secondary" disabled={disabled} onClick={onAskNotes}>Look in my notes</button></div></div>;
  const first = firstStep(reply), day = relativeDay(reply.date);
  const tasks = reply.kind === "task_draft" ? (reply.draftTasks ?? []).map((task) => ({ id: task.id, title: task.title, minutes: 0, movesFrom: null }))
    : reply.items.map((item) => ({ id: item.taskId, title: item.title, minutes: item.minutes, movesFrom: item.previousDate === reply.date ? null : item.previousDate }));
  const count = (tasks: number) => `${tasks} task${tasks === 1 ? "" : "s"}`;
  return <div className="chat-answer agent-plan">
    <ol className="agent-items">{tasks.map((task, i) => <li key={task.id} className={i ? undefined : "agent-first"}>
      {!i && <small>Start here</small>}<strong>{task.title}</strong>{!!task.minutes && <span>{task.minutes} min</span>}
      {!i && first?.reason && <p>{first.reason}</p>}{task.movesFrom && <small>Moves from {relativeDay(task.movesFrom)}</small>}
    </li>)}</ol>
    <div className="agent-actions">{receipt ? <><p role="status">{undone ? "Undone." : `${count(receipt.tasks)} added to ${day}.`}</p>{!undone && <><button className="button secondary" onClick={() => onOpenDay(receipt.date)}>Show {day}</button><button className="button secondary" disabled={disabled} onClick={onUndo}>Undo</button></>}</>
      : reply.token ? <><button className="button primary" disabled={disabled || Date.now() > Date.parse(reply.expiresAt!)} onClick={onApply}>Add to {day}</button><button className="button secondary" disabled={disabled} onClick={onDismiss}>No thanks</button>{mayBeQuestion && reply.kind === "task_draft" && <button className="button secondary" disabled={disabled} onClick={onAskNotes}>Look in my notes</button>}</>
      : <p>Not added.</p>}</div>
  </div>;
}
