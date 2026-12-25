import { z } from "zod";
import { movesTo } from "../src/lib/dates";

const tools = z.enum(["list_tasks", "get_task", "search_notes", "propose_plan", "propose_tasks", "ask_user"]);
const item = z.object({ taskId: z.string().uuid(), minutes: z.number().int().min(5).max(480), reason: z.string().trim().min(1).max(400) }).strict();
const draft = z.object({ title: z.string().trim().min(1).max(160), note: z.string().trim().max(700) }).strict();
const envelope = z.object({ tool: tools, query: z.unknown().optional(), taskId: z.unknown().optional(), summary: z.unknown().optional(), items: z.unknown().optional(), drafts: z.unknown().optional(), firstReason: z.unknown().optional(), assumptions: z.unknown().optional() }).strict();

const counts: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, satu: 1, dua: 2, tiga: 3 };
const position = (word: string, length: number) => { const index = ["first", "second", "third", "fourth", "fifth", "sixth"].indexOf(word); return word === "last" || word === "terakhir" ? length - 1 : index >= 0 ? index : parseInt(word, 10) - 1; };
const POSITION = "first|second|third|fourth|fifth|sixth|last|terakhir|[1-9](?:st|nd|rd|th)?";
export const isAddition = (request: string) => !movesTo(request) && /^\W*(?:(?:pls|please|can you|ok|okay|and|also|tolong)\s+)*(?:add|include|tambah)\b/i.test(request);
export const isShorter = (request: string) => /\b(?:shorter|too (?:many|long|much)|fewer|less|cut (?:it|this) down|pendek(?:kan)?|kurang(?:kan)?)\b/i.test(request);
const significant = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []);
export const sharesWord = (a: string, b: string) => { const words = significant(b); return [...significant(a)].some((word) => words.has(word)); };
/** Applies a list change that has only one possible meaning ("only 2", "remove the second"), or returns null so the model decides. */
export function editList<T extends { title: string }>(list: T[], request: string): T[] | null {
  const text = request.toLowerCase(), at = [...text.matchAll(new RegExp(`\\b(${POSITION})\\b`, "g"))].map((match) => position(match[1], list.length)).filter((index) => index >= 0 && index < list.length);
  let next: T[] | null = null;
  if (movesTo(text)?.only) return [...list];
  // "Remove the second and add a conclusion" asks for more than one edit, so doing only the first would drop the rest.
  if ((text.match(/\b(?:add|include|tambah|remove|delete|drop|skip|take out|buang|swap|move|put|rename|replace|change|split)\b/g) ?? []).length > 1) return null;
  if (isAddition(text) || /\b(?:minutes?|mins?|hours?|hrs?|jam|minit)\b/.test(text)) return null;
  if (/\b(?:remove|delete|drop|skip|take out|buang)\b/.test(text)) {
    const several = /\b(first|last)\s+(\d|two|three|four|five)\b/.exec(text);
    const count = several ? counts[several[2]] ?? Number(several[2]) : 0;
    const named = list.filter((task) => sharesWord(task.title, text.replace(/\b(?:remove|delete|drop|skip|take|task|step|thing|part|please|about|from|list|with)\b/g, " ")));
    next = several ? several[1] === "first" ? list.slice(count) : list.slice(0, Math.max(0, list.length - count))
      : at.length ? list.filter((_, index) => !at.includes(index)) : named.length === 1 ? list.filter((task) => task !== named[0]) : null;
  } else if (/\bswap\b/.test(text) && at.length === 2) {
    next = [...list]; [next[at[0]], next[at[1]]] = [next[at[1]], next[at[0]]];
  } else if (/\b(?:put|move|do|start with)\b/.test(text) && at.length === 2 && at[0] !== at[1]) {
    const beside = /\b(before|after|sebelum|selepas)\b/.exec(text)?.[1];
    next = [...list]; const [moved] = next.splice(at[0], 1);
    next.splice(beside ? next.indexOf(list[at[1]]) + (beside === "after" || beside === "selepas" ? 1 : 0) : at[1], 0, moved);
  } else if (/\b(?:put|move|do|start with)\b/.test(text) && /\b(?:first|top)\b/.test(text)) {
    const named = list.filter((task) => sharesWord(task.title, text));
    next = named.length === 1 ? [named[0], ...list.filter((task) => task !== named[0])] : null;
  } else {
    const keep = /\b(?:only|just|give me|keep|top|cut (?:it )?to|make it|jadi|cukup)\s+(?:give me |the |to |top |first )*(\d|one|two|three|four|five|six|satu|dua|tiga)\b(?!\s*(?:st|nd|rd|th)\b)/.exec(text) ?? /^\W*(\d|two|three|dua|tiga)\s+(?:only|je|sahaja|saja)\b/.exec(text);
    if (keep) next = list.slice(0, counts[keep[1]] ?? Number(keep[1]));
  }
  return next?.length ? next : null;
}

