# RAG study guide

This guide teaches retrieval-augmented generation (RAG) using the code in this project. Read it with the code open. Code is referred to by file and function name, so search for the name. For a compact list of settings and limits, see [RAG.md](RAG.md).

## What RAG is

A language model knows only what it saw in training and what is in its prompt. It has never seen your notes. You could paste every note into the prompt, but a small local model has limited space, and extra text makes it slower and easier to distract.

RAG solves this in two parts:

1. **Retrieve**: search your notes for the few passages related to the question.
2. **Generate**: give the model those passages and ask it to answer from them.

The model's weights never change. When you edit a note, the next question uses the new text. Because the app knows which passages it sent, it can also show sources.

A wrong answer can come from either part. Retrieval may miss the right passage, or the model may misuse a good one. Always check which part failed before you change anything.

## The two paths

```mermaid
flowchart TD
  subgraph Indexing["Indexing: RagService.sync"]
    N[Saved notes and files] --> X[Extract text]
    X --> C[Split into chunks]
    C --> E[Embed each chunk]
    E --> I[(search-index.sqlite)]
  end
  subgraph Asking["Question: RagService.ask"]
    Q[Question] --> R[Resolve follow-up]
    R --> F[Update index, keep selected folder]
    F --> K[BM25 keyword ranking]
    F --> V[Cosine vector ranking]
    K --> U[Combine with RRF]
    V --> U
    U --> S[Select passages that fit]
    S --> G[Local model writes JSON]
    G --> A[Check citations]
    A --> O[Answer with sources]
  end
  I --> F
```

Indexing runs at the start of a question. Unchanged notes are reused, so usually only new or edited notes cost time.

## Each step

`ask` in `electron/rag.ts` is the whole path, with eight numbered steps. Step 3 there is indexing, which is steps A to D below.

### A. Extract text

- **Idea:** search needs plain text.
- **Code:** `extract` in `electron/rag.ts`, and `pdfPageText` in `electron/chunking.ts`.
- **Why this way:** written notes, TXT and Markdown already have text. PDF.js reads PDFs page by page, so a source can name its page.
- **Without it:** a PDF would be invisible to search. A scanned PDF still is, because it holds pictures of text; the app shows a notice.

### B. Split into chunks

- **Idea:** a chunk is the unit that search finds and the model reads.
- **Code:** `structuredChunks` in `electron/chunking.ts`.
- **Why this way:** it splits at headings and page ends first, then cuts sections longer than 1,000 characters at a space or line break. The 120-character overlap helps a sentence at a cut survive in one of the two chunks.
- **Without it:** one vector for a long note blurs its topics together. Chunks that are too small lose the context that gives them meaning.

### C. Embed

- **Idea:** an embedding model turns text into a list of numbers (a vector). Texts with similar meaning get vectors that point in similar directions.
- **Code:** `documentInput` and `questionInput` in `electron/retrieval.ts`, `embed` in `electron/ollama.ts`, called by `indexNote` in `electron/rag.ts`.
- **Why this way:** the title and heading are embedded with the chunk, because "Due on Wednesday" alone does not say what is due. The `search_document:` and `search_query:` prefixes are the format nomic-embed-text was trained with.
- **Without it:** search could match only the exact words you typed.

### D. Save the index

- **Idea:** embedding is slow, so keep the results.
- **Code:** `sync`, `readCache` and `fingerprint` in `electron/rag.ts`.
- **Why this way:** a hash of each note shows whether it changed. The index also stores the embedding model and a chunker version (`sections-v2`), because vectors from different models cannot be compared. The new index replaces the old one only when complete, so Stop or an error cannot damage it.
- **Without it:** every question would embed the whole library, or search would use old text.

The index is a copy made from your notes. Deleting it loses nothing except time.

### E. Resolve a follow-up question

- **Idea:** "Which university was that?" cannot be searched, because "that" has no meaning on its own.
- **Code:** `needsConversation` and `resolveQuestion` in `electron/query.ts`.
- **Why this way:** a pattern check decides whether the question needs the last turn. Only then does the model rewrite it. If the reference stays unclear, the app asks you.
- **Without it:** search would look for the word "that". If every question were rewritten instead, old topics would leak into new questions.

### F. Rank by keyword: BM25

