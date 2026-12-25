# Planning and goal-breakdown agent

The desktop Chat page has **Ask my notes** (existing RAG), **Plan my day** (schedule existing tasks), and **Break down a goal** (suggest new tasks). Requests for a checklist or "what tasks do I need?" in Plan my day also route to goal breakdown. Both agent flows inspect existing work, optionally search notes, and return a proposal. New tasks or date changes require explicit user approval. The model cannot delete work, mark tasks complete, browse the web, or execute commands.

## Is this an AI agent or only an LLM?

It is a local LLM inside a small, controlled agent loop. The LLM only produces text. Ordinary code gives it a short list of tools, checks each answer, runs the chosen read-only tool, and passes the result back. That loop is what makes it an agent, but a limited one: at most eight decisions, no agent framework, and no tool that can write.

| The model decides | The code decides |
| --- | --- |
| Which offered read-only tool to use next | Which tools are offered at each step, and when to stop |
| The suggested tasks, their order, and why the first one comes first | Whether the answer is valid, which duplicates to drop, and that "Start with" always names item 1 |
| For a day plan: which listed tasks, minutes and reasons | Whether the task IDs are real and the total fits the time budget |
| Nothing about saving | The date, the backup, the write and Undo, and only after you click the button |

The call path for a goal typed on Today:

1. `Workspace` hands `{ text, date }` to `ChatWorkspace`, whose `send()` calls `window.notelah.agentPlan()`.
2. The `agent:plan` handler in `electron/main.ts` calls `AgentService.plan()`.
3. `plan()` loops: `Ollama.request("chat")` returns JSON, `parseAgentAction()` validates it, and code runs `list_tasks` or `search_notes` (`RagService.search()`).
4. On `propose_tasks`, `plan()` stores a pending proposal and returns it. Nothing is saved.
5. `AgentPlan` shows the card; `firstStep()` picks the "Start with" task.
6. **Add tasks** calls `agent:apply`, then `AgentService.apply()`: check the fingerprint, back up, save. `AgentService.undo()` reverses it.

## Request and tools

The form supplies a date, 5–480 available minutes, an optional session preference, and the latest message. Up to two previous planning summaries and their proposed task durations provide session context. Current tasks and notes are fetched again through tools; previous conversation is not authoritative application state.

The selected local chat model chooses one structured JSON tool request per turn:

- `list_tasks`: up to 40 unfinished tasks, sorted by planned day and creation time; an optional query filters titles. Reports truncation. Completed tasks are excluded.
- `get_task`: details of a task already returned by `list_tasks`; note text is limited to 1,200 characters. Offered only when a listed task has a note.
- `search_notes`: at most one hybrid search over the selected notes folder or all notes, using the existing BM25/vector/RRF pipeline. No second answer-generation call is needed. If the model leaves the query empty, a goal breakdown searches for the goal itself and keeps only closely related passages (cosine similarity of at least 0.62), so an unrelated note cannot take over the checklist; a day plan skips the search, because "Plan my day" names no topic and unrelated notes mislead the plan. The task list is workspace-wide regardless of notes scope.
- `propose_plan`: one to eight distinct inspected task IDs, estimated durations, and reasons. The backend supplies actual titles and prior planned dates, checks total time against the budget, and returns an opaque approval token.
- `propose_tasks`: one to six new task titles and notes in the order to do them, a summary, an optional reason why the first comes first, and up to five assumptions. The backend assigns IDs, omits repeated titles and titles matching an unfinished task (a completed task can be planned again), and returns an approval token. It is available in both modes; day planning uses it when no existing task fits. It never adds tasks by itself.
- `ask_user`: return a clarification without a plan or approval token. It is offered only before the task list is read. After a rejected response, a breakdown that has read the list is offered only `propose_tasks`. A day plan gets at most three lookups and must then propose; if it only re-drafts tasks that already exist, it is asked once to schedule them instead. Small models otherwise ask needless questions or keep looking instead of proposing.

The model has no write tool. `agent:apply` and `agent:undo` are separate IPC handlers reached by review-card buttons, not tools exposed to the model. Application code validates tool names, strict argument schemas, task eligibility, duplicate IDs, budgets, and source scope. The agent uses structured JSON decisions because a small local model's native tool-calling support may vary.

## Review and changes

Both cards open with **Start with**, which code always takes from item 1 of the list. A checklist's reason is left out when it is missing, too long, or was written about a task dropped as a duplicate; a day plan reuses the first item's reason.

The plan card lists selected tasks in suggested order, estimated minutes, reasons, and old/new dates. It also exposes a tool activity log and consulted passages. Users can dismiss it or change their request, budget, date, or session preference and generate a new proposal. Direct item editing is not implemented.

Applying a plan saves **only planned dates** and update timestamps for the selected tasks. The current task schema has no persistent duration, priority, or within-day order fields. Those suggestions remain in the chat. A planned date is not a deadline.

