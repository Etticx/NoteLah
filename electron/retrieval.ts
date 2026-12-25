import type { RagSource } from "../src/lib/rag-types";

export type Chunk = Omit<RagSource, "bm25Rank" | "vectorRank" | "score" | "label"> & { vector: number[] };
export function tokenize(text: string): string[] { return text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []; }

// Document and question use different prefixes because nomic-embed-text was trained with them.
export function documentInput(title: string, piece: { sectionHeading: string | null; text: string }) { return `search_document: ${title}\n${piece.sectionHeading ?? ""}\n${piece.text}`; }
export function questionInput(question: string) { return `search_query: ${question}`; }

export function cosine(a: number[], b: number[]): number {
  if (!a.length || a.length !== b.length) throw new Error("Embedding dimensions changed. Rebuild the search index.");
  let dot = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; aa += a[i] ** 2; bb += b[i] ** 2; }
  return aa && bb ? dot / Math.sqrt(aa * bb) : 0;
}

/** Keyword ranking: a rare word counts more, a repeated word counts less each time, a long chunk is penalised. */
export function bm25(chunks: Chunk[], question: string): { id: string; score: number }[] {
  const k1 = 1.2, b = 0.75;
  const terms = [...new Set(tokenize(question))];
  const docs = chunks.map((chunk) => tokenize(`${chunk.title}\n${chunk.sectionHeading ?? ""}\n${chunk.text}`));
  const average = docs.reduce((sum, words) => sum + words.length, 0) / (docs.length || 1);
  const frequency = new Map(terms.map((term) => [term, docs.reduce((sum, words) => sum + Number(words.includes(term)), 0)]));
  return docs.map((words, index) => {
    let score = 0;
    const counts = new Map<string, number>();
    for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);
    for (const term of terms) {
      const tf = counts.get(term) ?? 0;
      const df = frequency.get(term)!;
      const idf = Math.log(1 + (docs.length - df + 0.5) / (df + 0.5));
      score += idf * tf * (k1 + 1) / (tf + k1 * (1 - b + b * words.length / (average || 1)));
    }
    return { id: chunks[index].id, score };
  }).filter((row) => row.score > 0).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}

/** Reciprocal rank fusion. It adds 1 / (k + rank), because BM25 and cosine scores are not on the same scale. */
export function fuse(keyword: { id: string }[], semantic: { id: string }[], k = 60) {
  const scores = new Map<string, { id: string; score: number; bm25Rank: number | null; vectorRank: number | null }>();
  for (const [list, key] of [[keyword, "bm25Rank"], [semantic, "vectorRank"]] as const) {
    list.forEach((item, index) => {
      const row = scores.get(item.id) ?? { id: item.id, score: 0, bm25Rank: null, vectorRank: null };
      if (row[key] !== null) return;
      row[key] = index + 1; row.score += 1 / (k + index + 1); scores.set(item.id, row);
    });
  }
  return [...scores.values()].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}

export type Candidate = ReturnType<typeof fuse>[number];
export type RetrievalMode = "hybrid" | "keyword" | "vector";
// Small, transparent English query expansion for common field names. This adds
// vocabulary, not user facts or previous conversation, and does not affect vectors.
export function keywordQuery(question: string) {
  const aliases: string[] = [];
  if (/\b(study|studying|studies|education|degree|qualification|university|college)\b/i.test(question)) aliases.push("education degree qualifications university");
  if (/\b(skills|tools|languages|programming)\b/i.test(question)) aliases.push("skills tools languages technical");
  if (/\b(specialty|speciality|strengths|expertise|specialization)\b/i.test(question)) aliases.push("skills projects specialization");
  return [question, ...aliases].join(" ");
}
export function rankCandidates(chunks: Chunk[], question: string, vector: number[], mode: RetrievalMode = "hybrid") {
  const keyword = bm25(chunks, keywordQuery(question)).slice(0, 20);
  const semantic = chunks.map((chunk) => ({ id: chunk.id, score: cosine(chunk.vector, vector) }))
    .filter((row) => row.score > 0).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, 20);
  return { candidates: fuse(mode === "vector" ? [] : keyword, mode === "keyword" ? [] : semantic), keywordCount: keyword.length, vectorCount: semantic.length };
}

export function sourceContext(sources: RagSource[]) {
  return sources.map((source) => ({ source: source.label, title: source.title, page: source.page, heading: source.sectionHeading, passage: source.text }));
}
export function contextBytes(sources: RagSource[]) { return new TextEncoder().encode(JSON.stringify(sourceContext(sources))).length; }