- **Idea:** score a chunk by the question words it contains. Rare words count more, repeats count less each time, and long chunks are penalised.
- **Code:** `bm25`, `tokenize` and `keywordQuery` in `electron/retrieval.ts`.
- **Why this way:** it is exact, fast and explainable. It suits names and codes such as "SDC". `keywordQuery` adds a few related words, such as "degree" when you ask about study.
- **Without it:** an exact code or name could lose to a passage that is only similar in topic.

### G. Rank by meaning: cosine similarity

- **Idea:** compare the direction of the question vector with each chunk vector. 1 means the same direction.
- **Code:** `cosine` and `rankCandidates` in `electron/retrieval.ts`.
- **Why this way:** the library is capped at 5,000 chunks, so the app compares against all of them. Vector databases use approximate search to handle far larger collections.
- **Without it:** "groceries" would not find a note that says "ingredients".

A cosine score is not a confidence percentage. Something always ranks first, even when no note has the answer.

### H. Combine the rankings: RRF

- **Idea:** BM25 and cosine scores use different scales, so do not add them. Reciprocal rank fusion adds `1 / (60 + rank)` from each list.
- **Code:** `fuse` in `electron/retrieval.ts`.
- **Why this way:** it needs no training or score conversion, and it rewards chunks that both methods like. 60 is a common default that softens the gap between first and second place.
- **Without it:** you would have to pick one method, or choose weights with no evidence for them.

### I. Select the context

- **Idea:** ranking orders chunks. Selection decides what the model actually reads.
- **Code:** `selectContext` in `electron/retrieval.ts`, and `promptBytes` in `electron/answer.ts`.
- **Why this way:** it makes three passes: the whole leading note if it is short and clearly relevant, then ranked chunks, then neighbours from the same section. Overlapping chunks are merged and exact repeats skipped. The full prompt may use 6,500 bytes, which leaves room for the answer.
- **Without it:** the prompt could overflow, or repeated text could push out useful evidence.

### J. Generate

- **Idea:** ask the model to answer only from the numbered sources.
- **Code:** `ANSWER_SYSTEM`, `answerMessages` and `answerFormat` in `electron/answer.ts`, and `generate` in `electron/rag.ts`.
- **Why this way:** the model must return JSON in which each claim lists its source numbers. Low temperature (0.1) keeps wording steady. Earlier answers are left out, so an old mistake is not treated as evidence.
- **Without it:** you would get fluent text with no link to your notes.

### K. Check the answer

- **Idea:** do not trust the model to follow the rules.
- **Code:** `checkedAnswer` in `electron/answer.ts`.
- **Why this way:** broken JSON, missing citations and source numbers that do not exist are withheld. The app writes the `[1]` labels itself.
- **Without it:** an invented citation would look real.

This check proves that source 1 exists. It does **not** prove that source 1 supports the claim. Open the source and read it.

Testing with 91 questions showed the gap. The note said "references in APA style", and the model answered "You do not need APA style [1]". So `checkedAnswer` also compares words. If the answer says "not" and the note never does, or the answer has a number that is not in the note, the app shows the note's own sentence instead. This catches common slips, not every wrong answer.

## One question, traced

