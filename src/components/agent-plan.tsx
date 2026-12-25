"use client";

import { firstStep, type AgentReceipt, type AgentReply } from "@/lib/agent-types";
import type { RagSource } from "@/lib/rag-types";

export default function AgentPlan({ reply, receipt, undone, disabled, onApply, onUndo, onDismiss, onSource, onAskNotes }: { reply: AgentReply; receipt?: AgentReceipt; undone?: boolean; disabled: boolean; onApply: () => void; onUndo: () => void; onDismiss: () => void; onSource: (source: RagSource) => void; onAskNotes: () => void }) {
  const total = reply.items.reduce((sum, item) => sum + item.minutes, 0);
  const creating = reply.kind === "task_draft";
  const first = firstStep(reply);
  return <div className="chat-answer agent-plan">
    <span>NoteLah · {reply.kind === "clarification" ? "Clarification needed" : creating ? receipt ? undone ? "Task additions undone" : "Tasks added" : "Suggested task checklist" : receipt ? undone ? "Plan undone" : "Plan applied" : "Proposed day plan"}</span>
    {first && <p className="agent-first"><strong>Start with: {first.title}</strong>{first.reason && <span> {first.reason}</span>}</p>}
    <p className="chat-answer-text">{reply.summary}</p>{!!reply.constraints?.length && <div className="chat-help"><strong>Your stated constraints</strong><ul>{reply.constraints.map((constraint, i) => <li key={i}>{constraint}</li>)}</ul></div>}
    {reply.kind === "clarification" && <div className="agent-actions"><button className="button secondary" disabled={disabled} onClick={onAskNotes}>Ask my notes instead</button></div>}
    {reply.kind !== "clarification" && <>
      {creating ? <><p><strong>{(reply.draftTasks ?? []).length} new tasks</strong> for {reply.date}</p><ol className="agent-items">{reply.draftTasks?.map(task => <li key={task.id}><strong>{task.title}</strong><p>{task.note.split("\n\nAI-suggested")[0]}</p></li>)}</ol>{!!reply.assumptions?.length && <div className="chat-help"><strong>Assumptions to verify</strong><ul>{reply.assumptions.map((assumption, i) => <li key={i}>{assumption}</li>)}</ul></div>}</> : <><p><strong>{reply.date}</strong> · {total} of {reply.minutes} min, estimated</p><ol className="agent-items">{reply.items.map(item => <li key={item.taskId}><strong>{item.title}</strong><span>{item.minutes} min</span><p>{item.reason}</p><small>Planned date: {item.previousDate ?? "Later"} → {reply.date}</small></li>)}</ol></>}
      {receipt ? <div className="agent-actions"><p role="status">{undone ? creating ? "Added tasks removed." : "Original planned dates restored." : creating ? `${receipt.tasks} new tasks added to ${receipt.date} at ${new Date(receipt.appliedAt).toLocaleTimeString()}.` : `${receipt.tasks} tasks scheduled for ${receipt.date} at ${new Date(receipt.appliedAt).toLocaleTimeString()}.`}</p>{!undone && <button className="button secondary" disabled={disabled} onClick={onUndo}>{creating ? "Undo task additions" : "Undo plan"}</button>}</div> : reply.token ? <div className="agent-actions"><button className="button primary" disabled={disabled || Date.now() > Date.parse(reply.expiresAt!)} onClick={onApply}>{creating ? "Add tasks" : "Apply plan"}</button><button className="button secondary" disabled={disabled} onClick={onDismiss}>Dismiss</button></div> : <p>Proposal dismissed.</p>}
    </>}
    <details className="chat-sources"><summary>Agent activity ({reply.steps.length})</summary><ol>{reply.steps.map((step, i) => <li key={i}><strong>{step.tool}</strong> — {step.detail}</li>)}</ol></details>
    {!!reply.sources.length && <details className="chat-sources"><summary>Notes consulted ({reply.sources.length})</summary>{reply.sources.map(passage => <div className="chat-source" key={passage.id}><button className="text-button" onClick={() => onSource(passage)}>{passage.title}{passage.page ? ` · page ${passage.page}` : ""}</button><p>{passage.text}</p></div>)}</details>}
    {!!reply.warnings.length && <details className="chat-warnings"><summary>Planning notices ({reply.warnings.length})</summary>{reply.warnings.map((warning, i) => <p key={i}>{warning}</p>)}</details>}
  </div>;
}
