"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowUp, ArrowUpRight, MessageCircle, Square } from "lucide-react";
import Modal from "./dialog";
import type { Note, WorkspaceState } from "@/lib/model";
import type { ChatIntent, RagReply, RagSource } from "@/lib/rag-types";
import { proposalRows, type AgentReply, type AgentReceipt } from "@/lib/agent-types";
import { localDate, minutesIn, movesTo, planDayIn, shiftDay } from "@/lib/dates";
import AgentPlan from "./agent-plan";

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");
const examples = ["What should I do first today?", "Help me prepare for my exam", "What deadlines are in my notes?"];
// Typing one of these is the same as pressing the button on the list above.
const confirms = /^\W*(?:(?:ok|okay|yes|yep|sure|pls|please|boleh)\W+)*(?:add|save) (?:it|them|all|these|those|everything)(?: all)?(?: (?:to|for|into) (?:today|tomorrow|my (?:list|tasks|to-?do list)))?(?: (?:pls|please))?\W*$/i;
const asksForTasks = /^(?!.*\b(?:plan|propose|suggest|break|first|should|prioriti[sz]e|notes?)\b)\W*(?:what|whats|what's|which|any|show|list|do i|apa)\b.*(?:\boverdue\b|\btasks? (?:do i|i) (?:still )?have\b|\btasks? (?:are )?(?:left|due|for (?:today|tomorrow)|today|tomorrow)\b|\bmy (?:tasks|to-?do(?: list)?)\b|\bon my (?:list|to-?do)\b)/i;
const looksLikeQuestion = /\?\s*$|^\W*(?:what|when|where|who|which|why|how|can|is|are|do|does|did|boleh|bila|apa|berapa|macam mana)\b/i;
/** The user's own list, read straight from the workspace, so nothing can be made up. */
function taskAnswer(question: string, state: WorkspaceState) {
  const today = localDate(), day = /\b(?:tomorrow|tmr|esok)\b/i.test(question) ? shiftDay(today, 1) : today;
  const open = state.tasks.filter((task) => !task.completedAt), line = (title: string, tasks: typeof open) => tasks.length ? `**${title}**\n${tasks.map((task) => `• ${task.title}`).join("\n")}` : "";
  const overdue = open.filter((task) => task.plannedDate && task.plannedDate < today), planned = open.filter((task) => task.plannedDate === day);
  if (/\boverdue\b/i.test(question)) return line("Overdue", overdue) || "Nothing is overdue.";
  const label = day === today ? "Today" : "Tomorrow", rest = /\b(?:today|tomorrow|tmr|esok|hari ini)\b/i.test(question) ? [] : open.filter((task) => !overdue.includes(task) && !planned.includes(task));
  return [day === today ? line("Overdue", overdue) : "", line(label, planned) || (rest.length || day === today && overdue.length ? "" : `You have nothing planned for ${label.toLowerCase()}.`), line("Later", rest)].filter(Boolean).join("\n\n");
}
/** Chat cannot set a reminder or tick a task, so it says where to do that instead of guessing. */
function cannotDo(message: string) {
  if (/^\W*(?:(?:pls|please|can you|could you)\W+)*(?:remind me|set (?:a |an )?(?:reminder|alarm)|ingatkan)\b/i.test(message)) return "I can't set reminders from here. Add it as a task on Today, open the task, and pick a reminder time.";
  if (/^\W*(?:i(?:'ve| have)? (?:just |already )?(?:finished|done|completed)|(?:dah|sudah) (?:siap|habis))\b(?!.*\?)/i.test(message)) return "Nice work! Tick it off on Today, or in Later if it has no day.";
  return "";
}
const working: Record<ChatIntent, string> = { notes: "Looking through your notes…", plan: "Planning…", breakdown: "Working out the steps…", change: "Changing the list…", greeting: "Thinking…" };
// `goal` is what a list is for, so "make it shorter" can be applied to it.
type Turn = { question: string; goal?: string; text?: string; intent?: ChatIntent; reply?: RagReply; agent?: AgentReply; receipt?: AgentReceipt; undone?: boolean; error?: string };

export default function ChatWorkspace({ state, enabled, visible, handoff, onHandoffTaken, onAgentAction, onOpenDay }: { state: WorkspaceState; enabled: boolean; visible: boolean; handoff: { text: string; date: string } | null; onHandoffTaken: () => void; onAgentAction: (kind: "apply" | "undo", token: string) => Promise<AgentReceipt | undefined>; onOpenDay: (day: string) => void }) {
  const [applying, setApplying] = useState(false);
  const [models, setModels] = useState<{ chat: string; embedding: string } | null>(null);
  const [question, setQuestion] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [source, setSource] = useState<{ note: Note; passage: RagSource } | null>(null);
  const initialized = useRef(false), stopped = useRef(false);
  const end = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  // Another day chosen on Today applies to the goal typed there, not to later messages.
  const chosenDay = useRef<string | null>(null);
  const pendingSend = useRef<{ text: string; date: string } | null>(null);

  async function findModels() {
    if (!window.notelah) return;
    setModels(null); setError("");
    try {
      const available = await window.notelah.chatModels();
      const chat = available.filter((m) => m.chat), embedding = available.filter((m) => m.embedding);
      setModels({
        chat: (chat.find((m) => /qwen3.5.*2b/i.test(m.name)) ?? chat[0])?.name ?? "",
        embedding: (embedding.find((m) => m.name.startsWith("nomic-embed-text")) ?? embedding[0])?.name ?? "",
      });
    } catch (error) { setModels({ chat: "", embedding: "" }); setError(errorMessage(error)); }
  }
  const ready = !!models?.chat && !!models.embedding;
  useEffect(() => { if (enabled && visible && !initialized.current) { initialized.current = true; void findModels(); } }, [enabled, visible]);
  useEffect(() => { if (visible) end.current?.scrollIntoView({ block: "nearest" }); }, [turns, busy, visible]);
  useEffect(() => { if (visible && !busy) input.current?.focus(); }, [visible, busy, enabled]);

  // A goal typed on Today arrives here and is sent once the models are known.
  useEffect(() => { if (!handoff) return; pendingSend.current = handoff; chosenDay.current = handoff.date === localDate() ? null : handoff.date; onHandoffTaken(); }, [handoff]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const next = pendingSend.current; if (next && enabled && !busy && !applying && ready) void send(next.text, "breakdown"); });

  // `replace` answers an earlier message again as a different kind of request.
  async function send(text: string, chosenIntent?: ChatIntent, replace?: number) {
    if (!window.notelah || !enabled || busy || applying || !text || !models || !ready) return;
    pendingSend.current = null;
    const day = chosenDay.current ?? planDayIn(text); chosenDay.current = null;
    setBusy(true); setError(""); stopped.current = false;
    const index = replace ?? turns.length, earlier = turns.slice(0, index);
    const update = (change: Partial<Turn>) => setTurns((current) => current.map((turn, i) => i === index ? { ...turn, ...change } : turn));
    setTurns((current) => replace === undefined ? [...current, { question: text, intent: chosenIntent }] : current.map((turn, i) => i === index ? { question: text, intent: chosenIntent } : turn));
    const common = { question: text, folderId: null, chatModel: models.chat, embeddingModel: models.embedding };
    try {
      const last = earlier.filter((turn) => turn.intent).at(-1);
      if (!chosenIntent && asksForTasks.test(text)) { update({ intent: "greeting", text: taskAnswer(text, state) }); return; }
      const cannot = chosenIntent ? "" : cannotDo(text);
      if (cannot) { update({ intent: "greeting", text: cannot }); return; }
      // A short reply to "Which one do you mean?" completes the question that was asked.
      if (!chosenIntent && last?.reply?.kind === "clarification" && text.split(/\s+/).length <= 6 && !/^\W*(?:never ?mind|ok|thanks?|nothing)\b/i.test(text)) { common.question = `${last.question} (${text})`; chosenIntent = "notes"; }
      const intent = chosenIntent ?? await window.notelah.chatRoute({ message: text, chatModel: models.chat, previous: last ? { message: last.question, intent: last.intent! } : null });
      // Stop can arrive after the message was sorted but before the next request starts.
      if (stopped.current) throw new Error("Stopped.");
      update({ intent });
      if (intent === "notes") {
        const history = earlier.filter((turn) => turn.reply || turn.agent).slice(-4).map((turn) => ({ question: turn.goal ?? turn.question, answer: turn.reply?.answer ?? `Suggested steps: ${[...turn.agent!.draftTasks ?? [], ...turn.agent!.items].map((task) => task.title).join("; ")}`.slice(0, 2000) }));
        update({ reply: await window.notelah.chatAsk({ ...common, history }) });
      } else if (intent !== "greeting") {
        const list = intent === "change" ? earlier.filter((turn) => turn.agent && turn.agent.kind !== "clarification").at(-1) : undefined;
        const goal = list?.goal ?? text, previous = list ? proposalRows(list.agent!).map((row) => ({ title: row.title, note: row.note.split("\n\nAI-suggested")[0], ...(row.taskId ? { taskId: row.taskId, minutes: row.minutes } : {}) })) : [];
        update({ goal });
        const agent = await window.notelah.agentPlan({
          ...common, question: goal, intent: list ? list.agent!.kind === "plan" ? "plan" : "breakdown" : intent === "plan" ? "plan" : "breakdown",
          date: list ? movesTo(text)?.day ?? list.agent!.date : day, minutes: minutesIn(text, list?.agent?.minutes), history: [],
          preference: "", ...(list ? { change: { request: text.slice(0, 500), previous: previous.slice(0, 20), assumptions: list.agent!.assumptions } } : {}),
        });
        update({ agent });
        // The changed list replaces the old one, so only one of them can be added.
        if (list && agent.token) setTurns((current) => current.map((turn, i) => i === earlier.lastIndexOf(list) && turn.agent && !turn.receipt ? { ...turn, agent: { ...turn.agent, token: null } } : turn));
      }
    } catch (error) { update({ error: errorMessage(error) }); }
    finally { setBusy(false); }
  }
  async function openSource(passage: RagSource) {
    try { const note = await window.notelah!.chatSource(passage.noteId); setSource({ note, passage }); }
    catch (error) { setError(errorMessage(error)); }
  }
  async function planAction(index: number, kind: "apply" | "undo", token: string) {
    if (applying || busy || !enabled) return;
    setApplying(true); setError("");
    try {
      const receipt = await onAgentAction(kind, token);
      setTurns(current => current.map((turn, i) => i === index ? { ...turn, ...(kind === "apply" ? { receipt } : { undone: true }) } : turn));
    } catch (error) { setError(errorMessage(error)); }
    finally { setApplying(false); }
  }
  const answerText = (reply: RagReply) => reply.answer.split(/(\[\d+\])/g).map((part, i) => {
    const label = /^\[(\d+)\]$/.exec(part), passage = label && reply.sources.find((s) => s.label === Number(label[1]));
    if (passage) return <button className="chat-citation" key={i} onClick={() => void openSource(passage)} title={passage.title} aria-label={`Source ${passage.label}: ${passage.title}`}>{part}</button>;
    return part.split(/(\*\*[^*]+\*\*)/g).map((text, j) => text.startsWith("**") && text.endsWith("**") ? <strong key={`${i}-${j}`}>{text.slice(2, -2)}</strong> : text);
  });
  const blocked = applying || busy || !enabled || !ready;

  return <>
    <div className="page-heading"><div><h1>Chat<span className="heading-period">.</span></h1></div>{!!turns.length && <button className="button secondary" disabled={busy || applying} onClick={() => { setTurns([]); setError(""); chosenDay.current = null; }}>New chat</button>}</div>
    {!enabled ? <div className="notes-empty"><MessageCircle size={28} /><h3>Chat needs the Windows app</h3></div> : <div className="chat-page">
      <div className="chat-conversation" aria-label="Conversation">
        {!turns.length && ready && <div className="chat-welcome"><h2>What can I help with?</h2><div className="agent-examples">{examples.map((example) => <button key={example} type="button" disabled={blocked} onClick={() => void send(example)}>{example}</button>)}</div></div>}
        {turns.map((turn, index) => <article className="chat-turn" key={index}>
          <div className="chat-question"><p>{turn.question}</p></div>
          {turn.error && (/^Stopped/.test(turn.error) ? <p className="chat-help" role="status">Stopped.</p> : <p className="chat-error" role="alert">{turn.error}</p>)}
          {turn.text && <div className="chat-answer"><p className="chat-answer-text">{turn.text.split(/\*\*([^*]+)\*\*/g).map((part, i) => i % 2 ? <strong key={i}>{part}</strong> : part)}</p></div>}
          {turn.intent === "greeting" && !turn.text && !turn.error && <div className="chat-answer"><p className="chat-answer-text">{/thank|thx|\btq\b|\bty\b|terima kasih/i.test(turn.question) ? "You're welcome!" : "Hi! Ask me about your notes, or tell me what you need to get done."}</p></div>}
          {turn.reply && <div className="chat-answer">
            <p className="chat-answer-text">{answerText(turn.reply)}</p>
            {turn.reply.kind === "inference" && <p className="chat-help">This is my best guess from your notes.</p>}
            {turn.reply.warnings.map((warning, i) => <p className="chat-help" key={i}>{warning}</p>)}
          </div>}
          {turn.agent && <AgentPlan reply={turn.agent} receipt={turn.receipt} undone={turn.undone} disabled={busy || applying || !enabled} mayBeQuestion={looksLikeQuestion.test(turn.question)} onOpenDay={onOpenDay} onAskNotes={() => void send(turn.question, "notes", index)} onApply={() => void planAction(index, "apply", turn.agent!.token!)} onUndo={() => void planAction(index, "undo", turn.receipt!.token)} onDismiss={() => setTurns(current => current.map((t, i) => i === index ? { ...t, agent: { ...t.agent!, token: null } } : t))} />}
          {busy && !turn.error && !turn.reply && !turn.agent && turn.intent !== "greeting" && <div className="chat-progress" role="status"><span className="saving-dot" />{turn.intent ? working[turn.intent] : "Thinking…"}</div>}
        </article>)}
        {error && <p className="chat-error" role="alert">{error}</p>}
        {models && !ready && <div className="chat-help"><p>{error ? "Open Ollama, then try again." : <>Chat needs a free AI model. In a terminal, run <code>ollama pull {models.chat ? "nomic-embed-text" : "qwen3.5:2b-q4_K_M"}</code>, then try again.</>}</p><button className="button secondary" onClick={() => void findModels()}>Try again</button></div>}
        <div ref={end} className="chat-end" />
      </div>
      <form className="chat-composer" onSubmit={(event) => { event.preventDefault(); if (blocked || !question.trim()) return; setQuestion("");
        const listed = turns.length - 1, waiting = turns[listed]?.agent?.token && !turns[listed].receipt, waitingDay = turns[listed]?.agent?.date;
        if (waiting && confirms.test(question) && (movesTo(question)?.day ?? waitingDay) === waitingDay) { void planAction(listed, "apply", turns[listed].agent!.token!); return; }
        void send(question.trim()); }}>
        <textarea ref={input} aria-label="Message" placeholder="Ask about your notes, or say what you need to do" value={question} maxLength={2000} rows={1} onChange={(e) => setQuestion(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }} />
        {busy ? <button key="stop" type="button" className="chat-send" aria-label="Stop" title="Stop" onClick={() => { stopped.current = true; void window.notelah!.chatCancel(); }}><Square size={14} /></button> : <button key="send" className="chat-send" aria-label="Send" title="Send" disabled={blocked || !question.trim()}><ArrowUp size={18} /></button>}
      </form>
    </div>}
    <Modal open={!!source} onOpenChange={(open) => !open && setSource(null)} title={source?.note.title ?? "Source"} className="note-editor-modal">{source && <>{source.passage.page && <p className="chat-source-label">PDF page {source.passage.page}</p>}<pre className="chat-source-preview">{source.passage.text}</pre>{source.note.file?.extension === "pdf" && <button className="button secondary" onClick={async () => { try { await window.notelah!.openNoteFile(source.note.id); } catch (e) { setError((e as Error).message); } }}>Open PDF<ArrowUpRight size={14} /></button>}</>}</Modal>
  </>;
}