export function wantsTaskBreakdown(question: string): boolean {
  if (/\b(?:my|our|existing|unfinished|current|pending|open)\s+(?:unfinished\s+)?tasks?\b/i.test(question)
    && !/\b(?:new tasks?|break\s*down|what tasks?|checklist for)\b/i.test(question)) return false;
  return /\b(?:break\s*down|checklist|to-?do list|action (?:items|steps)|what (?:tasks?|steps?))\b|\b(?:list|suggest|create|draft|generate|add|give)\b[\s\S]{0,200}\b(?:tasks?|steps?|checklist)\b/i.test(question);
}

export function selectedGoalDomain(question: string): number | null {
  const match = /\b(?:on|in|selected|chosen|chose|picked|focus(?:ing)? on)\s+(?:the\s+)?(?:(first|second|third|[1-9])\s+domain|domain\s*(first|second|third|[1-9]))\b/i.exec(question);
  const value = match?.[1] ?? match?.[2];
  const ordinals: Record<string, number> = { first: 1, second: 2, third: 3 };
  return value ? (ordinals[value.toLowerCase()] ?? Number(value)) : null;
}

export function mixesDomains(text: string): boolean {
  return /\b(?:both domains|two domains|each domain|per domain|connecting (?:your )?(?:two|both) domains|intersection of (?:your )?(?:two|both) domains)\b/i.test(text);
}

export function parseAgentAction(content: string) {
  const raw = envelope.parse(JSON.parse(content));
  // Unused fields cannot authorize anything. Validate only the arguments of the selected tool.
  const result = { tool: raw.tool, query: "", taskId: "", summary: "", items: [] as z.infer<typeof item>[], drafts: [] as z.infer<typeof draft>[], firstReason: "", assumptions: [] as string[] };
  switch (raw.tool) {
    case "list_tasks": result.query = z.string().max(300).parse(raw.query ?? ""); break;
    // Small models often leave this empty; AgentService.plan decides what that means.
    case "search_notes": result.query = z.string().trim().max(300).parse(raw.query); break;
    case "get_task": result.taskId = z.string().uuid().parse(raw.taskId); break;
    case "ask_user": result.summary = z.string().trim().min(1).max(1000).parse(raw.summary); break;
    case "propose_plan":
      result.summary = z.string().max(1000).parse(raw.summary ?? "");
      result.items = z.array(item).min(1).max(8).parse(raw.items);
      break;
    case "propose_tasks":
      result.summary = z.string().trim().min(1).max(1000).parse(raw.summary);
      result.drafts = z.array(draft).min(1).max(6).parse(raw.drafts);
      // Display text only: an unusable reason is dropped rather than failing the whole checklist.
      result.firstReason = z.string().trim().max(300).catch("").parse(raw.firstReason);
      result.assumptions = z.array(z.string().trim().min(1).max(200)).max(5).parse(raw.assumptions ?? []);
      break;
  }
  return result;
}

export function breakdownToolFormat(allowed: string[], limit = 6, titles?: string[]) {
  return { type: "object", additionalProperties: false, required: ["tool", "query", "summary", "firstReason", "drafts", "assumptions"], properties: {
    tool: { type: "string", enum: allowed }, query: { type: "string", maxLength: 300 }, summary: { type: "string", maxLength: 1000 },
    // Before the drafts, so the model settles what must come first and then writes the list to match.
    firstReason: { type: "string", maxLength: 300 },
    drafts: { type: "array", maxItems: allowed.includes("propose_tasks") ? Math.min(6, limit) : 0, items: { type: "object", additionalProperties: false, required: ["title", "note"], properties: { title: titles ? { type: "string", enum: titles } : { type: "string", minLength: 1, maxLength: 160 }, note: { type: "string", maxLength: 700 } } } },
    assumptions: { type: "array", maxItems: 5, items: { type: "string", maxLength: 200 } },
  } };
}

export function agentToolFormat(allowed: string[], taskIds: string[], minutes: number, limit = 8) {
  return { type: "object", additionalProperties: false, required: ["tool", "query", "taskId", "summary", "items", "drafts", "firstReason", "assumptions"], properties: {
    tool: { type: "string", enum: allowed }, query: { type: "string", maxLength: 300 },
    drafts: breakdownToolFormat(allowed, limit).properties.drafts, firstReason: breakdownToolFormat(allowed).properties.firstReason, assumptions: breakdownToolFormat(allowed).properties.assumptions,
    taskId: { type: "string", enum: ["", ...taskIds] }, summary: { type: "string", maxLength: 1000 },
    items: { type: "array", minItems: allowed.join() === "propose_plan" ? 1 : 0, maxItems: Math.min(limit, taskIds.length), items: { type: "object", additionalProperties: false, required: ["taskId", "minutes", "reason"], properties: {
      taskId: taskIds.length ? { type: "string", enum: taskIds } : { type: "string" }, minutes: { type: "integer", minimum: 5, maximum: minutes }, reason: { type: "string", minLength: 1, maxLength: 400 },
    } } },
  } };
}