function asSource(chunk: Chunk, candidate: Candidate): RagSource {
  const { vector: _, ...source } = chunk;
  return { ...source, ...candidate, label: 0 };
}
function labelled(sources: RagSource[]) { return sources.map((source, i) => ({ ...source, label: i + 1 })); }
function mergeSources(sources: RagSource[]): RagSource[] {
  const groups: RagSource[] = [];
  for (const source of [...sources].sort((a, b) => a.noteId.localeCompare(b.noteId) || a.chunkIndex - b.chunkIndex)) {
    const previous = groups.at(-1);
    if (previous && previous.noteId === source.noteId && previous.page === source.page && previous.sectionHeading === source.sectionHeading && source.startOffset <= previous.endOffset + 1 && source.startOffset >= previous.startOffset) {
      const overlap = Math.max(0, previous.endOffset - source.startOffset);
      previous.text += (overlap ? "" : "\n") + source.text.slice(overlap);
      previous.endOffset = Math.max(previous.endOffset, source.endOffset);
      previous.id += `:${source.id}`;
      previous.score = Math.max(previous.score, source.score);
      const rank = (a: number | null, b: number | null) => a === null ? b : b === null ? a : Math.min(a, b);
      previous.bm25Rank = rank(previous.bm25Rank, source.bm25Rank); previous.vectorRank = rank(previous.vectorRank, source.vectorRank);
    } else groups.push({ ...source });
  }
  return groups;
}

function finalize(sources: RagSource[]) {
  return labelled(mergeSources(sources).sort((a, b) => b.score - a.score || a.noteId.localeCompare(b.noteId) || a.chunkIndex - b.chunkIndex));
}
const unranked = (id: string, score: number): Candidate => ({ id, score, bm25Rank: null, vectorRank: null });
const comparable = (text: string) => text.replace(/\s+/g, " ");

/** Turns ranked chunks into the numbered passages the model reads, in three passes that each stop at the budget. */
export function selectContext(chunks: Chunk[], candidates: Candidate[], budgetBytes = 5500, maxPassages = 16): RagSource[] {
  if (!candidates.length) return [];
  const byId = new Map(chunks.map((chunk) => [chunk.id, chunk]));
  const ranks = new Map(candidates.map((candidate) => [candidate.id, candidate]));
  const selected = new Map<string, RagSource>();
  const fits = (sources: RagSource[]) => { const result = finalize(sources); return result.length <= maxPassages && contextBytes(result) <= budgetBytes; };

  // Pass 1: the whole leading document, if it is short and clearly the right one.
  const whole = leadingDocument(chunks, candidates[0], ranks);
  if (fits(whole)) for (const source of whole) selected.set(source.id, source);

  // Pass 2: the ranked chunks, best first, skipping repeated text.
  const seen = new Set([...selected.values()].map((source) => comparable(source.text)));
  for (const candidate of candidates) {
    const chunk = byId.get(candidate.id);
    if (!chunk || selected.has(chunk.id) || seen.has(comparable(chunk.text))) continue;
    const source = asSource(chunk, candidate);
    if (!fits([...selected.values(), source])) continue;
    selected.set(source.id, source); seen.add(comparable(chunk.text));
  }

  // Pass 3: neighbours from the same section. Unrelated sections/documents
  // cannot sneak in as neighbours.
  for (const primary of [...selected.values()]) {
    if (!primary.sectionHeading) continue;
    for (const neighbour of chunks.filter((chunk) => chunk.noteId === primary.noteId && chunk.page === primary.page && chunk.sectionHeading === primary.sectionHeading && Math.abs(chunk.chunkIndex - primary.chunkIndex) === 1)) {
      if (selected.has(neighbour.id)) continue;
      const source = asSource(neighbour, ranks.get(neighbour.id) ?? unranked(neighbour.id, primary.score / 2));
      if (fits([...selected.values(), source])) selected.set(source.id, source);
    }
  }
  return finalize([...selected.values()]);
}

/** Every chunk of the best chunk's note, when it is the only note in scope or both
 * retrievers put that chunk in their top three. Otherwise nothing. */
function leadingDocument(chunks: Chunk[], top: Candidate, ranks: Map<string, Candidate>): RagSource[] {
  const best = chunks.find((chunk) => chunk.id === top.id);
  if (!best) return [];
  const document = chunks.filter((chunk) => chunk.noteId === best.noteId);
  const onlyNote = document.length === chunks.length;
  const consensus = top.bm25Rank !== null && top.bm25Rank <= 3 && top.vectorRank !== null && top.vectorRank <= 3;
  if (!(onlyNote || consensus) || document.length > 20) return [];
  return document.map((chunk) => asSource(chunk, ranks.get(chunk.id) ?? unranked(chunk.id, top.score / 2)));
}
