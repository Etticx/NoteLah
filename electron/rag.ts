import initSqlJs, { type Database, type SqlJsStatic } from "sql.js";
import { promises as fs } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { z } from "zod";
import { atomicWrite, type DatabaseStore } from "./database";
import { Ollama } from "./ollama";
import { contextBytes, cosine, documentInput, keywordQuery, questionInput, rankCandidates, selectContext, type Chunk } from "./retrieval";
import { pdfPageText, structuredChunks, type TextPage } from "./chunking";
import { resolveQuestion } from "./query";
import { answerFormat, answerLimit, answerMessages, checkedAnswer, promptBytes } from "./answer";
import type { ChatModels, RagRequest, RagReply, RagStatus } from "../src/lib/rag-types";
import type { Note, WorkspaceState } from "../src/lib/model";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const fingerprint = (note: Note) => hash(JSON.stringify([note.id, note.title, note.body, note.folderId, note.file]));
const libraryFingerprint = (state: WorkspaceState) => hash(JSON.stringify(state.notes.map(fingerprint).sort()));
type CachedDocument = { fingerprint: string; chunks: Chunk[]; warning: string | null };
// A document with a warning is retried every time, because the cause may be fixed.
const isCurrent = (document: CachedDocument | undefined, note: Note): document is CachedDocument => document?.fingerprint === fingerprint(note) && !document.warning;
const inFolder = (chunks: Chunk[], folderId: string | null) => chunks.filter((chunk) => !folderId || chunk.folderId === folderId);
const PROMPT_BYTES = 6500;
export const ragRequestSchema = z.object({
  question: z.string().trim().min(1).max(2000),
  folderId: z.string().uuid().nullable(),
  chatModel: z.string().min(1).max(150),
  embeddingModel: z.string().min(1).max(150),
  history: z.array(z.object({ question: z.string().max(2000), answer: z.string().max(12000) })).max(4),
});

