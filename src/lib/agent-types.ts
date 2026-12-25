import type { RagSource } from "./rag-types";

export type AgentRequest = { question: string; intent?: "plan" | "breakdown"; chatModel: string; embeddingModel: string; folderId: string | null; date: string; minutes: number; preference: string; change?: { request: string; previous: { title: string; note: string; taskId?: string; minutes?: number }[]; assumptions?: string[] }; history: { question: string; summary: string }[] };
export type AgentStep = { tool: string; detail: string };
export type PlanItem = { taskId: string; title: string; previousDate: string | null; minutes: number; reason: string };
export type AgentDraftTask = { id: string; title: string; note: string };
export type AgentReply = { kind: "plan" | "task_draft" | "clarification"; summary: string; token: string | null; date: string; minutes: number; items: PlanItem[]; draftTasks?: AgentDraftTask[]; /** Ids in the order shown, when a list mixes existing and new tasks. */ order?: string[]; firstReason?: string; assumptions?: string[]; constraints?: string[]; sources: RagSource[]; steps: AgentStep[]; warnings: string[]; expiresAt: string | null };
/** The callout always names item 1 of the list, so it can never point at a task that is not there. */
export function firstStep(reply: AgentReply): { title: string; reason: string } | null {
  const first = proposalRows(reply)[0];
  return first ? { title: first.title, reason: first.taskId ? first.reason : reply.firstReason ?? "" } : null;
}
/** Every task in a proposal, in the order shown. Adding a step to a day plan mixes existing tasks with new ones. */
export function proposalRows(reply: AgentReply) {
  const rows = [
    ...reply.items.map((item) => ({ id: item.taskId, taskId: item.taskId as string | undefined, title: item.title, note: "", minutes: item.minutes, reason: item.reason, previousDate: item.previousDate })),
    ...(reply.draftTasks ?? []).map((task) => ({ id: task.id, taskId: undefined as string | undefined, title: task.title, note: task.note, minutes: 0, reason: "", previousDate: null as string | null })),
  ];
  return reply.order ? rows.sort((a, b) => reply.order!.indexOf(a.id) - reply.order!.indexOf(b.id)) : rows;
}
export type AgentReceipt = { token: string; appliedAt: string; date: string; tasks: number; action?: "schedule" | "create" };
