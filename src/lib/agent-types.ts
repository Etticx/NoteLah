import type { RagSource } from "./rag-types";

export type AgentRequest = { question: string; intent?: "plan" | "breakdown"; chatModel: string; embeddingModel: string; folderId: string | null; date: string; minutes: number; preference: string; change?: { request: string; previous: { title: string; note: string; taskId?: string; minutes?: number }[] }; history: { question: string; summary: string }[] };
export type AgentStep = { tool: string; detail: string };
export type PlanItem = { taskId: string; title: string; previousDate: string | null; minutes: number; reason: string };
export type AgentDraftTask = { id: string; title: string; note: string };
export type AgentReply = { kind: "plan" | "task_draft" | "clarification"; summary: string; token: string | null; date: string; minutes: number; items: PlanItem[]; draftTasks?: AgentDraftTask[]; firstReason?: string; assumptions?: string[]; constraints?: string[]; sources: RagSource[]; steps: AgentStep[]; warnings: string[]; expiresAt: string | null };
/** The callout always names item 1 of the list, so it can never point at a task that is not there. */
export function firstStep(reply: AgentReply): { title: string; reason: string } | null {
  const draft = reply.draftTasks?.[0], item = reply.items[0];
  return draft ? { title: draft.title, reason: reply.firstReason ?? "" } : item ? { title: item.title, reason: item.reason } : null;
}
export type AgentReceipt = { token: string; appliedAt: string; date: string; tasks: number; action?: "schedule" | "create" };