export class RagService {
  private SQL!: SqlJsStatic;
  private db!: Database;
  private active: AbortController | null = null;
  status: RagStatus = { busy: false, message: "Ready", completed: 0, total: 0 };
  constructor(private readonly store: DatabaseStore, private readonly ollama = new Ollama()) {}
  get location() { return path.join(this.store.directory, "search-index.sqlite"); }
  async initialize(wasm: string) {
    this.SQL = await initSqlJs({ locateFile: () => wasm });
    try {
      this.db = new this.SQL.Database(this.store.fromDisk(await fs.readFile(this.location)));
      if (this.db.exec("PRAGMA quick_check")[0]?.values[0]?.[0] !== "ok") throw new Error("Invalid index");
      this.db.exec("SELECT id, data FROM documents; SELECT value FROM configuration");
    } catch { this.db?.close(); this.db = this.emptyIndex(); }
  }
  private emptyIndex() {
    const db = new this.SQL.Database();
    db.run("CREATE TABLE documents (id TEXT PRIMARY KEY, data TEXT NOT NULL); CREATE TABLE configuration (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    return db;
  }
  cancel() { this.active?.abort(); }
  /** Rewrites the index file after encryption at rest is switched on or off. */
  async reseal() { await atomicWrite(this.location, this.store.toDisk(this.db.export())); }
  models() { return this.ollama.models(); }
  private progress(message: string, completed = 0, total = 0) { this.status = { busy: true, message, completed, total }; }
  private async exclusive<T>(run: (signal: AbortSignal) => Promise<T>) {
    if (this.active) throw new Error("A chat operation is already running.");
    this.active = new AbortController();
    try { return await run(this.active.signal); }
    finally { this.active = null; this.status = { busy: false, message: "Ready", completed: 0, total: 0 }; }
  }
  async rebuild() {
    if (this.active) throw new Error("Stop the current operation before resetting the index.");
    const replacement = this.emptyIndex();
    try { await atomicWrite(this.location, this.store.toDisk(replacement.export())); }
    catch (error) { replacement.close(); throw error; }
    this.db.close(); this.db = replacement;
  }
  async extract(note: Note, signal: AbortSignal): Promise<TextPage[]> {
    if (note.file?.extension !== "pdf") return [{ text: note.body, page: null }];
    const bytes = await this.store.library.read(note.file);
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const pdfAssets = path.dirname(require.resolve("pdfjs-dist/package.json"));
    const assetFolder = (name: string) => path.join(pdfAssets, name).replaceAll("\\", "/") + "/";
    const loading = getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, useWorkerFetch: false, standardFontDataUrl: assetFolder("standard_fonts"), cMapUrl: assetFolder("cmaps"), cMapPacked: true, wasmUrl: assetFolder("wasm") });
    const abort = () => { void loading.destroy(); };
    signal.addEventListener("abort", abort, { once: true });
    try {
      const pdf = await loading.promise;
      if (pdf.numPages > 500) throw new Error("PDF exceeds the 500-page indexing limit.");
      const pages: TextPage[] = [];
      let length = 0;
      for (let page = 1; page <= pdf.numPages; page++) {
        signal.throwIfAborted();
        const documentPage = await pdf.getPage(page);
        const content = await documentPage.getTextContent();
        const pageText = pdfPageText(content.items.filter((item): item is import("pdfjs-dist/types/src/display/api").TextItem => "str" in item));
        const text = pageText.text;
        length += text.length;
        if (length > 2_000_000) throw new Error("PDF exceeds the text indexing limit.");
        pages.push({ ...pageText, page }); documentPage.cleanup();
      }
      if (!pages.some((page) => page.text.trim())) throw new Error("No extractable text. Scanned PDFs need OCR, which is not included yet.");
      return pages;
    } finally { signal.removeEventListener("abort", abort); await loading.destroy(); }
  }

  // Indexing: note -> text -> chunks -> vectors -> search-index.sqlite

  /** Brings the saved index up to date with the notes and returns every chunk. */
  private async sync(state: WorkspaceState, embedding: ChatModels[number], signal: AbortSignal) {
    // Vectors from another model or chunker cannot be compared, so a new identity discards the cache.
    const identity = `${embedding.name}:${embedding.digest}:sections-v2`;
    const cached = this.readCache(identity);
    if (cached.size === state.notes.length && state.notes.every((note) => isCurrent(cached.get(note.id), note))) {
      const chunks = state.notes.flatMap((note) => cached.get(note.id)!.chunks);
      if (chunks.length > 5000) throw new Error("The library exceeds 5,000 searchable chunks.");
      return { chunks, warnings: [] as string[] };
    }
    // Build a replacement and swap it in only at the end, so a failure or Stop leaves the old index intact.
    const next = this.emptyIndex();
    const all: Chunk[] = [], warnings: string[] = [];
    try {
      next.run("INSERT INTO configuration VALUES ('embedding', ?)", [identity]);
      for (const [index, note] of state.notes.entries()) {
        signal.throwIfAborted();
        const progress = (message: string) => this.progress(message, index, state.notes.length);
        progress(`Preparing ${note.title}`);
        const saved = cached.get(note.id);
        const document = isCurrent(saved, note) ? saved : await this.indexNote(note, embedding.name, all.length, progress, signal);
        all.push(...document.chunks);
        if (all.length > 5000) throw new Error("The library exceeds 5,000 searchable chunks.");
        if (document.warning) warnings.push(document.warning);
        next.run("INSERT INTO documents VALUES (?, ?)", [note.id, JSON.stringify(document)]);
      }
      signal.throwIfAborted();
      this.requireUnchanged(state, "Your notes changed while indexing. Ask again to use the latest version.");
      await atomicWrite(this.location, this.store.toDisk(next.export()));
      this.db.close(); this.db = next;
      return { chunks: all, warnings };
    } catch (error) { next.close(); throw error; }
  }
  private readCache(identity: string) {
    const cached = new Map<string, CachedDocument>();
    const savedIdentity = this.db.exec("SELECT value FROM configuration WHERE key='embedding'")[0]?.values[0]?.[0];
    if (savedIdentity !== identity) return cached;
    const rows = this.db.exec("SELECT id, data FROM documents")[0]?.values ?? [];
    for (const row of rows) cached.set(String(row[0]), JSON.parse(String(row[1])));
    return cached;
  }
  /** Extracts, chunks and embeds one note. An unreadable note becomes a warning, not a failure. */
  private async indexNote(note: Note, model: string, chunksSoFar: number, progress: (message: string) => void, signal: AbortSignal): Promise<CachedDocument> {
    const version = fingerprint(note), chunks: Chunk[] = [];
    let pages: TextPage[] = [], warning: string | null = null;
    try { pages = await this.extract(note, signal); }
    catch (error) { if (signal.aborted) throw error; warning = `${note.title}: ${(error as Error).message}`; }
    const pieces = structuredChunks(pages);
    if (pieces.length + chunksSoFar > 5000) throw new Error("The library exceeds 5,000 searchable chunks. Reduce its size before indexing.");
    for (let offset = 0; offset < pieces.length; offset += 8) {
      progress(`Embedding ${note.title} (${offset + 1}/${pieces.length})`);
      const batch = pieces.slice(offset, offset + 8);
      const vectors = await this.ollama.embed(model, batch.map((piece) => documentInput(note.title, piece)), signal);
      chunks.push(...batch.map((piece, i) => ({
        ...piece, id: hash(`${note.id}:${version}:${offset + i}`), noteId: note.id, title: note.title, folderId: note.folderId, vector: vectors[i],
      })));
    }
    return { fingerprint: version, chunks, warning };
  }
  /** Notes can be edited during a slow model call; refuse a result based on the old text. */
  private requireUnchanged(state: WorkspaceState, message: string) {
    if (libraryFingerprint(this.store.load()) !== libraryFingerprint(state)) throw new Error(message);
  }

  // Questions: question -> ranked chunks -> passages -> cited answer

  /** The whole RAG path. Read this first, then the function behind each step. */
  async ask(input: RagRequest): Promise<RagReply> {
    const request = ragRequestSchema.parse(input);
    return this.exclusive(async (signal) => {
      const started = performance.now();
      let searchQuestion = request.question, rewritten = false, indexedChunks = 0, keywordCandidates = 0, vectorCandidates = 0;
      const reply = (answer: string, kind: RagReply["kind"], sources: RagReply["sources"] = [], warnings: string[] = []): RagReply => ({
        answer, kind, sources, warnings, indexedChunks,
        trace: {
          originalQuestion: request.question, searchQuestion, keywordQuery: keywordQuery(searchQuestion), rewritten,
          keywordCandidates, vectorCandidates, contextBytes: contextBytes(sources), elapsedMs: Math.round(performance.now() - started),
        },
      });

      // 1. Check the models and take a snapshot of the notes.
      this.progress("Checking local models");
      const embedding = await this.checkModels(request, signal);
      const state = this.store.load();
      if (request.folderId && !state.folders.some((folder) => folder.id === request.folderId)) throw new Error("That folder no longer exists.");

      // 2. Make a follow-up question stand on its own, or ask what it refers to.
      this.progress("Understanding your question");
      const resolved = await resolveQuestion(this.ollama, request, signal);
      searchQuestion = resolved.question; rewritten = resolved.rewritten;
      if (resolved.clarification) return reply(resolved.clarification, "clarification");

      // 3. Index new and edited notes. Only the derived index is written; notes, tasks, profile and files are read-only here.
      const index = await this.sync(state, embedding, signal);
      indexedChunks = index.chunks.length;

      // 4. Keep only the selected folder, before ranking, so other folders cannot influence the result.
      const scoped = inFolder(index.chunks, request.folderId);
      if (!scoped.length) return reply("You have no notes to search yet. Write a note or import a document first.", "insufficient", [], index.warnings);

      // 5. Retrieve: rank chunks by keywords and by meaning, then combine the two rankings.
      this.progress("Searching your notes");
      const ranked = await this.rank(scoped, searchQuestion, embedding.name, signal);
      keywordCandidates = ranked.keywordCount; vectorCandidates = ranked.vectorCount;

      // 6. Choose the passages that fit in the space the prompt has left.
      const budget = PROMPT_BYTES - promptBytes(request.question, searchQuestion, []);
      if (budget < 500) throw new Error("The question exceeds the local context budget. Try a shorter question.");
      // The small model misses a single fact among many passages.
      const limit = answerLimit(request.question);
      const sources = selectContext(scoped, ranked.candidates, budget, limit === 1 ? 4 : 16);
      if (!sources.length) return reply("I couldn't find that in your notes.", "insufficient", [], index.warnings);
      if (promptBytes(request.question, searchQuestion, sources) > PROMPT_BYTES) throw new Error("The selected passages exceed the local context budget.");

      // 7. Generate an answer from those passages only.
      this.progress("Writing an answer from your sources");
      const response = await this.generate(request, searchQuestion, sources, signal);
      signal.throwIfAborted();
      this.requireUnchanged(state, "Your notes changed while answering. Ask again for an up-to-date answer.");

      // 8. Withhold the answer unless its format and citations are valid.
      const checked = checkedAnswer(response.message.content, sources, limit, `${request.question} ${rewritten ? searchQuestion : ""}`);
      const warnings = [...index.warnings, ...checked.warnings];
      if (response.done_reason === "length") warnings.push("The answer reached its output limit and may be incomplete.");
      return reply(checked.answer, checked.kind, sources, warnings);
    });
  }
  /** Steps 3 to 6 of `ask` without an answer: the planner's read-only `search_notes` tool. */
  async search(input: { question: string; folderId: string | null; embeddingModel: string; minSimilarity?: number }, externalSignal: AbortSignal) {
    const request = z.object({ question: z.string().trim().min(1).max(300), folderId: z.string().uuid().nullable(), embeddingModel: z.string().min(1).max(150), minSimilarity: z.number().min(0).max(1).optional() }).strict().parse(input);
    return this.exclusive(async (internalSignal) => {
      const signal = AbortSignal.any([internalSignal, externalSignal]);
      signal.throwIfAborted();
      const state = this.store.load();
      if (request.folderId && !state.folders.some((folder) => folder.id === request.folderId)) throw new Error("That notes folder no longer exists.");
      this.progress("Preparing notes for the planner");
      const embedding = (await this.ollama.models(signal)).find((model) => model.embedding && model.name === request.embeddingModel);
      if (!embedding) throw new Error("Select an installed local embedding model to search notes.");
      const index = await this.sync(state, embedding, signal);
      const scoped = inFolder(index.chunks, request.folderId);
      if (!scoped.length) return { sources: [] as RagReply["sources"], warnings: [...index.warnings, "No searchable notes in the selected scope."] };
      const ranked = await this.rank(scoped, request.question, embedding.name, signal, request.minSimilarity);
      const sources = selectContext(scoped, ranked.candidates, 5000);
      signal.throwIfAborted();
      this.requireUnchanged(state, "Notes changed during search. Try again.");
      return { sources, warnings: index.warnings };
    });
  }
  private async checkModels(request: RagRequest, signal: AbortSignal) {
    const models = await this.ollama.models(signal);
    if (!models.some((model) => model.name === request.chatModel && model.chat)) throw new Error("Choose an installed local chat model.");
    const embedding = models.find((model) => model.name === request.embeddingModel && model.embedding);
    if (!embedding) throw new Error("Install and select an embedding model, such as nomic-embed-text.");
    return embedding;
  }
  private async rank(chunks: Chunk[], question: string, embeddingModel: string, signal: AbortSignal, minSimilarity?: number) {
    const [vector] = await this.ollama.embed(embeddingModel, [questionInput(question)], signal);
    // Something always ranks first, so a caller that must not receive off-topic passages sets a minimum.
    // "Chapter 4" or "lab 2" in both texts is on topic even when a short goal scores low.
    const numbered = question.toLowerCase().match(/\b\p{L}{3,} \d+\b/gu) ?? [];
    const eligible = minSimilarity ? chunks.filter((chunk) => cosine(chunk.vector, vector) >= minSimilarity || numbered.some((name) => new RegExp(`\\b${name}\\b`, "i").test(chunk.text))) : chunks;
    return rankCandidates(eligible, question, vector);
  }
  private async generate(request: RagRequest, searchQuestion: string, sources: RagReply["sources"], signal: AbortSignal) {
    const response = await this.ollama.request("chat", {
      model: request.chatModel, stream: false, think: false, keep_alive: "2m", format: answerFormat(sources, request.question),
      options: { temperature: 0.1, num_ctx: 8192, num_predict: 800 },
      messages: answerMessages(request.question, searchQuestion, sources),
    }, signal);
    return z.object({ message: z.object({ content: z.string().max(50000) }), done_reason: z.string().optional() }).parse(response);
  }
  close() { this.cancel(); this.db?.close(); }
}