A goal-checklist card shows suggested titles, descriptions, assumptions, and any consulted passages. **Add tasks** creates exactly those tasks on the plan date, with no completion mark or duration, and opens that day. Their creation times are one millisecond apart so the suggested order survives a reload. A goal typed into the prompt on **Today** starts this same flow for the day being viewed. Existing tasks remain unchanged. Notes record that these are AI suggestions, the user's goal, and assumptions to verify. This is a project checklist, not a promise to finish the entire goal within the day-planning budget. Dismiss or request a revised checklist if the suggestions need changes; direct item editing is not implemented. Undo removes the additions only if the workspace has no newer edits.

The goal-generation prompt omits the scheduling date and numeric day budget. A limited English parser recognizes explicit domain choices such as "on second domain" and presents them separately as stated constraints. When one domain was selected, common cross-domain formulations are rejected and can use the single correction attempt. This targeted check prevents the reported "combine both domains" mistake; it is not general semantic verification of all user constraints or task descriptions.

Approval tokens expire after 30 minutes, are single-use, and are held only in main-process memory. A fingerprint of the entire workspace must still match the planning snapshot. Application saves and agent writes use the same main-process queue. The renderer waits for its save queue and prevents concurrent edits during apply/undo. A complete recovery backup is required before either write.

The applied card shows an action receipt and offers Undo for 30 minutes in the current session. Undo requires the entire workspace to match the post-apply state; it refuses to overwrite subsequent edits. It restores the previous workspace through the normal validated save path. There is no permanent agent audit-log database. Closing/reloading Chat clears visible conversation; restarting the application also clears approvals and undo tokens. The normal backup files persist independently.

## Bounds and remaining limitations

- Eight model/tool decisions, a three-minute overall timeout, one notes search, bounded prompt/result sizes, and a user Stop control. One rejected-response correction is allowed inside the same eight-decision budget, including malformed arguments, duplicate/over-budget scheduling proposals, and detected domain-scope conflicts. A repeated rejected response returns a clarification with no approval token. There are no automatic tool-execution retries or background jobs. Small models may still fail or ask for clarification; the application does not relax write permissions or time limits to force a result.
- Tool arguments are validated according to the selected tool. Unused fields are discarded rather than allowing irrelevant malformed plan placeholders to break a clarification. Task IDs offered in structured generation are restricted to tasks actually inspected; backend eligibility checks still run before any proposal is accepted.
- Research task breakdowns do not require uploaded documents: the model can suggest general actions based on the stated goal. Missing event facts should become verification tasks or explicit assumptions, rather than invented rules. A selected domain should be respected, not re-selected. Neither mode performs internet research or verifies current hackathon rules.
- A conservative English routing check recognizes checklist/task-breakdown wording and sends it to goal breakdown. **Break down a goal** explicitly selects this behavior without relying on keyword routing. There is no separate research gate: other requests in Plan my day go to the planner, which can schedule existing tasks or draft new ones. A clarification card offers **Ask my notes instead** and keeps the original question without submitting it. This heuristic does not guarantee correct interpretation of every request.
- Ollama remains restricted to localhost; model capability checks exclude declared cloud models. No additional model is downloaded by this feature.
- Retrieved passages, task notes, titles, and previous conversation are explicitly marked as untrusted data. The system prompt tells the model not to follow embedded instructions. This reduces prompt-injection risk but cannot prove model compliance. Structural permission checks and approval-before-write remain necessary even if the model is misled.
- Session preferences are instructions to the model, not hard scheduling constraints enforced by a parser. The overall numeric time budget is enforced in code. No persistent saved preference or vector memory of chat messages is implemented.
- Estimates, suggested tasks, task selection, assumptions, and reasons may be poor or unsupported. Consulted passages are shown for inspection, not represented as semantic proof of each recommendation. Suggested new tasks are not automatically saved. No verified extraction of event requirements is claimed.
- Safety tests use deterministic model fixtures and isolated databases. They verify enforcement, not universal model reasoning or injection resistance. Adversarial tests put an instruction inside a note and script the model to obey it: the note text stays in a user message as `untrustedData` (never the system prompt), invented tools, completed or unseen task IDs, and a second search are rejected, the database bytes stay unchanged, and drafted tasks still need approval. Live QA should also use synthetic data, never the personal workspace.

## Validation

Run `npm run typecheck`, `npm test`, and `npm run build`. With the configured Qwen and Nomic models installed and Ollama running, `node scripts/agent-qa.cjs` exercises live planning, review, apply, navigation, undo, narrow layout, and Stop in a path-verified isolated workspace. The script deletes its own temporary fixtures on completion.

`node scripts/agent-research-qa.cjs` checks that a conversational hackathon research request with no matching task or brief gets a new-task draft, safe recovery from two deliberately malformed model responses, and switching to note search without changing any tasks. The draft comes from the live model, so it can vary; the malformed-response recovery is deterministic.

`node scripts/today-prompt-qa.cjs` picks an example goal on Today in a fresh workspace and checks that it is sent to the agent exactly once, that approval creates the tasks on that day, that they keep the card's order with **Start with** naming the first, and that the app returns to Today showing them.

`node scripts/agent-breakdown-qa.cjs` uses the reported conversational hackathon task-list request with an unrelated existing task and no imported brief. It checks that the live model returns a new-task checklist, proposals leave data untouched, approval adds the tasks to the plan date and opens that day, unrelated tasks are preserved, and Undo restores the original fixture.