These values come from a real run with `nomic-embed-text:latest` and `qwen3.5:2b-q4_K_M` on three made-up notes. To reproduce them, copy the script in the [appendix](#appendix-the-trace-script) to `work/rag-trace.ts` and run it from the project folder:

```
npx tsx work/rag-trace.ts
```

It uses a temporary folder and never opens your real notes. Another model version may give different numbers, and the answer wording can vary.

**Question:** When do we hand in the SDC prototype?

**1. Chunks.** The three notes became six chunks, one per section. The offsets are positions in the note's text.

| Chunk | Offsets | Text after the heading |
| --- | --- | --- |
| SDC Hackathon / Deliverables | 0-70 | Teams must submit a working prototype and a slide deck. |
| SDC Hackathon / Deadline | 71-118 | Submissions close on Friday at noon. |
| SDC Hackathon / Teams | 119-165 | Each team may have up to four members. |
| Database assignment / Requirements | 0-70 | Hand in the ER diagram and SQL scripts as one ZIP file. |
| Database assignment / Deadline | 71-107 | Due on Wednesday at 5 PM. |
| Dinner plans / Ingredients | 0-44 | Buy rice, eggs and vegetables. |

**2. Vectors.** Each chunk became 768 numbers. The question's vector starts `-0.00099, 0.00619, -0.16875`. The single numbers have no readable meaning; only comparisons do.

**3. Two rankings, then RRF.**

| Chunk | BM25 | BM25 rank | Cosine | Vector rank | RRF |
| --- | --- | --- | --- | --- | --- |
| SDC / Deliverables | 2.078 | 2 | 0.735 | 1 | 0.03252 |
| SDC / Deadline | 0.740 | 3 | 0.719 | 2 | 0.03200 |
| Database / Requirements | 4.039 | 1 | 0.496 | 5 | 0.03178 |
| SDC / Teams | 0.689 | 4 | 0.604 | 3 | 0.03150 |
| Database / Deadline | none | none | 0.539 | 4 | 0.01563 |
| Dinner / Ingredients | none | none | 0.403 | 6 | 0.01515 |

BM25 put the wrong note first. "Hand in the ER diagram" contains `hand`, `in` and `the`, and each appears in only one of the six chunks, so each counts as rare. The vectors put that chunk fifth.

RRF for the top three:

```
SDC / Deliverables        1/(60+2) + 1/(60+1) = 0.01613 + 0.01639 = 0.03252
SDC / Deadline            1/(60+3) + 1/(60+2) = 0.01587 + 0.01613 = 0.03200
Database / Requirements   1/(60+1) + 1/(60+5) = 0.01639 + 0.01538 = 0.03178
```

A chunk missing from one list gets nothing from it: Database / Deadline has only `1/(60+4) = 0.01563`.

**4. Context.** This question asks for one fact, so only the top four chunks were sent, using 581 bytes and numbered in the order of the table. Source 1 was Deliverables and source 2 was Deadline. A small model misses a single fact among many passages. A summary or a list can use up to 16, if they fit the budget.

**5. Raw model reply.**

```json
{ "kind": "answer", "claims": [ { "text": "The SDC prototype must be submitted as a working prototype and a slide deck.", "sources": [1] } ] }
```

**This reply is wrong.** The question was *when*, and the model said *what*. Retrieval worked: "Submissions close on Friday at noon" was source 2. Generation failed. The citation is valid, because source 1 exists and does say this. Changing the chunk size or RRF would not fix it.

**6. Final answer.** `Your note says: "Submissions close on Friday at noon." [2]`

`checkedAnswer` noticed that a *when* question got an answer with no date or time. So it looked in the cited note for the sentence with a date or time that shares most words with the question, and showed that instead. This check knows only one kind of mistake. A wrong date from the right note would pass it.

Now ask it more directly:

```
npx tsx work/rag-trace.ts "When do SDC submissions close?"
```

SDC / Deadline came first in both lists (BM25 4.029, cosine 0.826), so its RRF was `1/61 + 1/61 = 0.03279`. The answer was "SDC Hackathon submissions close on Friday at noon. [1]", which is correct.

## Measuring retrieval

One example proves little. `scripts/evaluate-rag.ts` asks 15 questions about eight made-up notes, where the right section is already known. It tests retrieval and context selection, not the written answer.

- **Recall@3:** how much of the expected evidence is in the top three.
- **MRR:** 1 if the right section is first, 1/2 if second, 1/3 if third, averaged over the questions.
- **Context coverage:** how often the expected section reached the prompt.

```
npx tsx scripts/evaluate-rag.ts                  # needs Ollama
npx tsx scripts/evaluate-rag.ts --keyword-only   # BM25 only, no Ollama
```

| Mode | Recall@1 | Recall@3 | MRR | Context coverage |
| --- | --- | --- | --- | --- |
| Keyword | 0.533 | 0.800 | 0.683 | 0.933 |
| Vector | 0.933 | 1.000 | 0.967 | 1.000 |
| Hybrid | 0.600 | 1.000 | 0.789 | 1.000 |

Vector search alone beats hybrid here. The questions are everyday sentences and the notes are tiny, which suits vectors. Hybrid is a safer guess for exact names and codes, but this small test does not prove that it is better.

## Reading order

1. `ask` in `electron/rag.ts`: the whole path. Skip the details the first time.
2. `electron/chunking.ts`: `structuredChunks`.
3. `electron/retrieval.ts`: from top to bottom.
4. `electron/answer.ts`: the prompt, the schema and the check.
5. `electron/query.ts`: follow-up questions.
6. `sync` and `indexNote` in `electron/rag.ts`: caching and safety.
7. `electron/evaluation.ts` and `scripts/evaluate-rag.ts`: measuring.
8. `tests/rag.test.ts`: each test name states a promise the code keeps.
9. `electron/ollama.ts`, and `read` in `electron/library.ts`: talking to Ollama and reading stored files.

## Exercises

Write down your prediction before each run. Change one thing at a time and undo it afterwards. The numbers below are from real runs, compared with the table above.

If you want to see a chunking or embedding change **in the app**, also change `sections-v2` in `sync` to a new name. Otherwise the app keeps using the saved chunks. The evaluation script always embeds again.

1. **Chunk size.** In `structuredChunks`, set `size = 60, overlap = 15` and run the evaluation. The 18 chunks become 27. Hybrid MRR rose from 0.789 to 0.889. Look at the `text` a chunk now holds. Would you want to answer from it? Why might long notes behave differently from these tiny ones?
2. **Turn off one retriever.** In `rank` in `electron/rag.ts`, pass `"keyword"` or `"vector"` as a fourth argument to `rankCandidates`, then run the trace script. Look at the order of `SOURCES` in the prompt. The table at the end is calculated separately, so it still shows both rankings.
3. **Remove the title.** Take the title out of `documentInput` and out of the `docs` line in `bm25`. Hybrid Recall@3 fell from 1.000 to 0.867, and keyword MRR from 0.683 to 0.500. Find the questions that broke in the JSON report and explain why.
4. **Remove the extra keywords.** Make `keywordQuery` return only `question`. Keyword Recall@3 fell from 0.800 to 0.667, but hybrid did not change. What does that say about whether the list is worth keeping?
5. **Change the RRF constant.** Set `k = 1` in `fuse`. Work out the top three RRF scores of the traced question by hand, and check them with the trace script. Hybrid MRR in the evaluation moved only from 0.789 to 0.800.
6. **Ask something the notes cannot answer.** Run the trace with "What is my passport number?". No chunk matched a keyword, but the best cosine was still 0.539. The model returned `insufficient`. Could you pick a cosine cut-off that rejects this question and keeps good ones? Compare the scores in other traces first.
7. **Repair the raw reply.** Remove the "Asked when" check from `checkedAnswer`, so you see the model's own answer. Try to make "When do we hand in the SDC prototype?" return the deadline by editing `ANSWER_SYSTEM`. Then check that "When do SDC submissions close?" and the passport question still behave. Better wording for one question can break another.
8. **Add a test case.** Add a note and two questions to `scripts/evaluate-rag.ts`: one that reuses the note's words and one that avoids them. Compare the keyword and vector results.

## Limits

- **Tasks are not indexed.** Only notes and imported files are searched.
- **Indexing happens on a question, not on save.** The first question after a large import is slow.
- **No OCR.** Scanned PDFs have no text to search. Complex PDF layouts may come out in the wrong order.
- **Answers can be wrong with a valid citation**, as the raw reply in the trace shows. The checks catch only some of these.
- **The library is capped at 5,000 chunks**, all held in memory and compared one by one.
- **Extra keywords, follow-up detection and heading names are English only.**
- **Text in a note can try to give the model orders.** The prompt says to ignore them, which lowers the risk but does not remove it. The answer model has no tools, so it cannot change your data.

## RAG and the planning agent

| | A question about your notes (RAG) | A plan or a goal (agent) |
| --- | --- | --- |
| Who picks the next step | The code; always the same steps | The model, from the tools it is allowed |
| Model calls | One to answer, plus one for some follow-ups | Several, up to a limit |
| Result | An answer with sources | A proposal you approve |
| Main code | `ask` in `electron/rag.ts` | `plan` in `electron/agent.ts` |

The agent uses this pipeline too. Its `search_notes` tool calls `search` in `electron/rag.ts`, which indexes, ranks and selects passages but does not write an answer. RAG is a way to give a model the right information. An agent is a loop that lets a model choose actions. See [AGENT.md](AGENT.md).

## Glossary

- **BM25:** a keyword scoring formula based on word rarity, repetition and text length.
- **Chunk:** a small piece of a note that is searched and sent to the model.
- **Context:** the text the model can see for one request.
- **Cosine similarity:** how closely two vectors point in the same direction.
- **Embedding:** a vector that represents the meaning of a text.
- **Fingerprint:** a hash that changes when the note changes.
- **Grounded:** supported by the supplied sources.
- **Hallucination:** a statement the model made up.
- **Hybrid search:** keyword and vector search used together.
- **Index:** saved chunks and vectors, prepared for searching.
- **Prompt injection:** text in a document that tries to give the model orders.
- **RRF:** reciprocal rank fusion; it combines rankings by position, not by score.
- **Temperature:** how much randomness the model uses when choosing words.
- **Token:** a piece of a word; models read and write tokens.

## Appendix: the trace script

Save this as `work/rag-trace.ts`. Git ignores the `work` folder. If you use other models, change the two names in the `rag.ask` call.

```ts
// Run from the project folder: npx tsx work/rag-trace.ts "optional question"
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import initSqlJs from "sql.js";
import { DatabaseStore } from "../electron/database";
import { Ollama } from "../electron/ollama";
import { RagService } from "../electron/rag";
import { bm25, cosine, fuse, keywordQuery, type Chunk } from "../electron/retrieval";
import { createNote } from "../src/lib/model";

const question = process.argv[2] ?? "When do we hand in the SDC prototype?";
const notes = [
  createNote("SDC Hackathon", "# Deliverables\nTeams must submit a working prototype and a slide deck.\n# Deadline\nSubmissions close on Friday at noon.\n# Teams\nEach team may have up to four members.", null),
  createNote("Database assignment", "# Requirements\nHand in the ER diagram and SQL scripts as one ZIP file.\n# Deadline\nDue on Wednesday at 5 PM.", null),
  createNote("Dinner plans", "# Ingredients\nBuy rice, eggs and vegetables.", null),
];

// Records what the app sends to Ollama and what comes back.
let questionVector: number[] = [];
class Recorder extends Ollama {
  override async embed(model: string, texts: string[], signal?: AbortSignal) {
    const vectors = await super.embed(model, texts, signal);
    console.log("\nEMBEDDED", texts, "->", vectors[0].length, "numbers each, starting", vectors[0].slice(0, 3));
    if (texts[0].startsWith("search_query:")) questionVector = vectors[0];
    return vectors;
  }
  override async request(endpoint: string, body?: unknown, signal?: AbortSignal) {
    const response = await super.request(endpoint, body, signal);
    if (endpoint === "chat") console.log("\nPROMPT", JSON.parse((body as { messages: { content: string }[] }).messages[1].content), "\nRAW MODEL REPLY", response.message.content);
    return response;
  }
}

async function main() {
  const wasm = path.resolve("node_modules/sql.js/dist/sql-wasm.wasm");
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "notelah-trace-")); // never the real workspace
  const store = new DatabaseStore(folder);
  await store.initialize(wasm);
  await store.save({ ...store.load(), notes });
  const rag = new RagService(store, new Recorder());
  await rag.initialize(wasm);
  try {
    const reply = await rag.ask({ question, folderId: null, chatModel: "qwen3.5:2b-q4_K_M", embeddingModel: "nomic-embed-text:latest", history: [] });

    const SQL = await initSqlJs({ locateFile: () => wasm });
    const index = new SQL.Database(await fs.readFile(rag.location));
    const chunks: Chunk[] = index.exec("SELECT data FROM documents")[0].values.flatMap(([data]) => JSON.parse(String(data)).chunks);
    index.close();
    const keyword = bm25(chunks, keywordQuery(question));
    const semantic = chunks.map((chunk) => ({ id: chunk.id, score: cosine(chunk.vector, questionVector) })).sort((a, b) => b.score - a.score);
    const fused = fuse(keyword, semantic);
    const score = (list: { id: string; score: number }[], id: string) => list.find((row) => row.id === id)?.score.toFixed(3) ?? "none";
    console.log("\nCHUNKS, best first");
    console.table(fused.map((row) => {
      const chunk = chunks.find((item) => item.id === row.id)!;
      return { chunk: `${chunk.title} / ${chunk.sectionHeading}`, offsets: `${chunk.startOffset}-${chunk.endOffset}`, bm25: score(keyword, row.id), bm25Rank: row.bm25Rank, cosine: score(semantic, row.id), vectorRank: row.vectorRank, rrf: row.score.toFixed(5) };
    }));
    console.log("REPLY", { kind: reply.kind, answer: reply.answer, warnings: reply.warnings, trace: reply.trace });
  } finally {
    rag.close(); store.close();
    await fs.rm(folder, { recursive: true, force: true });
  }
}
void main();
```
