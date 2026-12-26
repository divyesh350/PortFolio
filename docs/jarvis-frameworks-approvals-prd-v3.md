# JARVIS v3 • Frameworks, editable approvals and browser integration

**Product and engineering requirements | 26 December 2026 | Consolidated implementation plan**

[PortFolio source baseline](https://github.com/divyesh350/PortFolio/tree/b19f0f87f9262adc33ac523ccdd8aef21e712d27) · Chat, Voice, Inbox, Today and Plan

This revision supersedes Editable Approvals v2 for implementation. Sections 01A and 01B govern framework selection, migration and optimization. It retains the field matrix and acceptance cases, records what landed and prioritizes failures observed after implementation. The new contracts below take precedence over earlier examples. All target behavior and test cases are requirements until verified.

## 01 / Release decision

**Keep the existing editor. Hold release until a user can trust that the last preview is exactly what gets saved.** The main failure to prevent is a person correcting a draft, pressing Approve and discovering that an earlier value was saved or that the correction disappeared.

| Priority | Owner outcome                                                           | Exit condition                                                                           |
| -------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| P0       | My changes survive failures and only the version I reviewed can execute | A01–A04, A08 and finance fixtures pass under retries, concurrency and offline simulation |
| P1       | I can edit naturally, through voice or by hand, across Life OS          | A05–A07, A09 and all 12 destination tests pass                                           |
| P2       | Connected services show exactly what will happen                        | A10 plus service-specific tests pass before enabling each adapter                        |

**Already present** — 12 entity definitions, draft history, PATCH and suggest routes, individual and batch decision endpoints, finance planning and exact currency validation. Reuse the existing router, proposal decision service and database. Keep FastAPI, Next.js, PostgreSQL, Redis and ARQ. Introduce LangChain and LangGraph within the existing backend. Obscura is an optional worker service.

**Evidence boundary** — Targeted source review and earlier isolated checks on the same commit. The [CI run](https://github.com/divyesh350/PortFolio/actions/runs/51956272058) reported 473 backend passes, six failures and 20 skips. The 43 observed editable-approval and money cases passed. One missing .env.example and five AUTH_SECRET setup failures need separate CI remediation. No signed-in deployment or end-to-end voice verification is claimed. The budget screenshot alone cannot establish which proposal created General ₹0.01.

## 01A / Architecture decision • Frameworks first

**Product direction** — Use established frameworks for general AI and application infrastructure. Keep custom code for JARVIS business rules, permissions, account scope, UI and adapters. A new helper that replicates a supported framework feature needs a failing compatibility case, measured cost or missing capability documented in the PR. Apply this to migrated flows incrementally. Preserve current behavior during rollout.

| Responsibility                                                     | Default owner                                                                                              | JARVIS-specific boundary                                                                                 |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Model invocation, streaming, structured output and tool interfaces | LangChain Python and supported provider integrations                                                       | Existing llm_router selects an eligible model under the owner's budget, privacy and cooldown settings    |
| Open-ended research requiring iterative tool selection             | LangChain create_agent, which already runs on LangGraph                                                    | Supply only registered read tools, bounded iterations and a per-run budget                               |
| Predictable approval workflow                                      | LangGraph StateGraph, interrupt, Command and PostgreSQL checkpointing                                      | JarvisProposal is the authoritative editable record. A checkpoint cannot grant permission                |
| Validation and persistence                                         | Pydantic v2, SQLAlchemy, PostgreSQL and existing migration tooling                                         | Field permissions, exact paise, finance planning, scoped target resolution and operation receipts        |
| Background dispatch                                                | Existing Redis and ARQ                                                                                     | ARQ delivers jobs. LangGraph owns the workflow position. One retry budget per operation                  |
| Knowledge retrieval                                                | Existing scoped SQL and pgvector exposed through LangChain retrievers or tools                             | Preserve private/public separation, tombstones, ranking and freshness. No parallel memory store          |
| Web editing                                                        | React Hook Form with schema validation, TanStack Query for server state, existing Zustand for transient UI | Reuse equivalent installed libraries first. Keep one form state, one query cache and one active draft ID |
| Browser                                                            | Playwright/CDP with optional Obscura engine and Chromium fallback                                          | Provider eligibility, safe navigation, visible handoff and verified receipts                             |

Do not run both a custom tool loop and create_agent for one request. Use one owner of the pause per action. For the editable Life OS workflow use an explicit LangGraph interrupt. For a separate generic tool that needs simple approval, LangChain human-in-the-loop middleware may own the pause instead. An edit to a Life OS draft always requires another visible review.

```mermaid
flowchart TD
    U[Chat, voice or form] --> R{Request type}
    R -->|Natural language| L[LangChain structured edit]
    R -->|Manual fields| V[Shared validation]
    L --> V
    V --> P[Versioned JARVIS proposal]
    P --> G[LangGraph review interrupt]
    G -->|Edit| V
    G -->|Approve current version| D[Existing decision service]
    D --> X[Execute once and read back]
    R -->|Research| A[LangChain research agent]
    A --> B{Browser capability}
    B -->|Public read| O[Obscura trial]
    B -->|Full browser| C[Chromium]
    B -->|Signed-in session| H[Personal Chrome handoff]
```

The diagram shows the user journey. Edits update the proposal while the workflow remains paused. They never start a second graph. The decision service validates and records the decision before a durable resume event continues the graph.

### F01 / Dependencies and compatibility

At [b19f0f8](https://github.com/divyesh350/PortFolio/tree/b19f0f87f9262adc33ac523ccdd8aef21e712d27), backend/pyproject.toml declares langgraph>=1.2.0. backend/uv.lock resolves langgraph 1.2.25, langchain-core 1.9.2 and langgraph-checkpoint 4.3.2. The full langchain distribution and langgraph-checkpoint-postgres were absent from the inspected lock. No direct LangGraph imports were found in the inspected orchestrator or model router. Verify runtime installation and other wrappers before migration.

- Use uv in backend to add langchain, langgraph-checkpoint-postgres and the first compatible provider integration as direct dependencies. Resolve against the existing Python version and lock. Run uv lock --check, a frozen build and import smoke tests in both API and worker images. Avoid unrelated upgrades.
- Inventory package.json, pnpm lock and UI primitives before adding frontend dependencies. Reuse existing date picker, dialog, combobox and form packages when they satisfy the controls. Keep provider keys server-side. The TypeScript client does not need another AI framework.
- Test the actual configured Gemini, Groq, NVIDIA, OpenRouter and Mistral routes for streaming, tool calls and schema support before enabling them individually. Do not assume all OpenAI-compatible endpoints support the same options. Use official integrations where compatible. Retain a thin HTTP adapter only for a proven gap. Keep paid fallback disabled under free-only policy. Disable external tracing of private data by default.

### F02 / Replace the custom language loop

Start with A06. Natural-language edits go through LangChain structured output, without a regex gate that can swallow part of a sentence. Explicit buttons, exact monetary arithmetic, unambiguous menu selections and session planning constraints remain deterministic. One user edit is a schema-validated patch. A general-purpose agent is unnecessary for a single transformation.

```python
# Illustrative task-only contract. The selected model is a LangChain chat model.
from typing import Literal
from pydantic import BaseModel, ConfigDict, Field

class TaskEdit(BaseModel):
    model_config = ConfigDict(extra="forbid")
    priority: Literal["low", "medium", "high"] | None = None
    due_expression: str | None = None
    description: str | None = None
    generate_description: bool = False
    unresolved: list[str] = Field(default_factory=list)

async def interpret(model, instruction: str) -> TaskEdit:
    typed = model.with_structured_output(TaskEdit)
    return await typed.ainvoke([
        ("system", "Extract all requested edits. List unclear parts. Never approve."),
        ("human", instruction),
    ])
```

Production schemas come from the field registry. In this example null means unspecified. Clearing requires a separate explicit list. Reject simultaneous literal and generated text for the same field. Resolve the date on the server. If the model ignores a clause, fails validation or times out, show the partial interpretation for clarification and keep the draft unchanged. Do not save partial fields or retry a write with another model.

Migrate tool definitions to typed LangChain tools backed by existing services. Inject authenticated context at invocation. Model-visible arguments cannot set tenant, owner, permissions, proposal hash or decision. Keep the existing tools callable during comparison, with only one path permitted to write. Replace the template in both suggestion entry points with one service.

### F03 / Durable approvals and background agents

1. Compile a single graph per workflow version in application lifespan. Use AsyncPostgresSaver with a managed pool. Run its setup through an explicit deployment migration with staging backup and restore validation. Keep the saver pool available for the entire graph lifetime.
2. Give each run a server-issued opaque thread ID mapped to tenant, owner, session, proposal and workflow version. Never accept an arbitrary client thread ID. Store references, revision and progress only. Keep private bodies and files in their existing stores.
3. Separate draft creation, review interruption, execution and verification into nodes. Before interrupt, perform only repeat-safe reads. Persist draft edits through PATCH while paused. On final decision lock and validate the latest visible binding, record a durable decision event and resume the same thread with the decision ID. A stale event cannot execute a later revision.
4. Resume only through a trusted worker. The execution node loads the authorized decision, checks for an existing operation receipt, rechecks target version and applies once. If the existing decision service already executes the action, resume into verification only. Never call both. Rejection, expiry and cancellation terminate the paused workflow. Handle duplicate delivery and crash after commit.
5. First ship task creation. Then extend via the shared field adapters to all 12 entities. Later migrate the read-only swarm to LangGraph fan-out and join only after parity tests for dependencies, cancellation, concurrency and synthesis. Keep ARQ as the queue. Keep Chat interactive while research runs.
6. Respect the existing 1 GiB database limit. Measure average bytes per checkpoint, writes per run and projected daily growth. Propose warning at 75% and stop optional new graph runs at 85% pending owner review. Prune only eligible completed threads through supported APIs. Never discard pending approvals to free space. Restore-test the graph and proposal tables together.

**Recovery test** — Restart the worker while paused, edit in another tab, reject the old revision, approve the current one, then restart immediately after the database commit. Require exactly one task and one verified receipt. Test a cancelled run, inaccessible thread, missing checkpoint and failed enqueue. Recover from authoritative records without re-executing a completed operation.

### F04 / Obscura browser provider trial

[Obscura](https://github.com/h4ckf0r0day/obscura) documents Playwright-compatible CDP, screenshots, PDF and activity-driven screencasting. Compatibility with JARVIS is an experiment. Do not promise lower RAM, successful Google authentication, audio, video or Chromium-level rendering. No Python-to-Rust rewrite is involved.

| Workload                                                  | Preferred route                                                                             | What happens on failure                                                 |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Permitted public research, extraction, screenshots or PDF | Existing provider until Obscura passes the benchmark, then eligible for automatic selection | At most one safe read retry in Chromium, with reason shown              |
| Complex interactions, WebGL, media or live audio          | Existing full browser capability                                                            | Show unsupported capability if unavailable                              |
| User-selected signed-in site                              | Personal Chrome on the paired MacBook                                                       | Pause for the owner if offline or verification is required              |
| Gmail and Calendar                                        | Existing official API integrations                                                          | Show reconnect or permission request                                    |
| External submission or ambiguous result                   | Keep the reviewed destination and current session                                           | Reconcile the result before another attempt. Never replay automatically |

**Implementation** — Extend backend/app/browser/providers.py through list_browser_provider_options, _resolve_remote_cdp_endpoint and execute_browser_session. Extract shared Playwright connection, screencast acknowledgements, stop and cleanup used by compatible engines. Preserve local_runner.py for Chromium-specific launch and media. Use CDP for live frames. Use a single browser abstraction for each run. Do not introduce a separate MCP executor for the same page.

**Isolation** — Pin a tested release and image digest. Run an optional private Compose profile with CPU, RAM, session and timeout limits. Default off. Only the worker reaches the CDP endpoint. No public port, production secrets, shared profile, cookie transfer or unrestricted host access. Restrict navigation and redirects to authorized destinations. Deny local metadata and private network targets. Respect site verification and access restrictions.

**Benchmark** — Compare identical owned fixtures for static content, JavaScript updates, scrolling, form input without submission, screenshots and PDFs. Run at least ten cold and ten warm runs per fixture per provider on the same host. Record success, extraction correctness, first frame, p50/p95 latency, peak RSS, CPU time, disconnect recovery and leaked sessions. Confirm live frames update on page changes and report frame loss separately from idle periods. Include a low-memory run with the web and API services active.

**Proposed promotion gate** — Every required correctness and isolation fixture passes. No leaked sessions. For eligible reads, require at least 20% lower median peak RSS or 20% faster p95 latency with at most 10% regression on the other metric. Publish raw samples and counts. If inconclusive, keep manual experimental selection only. Toggle off without affecting current Chromium sessions.

## 01B / Refactor and performance plan

Observed physical line counts at the pinned commit guide investigation. Do not use a line quota to fragment cohesive code. Suggested folders are relative to the existing source area. Reuse current equivalents where present.

| Existing file                                     | Lines | Extraction boundary and regression protection                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------- | ----: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| backend/app/services/orchestrator.py              | 4,339 | Keep the public facade. Move _dispatch_tool_call and batch handling behind tools/registry and tools/execution. Put run_neural_turn flow in workflows/turn. Move execute_skill_run and run_schedule_window to skill and schedule services. Move decide_proposal_with_side_effect to approvals/decision. Preserve SSE event order, cancellation and approval receipts |
| backend/app/services/life_os_crud.py              | 1,778 | Split snapshot reads, scoped target resolution, impact and command execution. Group adapters into planning, habits, finance and schedules. Keep one policy and proposal writer. Test all 12 create/update/delete paths                                                                                                                                              |
| backend/app/services/llm_router.py                | 1,353 | Keep call_llm compatibility. Separate selection policy, provider adapters, usage metrics and model capabilities. Delegate standard calls to LangChain. Preserve cooldown and token budgets                                                                                                                                                                          |
| backend/app/browser/local_runner.py               | 1,181 | Separate Chromium launch, session lifecycle, shared CDP capture and media. Ensure finally cleanup on disconnect                                                                                                                                                                                                                                                     |
| src/hooks/use-jarvis-voice.ts                     | 1,900 | Keep hook API. Separate microphone capture, playback, barge-in, WebSocket transport and turn state. One owner cleans up audio tracks, timers and listeners                                                                                                                                                                                                          |
| src/components/jarvis/chat/use-chat-workspace.tsx | 1,088 | Separate session queries, message streaming, facts, background runs and draft focus. Test session switch mid-stream and hard refresh                                                                                                                                                                                                                                |

**Approval editor split** — Retain ApprovalEditor as composition. Extract useDraftSync for acknowledged state and retries, useApprovalDecision for decision submission, FieldRenderer for typed controls, DraftDiff for changes, ConflictDialog for resolution and ApprovalReceipt for navigation. Share the components across Chat, Inbox and Today. Destination previews are read-only projections. Never copy a live mutating form verbatim.

**DRY enforcement**

- Generate shared TypeScript API contracts from the server schema or OpenAPI using existing tooling where possible. Keep approval_fields.py authoritative for supported fields and defaults. Generate a parity fixture for all 12 entities. Keep money validation and ownership enforcement server-side.
- One suggestion service for voice, chat and Generate. One decision path for single and batch approvals. One normalization path per domain. One scoped query-key factory and invalidation policy. Keep state out of module globals.
- Use import boundaries and contract tests. Keep framework imports in adapters and workflows. Domain validation must run without an LLM or graph. Avoid a generic utilities directory that mixes business domains. Retain old imports through thin wrappers only while callers migrate. Remove obsolete implementations after parity is demonstrated.
- In CI flag newly enlarged modules and identical business rules for review. Require a named responsibility and regression tests for each extraction. Avoid moving files and changing behavior in the same PR.

**Measure first** — Capture p50/p95 time to first token, edit acknowledgement latency, approval-to-receipt time, SQL calls per turn, model calls per turn, token use, queue wait, worker memory, route bundle size and editor rerenders. Compare with the same fixtures and provider conditions. Profile before adding caches. Invalidate only affected records after verified saves. Lazy-load heavy panels and canvas modules. Disconnect subscriptions on unmount. Never cache private data across users. CI should report proposed regressions above 10% for review. No improvement claim without before/after data.

## 02 / What the owner should experience

**Owner** — Create a task named Jarvis Test.

**JARVIS** — “Here’s a draft in Plan → Tasks. Nothing has been created yet.”

| Task preview   | Revision 1         | After one spoken edit                                                            | Control                 |
| -------------- | ------------------ | -------------------------------------------------------------------------------- | ----------------------- |
| Title          | Jarvis Test        | Jarvis Test                                                                      | Text                    |
| Description    | Empty              | Test task creation in JARVIS and check that the saved details match the preview. | Generate, edit, compare |
| Priority       | Medium · default   | High · owner                                                                     | Selector                |
| Due            | No due date        | Sun 27 Dec 2026, 6 PM IST                                                        | Calendar and time       |
| Status / tag   | Pending / Personal | Unchanged                                                                        | Menus                   |
| Project / goal | Unassigned         | Unchanged                                                                        | Search by name          |
| Estimate       | Empty              | Unchanged                                                                        | Hours and minutes       |

**Spoken edit** — “Add a description, make it high priority and set tomorrow at 6 PM.” Example assumes 26 December in Asia/Kolkata. Show all three changes together in revision 2. A generated description is a suggestion, never a claim that testing already happened.

**Manual edit** — Pick 28 December and 30 minutes. Say “shorten the description”. Keep the chosen date and estimate. Undo restores only the description. The review card remains in the same thread and retains its ID.

**Final review** — Include the real task row with inert controls, a full editable form, changed-field count and destination. Footer shows Discard, Undo and Approve & create task. Approval uses an explicit accessible action. “Looks good” brings that action into focus. On success show a verified receipt with Open task pointing to the saved ID. If the task was created but a refresh failed, offer Retry refresh without another write.

```mermaid
flowchart TD
    A[Select draft in this conversation] --> B[Manual, chat or voice edit]
    B --> C{All instructions understood?}
    C -->|No| D[Show interpreted fields and clarify]
    D --> B
    C -->|Yes| E[Save and render canonical revision]
    E --> F{Owner approves visible revision?}
    F -->|Edit| B
    F -->|Discard| G[Close without business writes]
    F -->|Approve| H{Revision and target still match?}
    H -->|No| I[Compare and resolve changes]
    I --> E
    H -->|Yes| J[Execute once and verify by ID]
```

## 03 / Comparison with nine open-source projects

These are specific patterns documented by the linked projects, reviewed on 26 December. The JARVIS applications are design proposals. No competitor was benchmarked or installed. The links identify the exact repositories where similarly named projects exist. Verify licenses and pin revisions before reusing any code.

| Reference and evidence                                                                                                                                           | Relevant difference in JARVIS                                                          | Decision and proof                                                                                                                        |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| [LangChain / LangGraph human review](https://docs.langchain.com/oss/python/langchain/human-in-the-loop) persists paused work and supports editing tool arguments | JARVIS has saved proposals, but editing and final approval can overlap                 | Keep the paused action intact through retries. Require a fresh review after edits. A01, A02                                               |
| [OpenClaw](https://docs.openclaw.ai/cli/node) ties approval to the command being reviewed                                                                        | Our API accepts revision bindings, but the editor can submit the previous binding      | Bind exact target, effects and revision across all clients. Do not import shell permissions. A01, A04                                     |
| [OwnPilot](https://github.com/ownpilot/OwnPilot) documents per-tool policies and skill permission review                                                         | A generic editor does not tell the owner what external effect a field can trigger      | Show effect labels and enforce permission checks at execution. No automatic financial approval. A10                                       |
| [Hermes Agent](https://github.com/NousResearch/hermes-agent) documents session search and evolving skills                                                        | JARVIS suggestion paths currently reuse fixed wording                                  | Retrieve only selected, authorized context. Learn style preferences only after explicit opt-in. Never infer approval from repetition. A06 |
| [PersonalJarvis](https://github.com/tbckdev/PersonalJarvis) documents parallel agent workspaces and visible activity                                             | The active draft lookup chooses the latest row even when several are open              | Add visible draft focus and an explicit target picker. A05                                                                                |
| [Jarvis-Live](https://github.com/samukbg/Jarvis-Live) describes interruptible voice and visual responses                                                         | A transcript alone gives insufficient confirmation of edited fields                    | Stop speech on interruption, highlight changed fields and suppress obsolete voice results. A07                                            |
| [OpenJarvis](https://github.com/open-jarvis/OpenJarvis/blob/main/docs/user-guide/evaluations.md) documents model and tool-use evaluation                         | Source-string tests do not measure whether a requested edit reached the correct record | Replay the same labeled turns through deterministic and model routes. Measure exact field match, latency and cost. A06, A09               |
| [Browser Use](https://github.com/browser-use/browser-use) documents human review for sensitive actions and restricted tools                                      | A browser submission has different effects from saving a local draft                   | Require a destination-specific final review and block changed targets. A10                                                                |
| [ChromeClaw](https://github.com/algopian/chromeclaw/blob/main/docs/terms-and-privacy.md) describes a browser-side panel and client-side architecture             | Desktop context may be sensitive when editing an application                           | Show selected tab and shared fields. Keep session credentials local. A10                                                                  |

**Best fit** — LangGraph is the strongest interaction reference for editable pauses. OpenClaw informs the execution check. Hermes informs optional contextual assistance. The owner should never need to understand those systems to edit a task.

## 04 / Engineering backlog with source anchors

Paths below refer to the pinned commit. Code samples describe proposed contracts. They are not applied patches.

### A01 · P0 · Prevent approval of an unsaved edit

[Editor lines 118–190](https://github.com/divyesh350/PortFolio/blob/b19f0f87f9262adc33ac523ccdd8aef21e712d27/src/components/jarvis/approvals/approval-editor.tsx#L118-L190) and [approval callback](https://github.com/divyesh350/PortFolio/blob/b19f0f87f9262adc33ac523ccdd8aef21e712d27/src/components/jarvis/approvals/approval-editor.tsx#L390-L414) clear pending changes before success and call decide after flush resolves. The closure still reads the earlier detail. A stale binding can be rejected. A failed save can leave the earlier revision eligible for approval.

- Keep separate last acknowledged state, local edits and in-flight patch per draft. Serialize saves. Debounce for 400 ms, flush on blur or switch and preserve edits typed during a request.
- Disable Approve immediately when dirty, saving, generating, invalid, stale, disconnected, expired or awaiting reconciliation. Apply the same check to keyboard activation. After saving, render server-normalized values and wait for explicit approval. Never queue a click for automatic execution later.
- Derive receipt state from the verified operation, not merely an HTTP 200 or an execution ID. Prevent repeated clicks with a synchronous in-flight guard.

```typescript
// Proposed guard. Read one consistent snapshot from the editor store.
async function approveVisible(id: string) {
  const s = editor.snapshot(id);
  if (s.phase !== "clean" || !s.online || !s.canApprove) return;
  if (s.renderedRevision !== s.ack.revision || s.hasLocalEdits) return;
  if (!editor.tryBeginDecision(id, s.ack.revision)) return;
  await decisions.submitOrReconcile({
    proposalId: id,
    revision: s.ack.revision,
    payloadHash: s.ack.payloadHash,
    idempotencyKey: s.decisionKey,
  });
}
```

**Test** — Type a new amount and immediately press Approve before debounce. Delay PATCH, return 422, then retry successfully. Assert zero decision requests until the owner reviews the acknowledged amount and approves. Repeat with slow blur, double click and a lost response.

### A02 · P0 · Protect edits during conflicts and disconnects

In [approval_drafts.py](https://github.com/divyesh350/PortFolio/blob/b19f0f87f9262adc33ac523ccdd8aef21e712d27/backend/app/services/approval_drafts.py#L256-L335), the last edit ID is checked before base revision. The UI constructs IDs from revision and a component-local counter. Two newly opened tabs can generate the same ID. Replace counters with a random UUID per logical edit. Reuse only for identical retries. Bind deduplication to owner, proposal, edit ID and immutable request fingerprint. Different bodies under one ID return 409.

- Use an atomic version predicate or transaction row lock for PATCH and decisions. A Python comparison alone cannot assure two simultaneous writers see distinct revisions. Validate against real PostgreSQL.
- Keep failed patches in memory. On reconnect fetch current state, compare base, local and remote values, and offer Review changes and Retry. Keep both values on conflict. No silent reload over local text. Warn before leaving with unsaved edits. Clear private data on account switch.
- Test two tabs writing different titles at revision 1, a duplicated request, a delayed response arriving after a newer edit and a reconnect after commit. Expected result is one winning revision and explicit resolution of the other.

### A03 · P0 · Correct undo and stale suggestions

[Editor lines 191–224](https://github.com/divyesh350/PortFolio/blob/b19f0f87f9262adc33ac523ccdd8aef21e712d27/src/components/jarvis/approvals/approval-editor.tsx#L191-L224) apply the suggested text directly and resend old values for undo. A previous snapshot can omit a newly added field.

Undo must compute a reverse change over the union of keys, including explicit clears. Preserve the difference between absent, null, false and zero. Resolve default fields through server normalization. Undo increases revision and invalidates prior approval. Suggestions carry base revision and a client edit sequence. Ignore stale responses, even before a competing manual edit is saved. Offer Compare and Replace for owner-written text. Test a newly added due date, manual description during generation, cleared notes and an undo after refresh.

### A04 · P0 · Verify individual and batch effects

Review [proposals.py](https://github.com/divyesh350/PortFolio/blob/b19f0f87f9262adc33ac523ccdd8aef21e712d27/backend/app/api/jarvis_routes/proposals.py#L176-L282). The batch route prechecks items and calls the decision handler in a loop. This alone does not establish transaction atomicity. Inspect all commits and side effects downstream before claiming a defect or rewriting it.

Require revision, payload hash and idempotency key for each approved item. Recheck scope, status, expiry, target snapshot and applicable permissions under the write lock. Lock local batch targets in stable order. Inject failure on item two and assert zero local business writes for the entire selected batch. External operations use durable per-item receipts with explicit partial outcomes. A timeout means outcome unknown until reconciliation. Never retry a successful item. A stale email, changed calendar attendee or modified category limit needs fresh review.

### A05 · P1 · Route edits to the intended draft

[approval_conversation.py](https://github.com/divyesh350/PortFolio/blob/b19f0f87f9262adc33ac523ccdd8aef21e712d27/backend/app/services/approval_conversation.py#L32-L136) orders by recent updates and returns the first row. Retain scope and session filtering. Exclude expired drafts. Resolve an explicit card or title first, then a visible focus, then a unique eligible draft. Interpret “first” using the displayed list order at the time of the turn. If unclear, show selectable titles and destinations. No changes before resolution. A new request must not mutate an unrelated draft.

Test with Jarvis Test and Update Resume open. “Make the first one high priority” changes only Jarvis Test when the display order is clear. “Move it to Friday” with no focus and two candidates asks which one.

### A06 · P1 · Understand complete requests and generate useful content

Reuse the existing llm_router.py. Use LangChain structured interpretation over the entire natural-language request, with deterministic handling for explicit UI operations and validation. Keep field extraction separate from permission and approval. Validate each proposed field against approval_fields.py. A valid subset alone is insufficient. If a clause remains unresolved, show the interpretation and ask one question before committing the compound edit.

| Actual parser probe on pinned source                               | Observed               | Required                                                |
| ------------------------------------------------------------------ | ---------------------- | ------------------------------------------------------- |
| Add a description too.                                             | Recognized instruction | Contextual text                                         |
| Add description also                                               | No match               | Same intent as above                                    |
| Add a description, make it high priority and set tomorrow at 6 PM. | Only priority          | Description, priority and due date in a single revision |
| Make this high priority and due tomorrow at 6 PM.                  | Both fields recognized | Retain as control case                                  |

The current conversation handler and grounded_suggestion use a fixed sentence. Replace both with one suggestion service. Use the title, destination, user instructions, selected project and only relevant permitted context. Generate appropriate fields such as project summary or reminder message. Preserve literal text exactly when requested. Never infer financial values, recipients or credentials. If providers fail, keep manual editing available and label any template as a template.

```json
{
  "intent": "edit_current_draft",
  "set": { "priority": "high" },
  "resolveTime": { "field": "dueDate", "expression": "tomorrow at 6 PM" },
  "generate": ["description"],
  "clear": [],
  "unresolved": []
}
```

Server resolves dates once using the request time and profile timezone. The model cannot supply scope, target authority or approval. Log field names and latency only. Benchmark at least 60 labeled commands spanning English, Hinglish and Gujarati, with compound edits, negation, ambiguity and financial planning. Report exact field-set match, wrong-target rate and omitted clauses by language. Require every critical fixture to pass and zero unauthorized writes before rollout.

### A07 · P1 · Destination-aware controls and voice

The [editor renderer](https://github.com/divyesh350/PortFolio/blob/b19f0f87f9262adc33ac523ccdd8aef21e712d27/src/components/jarvis/approvals/approval-editor.tsx#L286-L324) supports textarea, enum, checkbox and generic inputs. Build a typed renderer registry driven by the server metadata. Use calendar/time, duration, scoped relationship search, rupee, recurrence and weekday controls. Hide IDs behind accessible labels. Unknown fields remain read-only until mapped. Never call a live mutation hook from a preview.

Voice uses the same reducer and validation. Show a partial transcript without applying it. On interruption stop playback and invalidate incomplete generations. Only final transcripts can propose edits. Ask about ambiguous numbers or dates. Test a real microphone or recorded audio in staging plus manual correction. Text-only coverage does not pass voice acceptance.

### A08 · P0 · Preserve the financial fixes

Retain finance_amounts.py and finance_planning.py. Test the entire chat session across refresh and provider failover. Distinguish planned limits, actual ledger and commitments. Verify no incidental writes in the database. Never remove an existing small amount based on value alone. The incident replay and amount contract follow in §06.

### A09 · P1 · Verify saved records in the destination

Replace the generic /life-os destination with a route or query state resolving the correct tab and saved ID. Verify by reading back the authorized record. For removal open filtered history or a receipt. Refresh counts and summaries. Compare normalized saved fields with the exact approved preview. If different show “Saved with differences” and a field diff, never a second write. Repeat from Chat, Inbox and Today after a hard refresh.

### A10 · P2 · External review

Render effect badges such as Local only, Sends email, Invites attendees or Submits application. Revalidate the destination at execution. Show only permitted browser data from the selected tab. A revoked device, unavailable tab or changed form blocks execution. Keep credentials local. A changed email recipient requires a fresh preview. Never delegate authority to imported content or tools.

For updates, reverting all edits disables approval and shows “No changes”. For deletion, the record itself is read-only. Allow editing the reason, changing the target through a fresh lookup, or switching to archive where supported. Changing targets invalidates the previous review. Block destructive action when dependency impact is unknown. Never substitute deletion for archive or void.

**Conversation rules**

- Bind replies to the active draft in the signed-in account and chat session. A focused card has a visible “Editing Jarvis Test” indicator and Exit edit mode. Multiple plausible drafts require a choice by title. A new request creates a separate draft. Switching topics preserves drafts.
- “Add a description” generates grounded wording. “Set description to …” copies the supplied wording. Regenerate shows an alternative beside manually written text. Replace it only on explicit instruction. No invented prices, people, deadlines, account IDs, completion states or recurring obligations.
- “Choose a priority” may suggest a priority and show a short rationale. “Set high” applies it directly to the preview. “Choose a date” may suggest a clearly labeled date. If a calendar read fails, disclose that availability is unknown. Never invent a free slot.
- Voice displays a transcript and highlights the edited fields. Low-confidence speech involving money, dates, recipients or destructive operations requires clarification. Stop speaking immediately on interruption. Editing by voice never approves. In this release final approval uses an explicit button or accessible keyboard equivalent. “Looks good” focuses that button.
- Handle relative dates in the account timezone. Ask for clarification on ambiguous numeric dates, missing AM/PM where material, invalid local time or ambiguous target. Retain date-only semantics where supported. If the destination requires a time, show and confirm the choice.
- Old chat cards point to the latest revision and cannot submit obsolete data. Inbox, Chat and Today open the same editor by proposal ID. Reopening after refresh restores the server draft, including generated values and validation issues.

## 05 / Field and destination specification

All 12 entities below come from the current Life OS CRUD registry. Fields describe the required product contract. Model availability alone does not prove that the executor can save each field. Implement missing mappings and read-back tests before enabling a control. Use actual enum values and labels from the destination. Keep internal IDs, ownership, sync tokens and audit timestamps out of editable inputs.

| Entity → destination               | Preview and editable fields                                                                                                                             | Validation and special behavior                                                                                                                                                                             |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| task → Tasks                       | Title, description, status, priority, project tag, linked project, goal, due date/time, estimate. Advanced start, recurrence, subtasks and dependencies | Title required, maximum 200 characters. Positive whole-minute estimate. Check start against due time. Prevent cycles. Treat linked child changes as separate reviewed operations. Show external sync state. |
| subtask → Parent task              | Parent, title, completed, order                                                                                                                         | Require an accessible parent. Show parent progress before and after. Resolve name collisions. A move must show both parents.                                                                                |
| project → Projects                 | Title, summary, status, priority, target date, area, goal, linked Obsidian note                                                                         | Generate a summary on request. Show related task count and what happens to links on removal. A note link never implicitly creates a note.                                                                   |
| area → Areas                       | Name, description, icon, color token, order, archived status, derived slug                                                                              | Show sample area tile. Check slug collisions and linked projects, goals and habits. Distinguish archive from permanent deletion.                                                                            |
| goal → Goals                       | Title, kind, type, unit, current, target, horizon, target date, note, status, area, parent goal                                                         | Show projected progress. Keep zero valid for current. Avoid division by zero. Prevent parent cycles. Never turn a monetary goal into an expense.                                                            |
| habit → Habits                     | Name, description, cadence, days, weekly target, area, goal, active, order                                                                              | Show weekly strip and next occurrence. Validate schedule combinations. Pausing preserves history. Show impact of rename on logs.                                                                            |
| habit_log → Habit history          | Habit, local date, completed, notes                                                                                                                     | Show existing state and proposed state. One log per habit and local day. Repeating a completion must not toggle it off. Show streak effect only when calculated.                                            |
| finance_entry → Ledger             | Income or expense, rupee amount, category, description, effective date, void reason when applicable                                                     | Show actual net change. Date fully visible. Delete means Void entry with a reason and retained history. An unpaid estimate stays out of the ledger.                                                         |
| finance_budget → Monthly budgets   | Category, monthly limit, active state                                                                                                                   | Show old and new limits, actual category spend and remaining allowance when available. Existing category means explicit update review. Never silently overwrite or reactivate.                              |
| recurring_commitment → Commitments | Title, category, amount, day of month, note, active state                                                                                               | Show next occurrence and monthly obligation. Explain short-month handling before approval. No automatic transaction.                                                                                        |
| reminder → Reminders               | Title, message, due time, recurrence, related task or habit, category, paused, completed, rationale                                                     | Show next delivery with timezone and configured channels. Reschedule once. Cancel future delivery on removal. Do not send a test alert during preview.                                                      |
| schedule → Schedules               | Name, kind, weekdays, start, end, enabled, paused, voice briefing, rationale, skill, effort                                                             | Show next three runs and effects. Validate overlaps, overnight windows and skill permissions. Editing never starts a run.                                                                                   |

**Other surfaces** — Notifications support review of existing read/dismiss actions where enabled. They are outside the 12-entity CRUD registry. Use the same editor shell for Calendar events, Gmail drafts, Sheets changes, Obsidian notes, skills and career applications when these actions are supported. Respect each service’s own policy and permissions.

| Adapter  | Review before action                                                                                                                            |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Calendar | Title, start/end, timezone, description, location, attendees, recurrence scope, conflicts and invitations                                       |
| Gmail    | To/Cc/Bcc, subject, editable body, thread, attachment names and sizes. Generate text without inventing recipients. Separate Save draft and Send |
| Sheets   | File, sheet, range, before/after cells, formulas and overwrite count. Recheck range before writing                                              |
| Obsidian | Vault path, rendered note and text diff. Resolve collisions before overwriting                                                                  |
| Skills   | Instructions, inputs, allowed tools, cadence, permissions and version. Saving and running are separate                                          |
| Career   | Employer, role, candidate profile version, resume and answers. Keep assist-only job discovery and separate any permitted submission approval    |

## 06 / Finance correction and planning

**Observed incident** — The owner requested planning without ledger entries, replied “1” to a list, and later saw General ₹0.01 with zero entries. The first screenshot does not establish which operation created that budget. Preserve existing data. Inspect the scoped proposal, approval receipt and originating turn before attributing the incident or offering correction.

**Required behavior for the exact conversation**

1. “Help me plan my monthly budget without creating any ledger transactions yet.” Open a planning worksheet. Pin “Planning only · No ledger transactions” across follow-ups, refreshes, summaries and model changes.
2. After a numbered list, “1” selects the first question or triggers “Do you mean monthly income? What is your take-home amount?” It never sets a financial amount or approves anything.
3. “Take-home ₹23,300, rent ₹8,000, food ₹4,000.” Show ₹12,000 allocated and ₹11,300 unallocated. Mark income as expected and both costs as planned. Income, expense and net in the actual ledger stay unchanged. Values here are test data.
4. “Save these budgets.” Show two category cards totaling ₹12,000. Saving the two limits creates zero entries and zero commitments. The income assumption remains visible in the plan. If Food already exists, show its prior limit and require review of the update.
5. “I paid the rent, log ₹8,000 today.” Open a separate expense preview. Check for a possible duplicate. After explicit approval record one payment and refresh actual spending. Never convert the entire plan to transactions.

**Money contract**

- Accept one amount representation at a time. Use exact decimal conversion at input and positive integer paise internally. Reject missing, zero, negative, boolean, non-finite, fractional-paisa, conflicting-unit and out-of-range amounts. Validate grouping and currency before stripping localized separators. Never silently round or substitute a minimum. An explicitly intended ₹0.01 is different from missing input.
- Empty amount is valid in an incomplete draft only. Zero is valid for a calculated balance. A partial update without an amount preserves the old amount. Clearing a required amount blocks approval. Deactivation uses a status flag.
- Apply validation to proposal creation, edits, recovered tool output, direct API writes, batch execution and final executor. For legacy pending payloads with inconsistent units, require review. Keep legacy rupee and paise columns consistent on a committed transaction.
- Separate Transactions, Monthly budgets, Commitments and Planning in Finance. Use counts for each. Replace a misleading global Finance (0) with Finance or a labeled transaction count. Show a source error as unavailable. Refresh summaries and affected lists after success.

## 07 / UX and accessibility

Desktop shows the destination-style preview inline and opens a wider editor beside chat for long forms. Mobile uses a full-height sheet with a sticky action bar, visible close control and scrollable fields above the keyboard. Closing minimizes the draft. Discard explicitly rejects it. Keep the existing monochrome JARVIS styling, fonts and Neural Core. Never use a JSON blob as the user preview.

Show editable defaults, generated text, changed fields and invalid fields with labels independent of color. Group secondary controls under “More details” with a count of hidden changes. All changes must be visible in the final review. Support keyboard navigation, focus restoration, screen reader announcements, reduced motion and 44px touch targets. Enter in a text field must not approve. Connection loss preserves unsent edits in memory and offers Retry. Do not silently discard unsaved edits when leaving.

## 08 / Contracts and compatibility

### Server contract

Extend JarvisProposal and the current decision service. Reuse existing version, receipt and locking facilities where compatible. New routes below are proposals under /api/jarvis. Resolve authenticated tenant and owner before every lookup, including related objects.

| Method and path              | Contract                                                                                                                                                    |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET /proposals/{id}          | Return scoped revision, immutable original snapshot, effective values, changed fields, source labels, impact, expiry, errors and server-computed canApprove |
| PATCH /proposals/{id}        | Accept baseRevision, editId, set and clear. Reject unknown fields. Return canonical revision with diff. Autosave never calls domain CRUD                    |
| POST /proposals/{id}/suggest | Accept baseRevision, requested fields and instruction. Return validated suggestions only. Apply through the same PATCH path                                 |
| POST /proposals/{id}/decide  | Retain approve/reject. Require revision, server-issued payload binding and idempotency key for approval. Reject stale clients with refresh instructions     |
| POST /proposals/batch-decide | Bind each selected item to its reviewed revision. Preflight all items. Return per-item outcomes and links                                                   |

Example edit after the owner dictates a due date and selects priority manually. The timestamp is the UTC equivalent of 6 PM IST on 27 December.

```json
{
  "baseRevision": 2,
  "editId": "edit-003",
  "set": { "priority": "high", "dueDate": "2026-12-27T12:30:00Z" },
  "clear": []
}
```

**State and concurrency**

- Maintain one scoped draft ID per logical change. Draft content may persist in proposal storage. No business record, schedule, notification or external write exists until approval. Incomplete drafts cannot appear as actionable pending approvals. Keep the current 24-hour approval expiry unless policy explicitly sets a different value. An expired draft can be copied into a fresh review after revalidation.
- Use server-owned field definitions for labels, types, editable flags, allowed choices, required fields, defaults, clear behavior, validation and serialization. Share normalization between preview and execution. Never let the model supply arbitrary UI code, owner IDs, operation keys or approval state.
- For updates merge edits into the original authorized snapshot. Omitted means unchanged. Clear is explicit, allowed only for nullable fields and disjoint from set. Refresh related labels using authorized IDs. Mark each field as owner, generated, default or existing.
- Save manual changes after a short debounce and on blur. Flush pending edits before sending voice or chat instructions. Use compare-and-swap on revision. Ignore obsolete generation responses. On conflict show Your edit and Current draft, preserve both and let the owner resolve. Undo creates a new revision. A stale approval stays invalid even after undo.
- In the approval transaction lock the proposal, validate ownership, status, expiry, revision, canonical action and target version. Recheck constraints and permissions. Reject a changed target with a new comparison. Persist the operation and receipt together for local writes. Use a durable outbox for external effects and reconcile unknown outcomes before retrying.
- Bind the reviewed action to entity, operation, scope, target, revision, effective fields and downstream effects. Regenerate the existing payload hash and operation binding through the central service. Retire old approval links and queued decisions. Direct, batch, conversational and alternative client paths must enforce the same checks.
- Same-database batches default to all-or-nothing for the selected set. If external effects prevent atomicity, disclose partial completion before approval and permit retry only for uncompleted items. Cancelled, rejected or expired proposals cannot execute. Once execution starts, show its actual state.
- Return 404 for inaccessible targets, 409 for revision or source conflict, 410 for expiry and 422 for field errors. Show actionable inline messages. If saving succeeds but refresh fails, show “Saved · Unable to refresh” with a retry-read action. Never resubmit a successful write.

### Data, privacy and compatibility

Use additive migrations only where the schema lacks required fields. Keep Prisma, SQLAlchemy and Alembic aligned. Store bounded revision history, source version, chat binding and field origins within the existing account boundaries. Restrict access to draft history like the destination record. Keep raw finance data, voice transcripts and generated descriptions out of analytics. Clear client caches on sign-out and account switch. Apply existing retention and deletion policies. Do not store drafts as confirmed personal facts or training examples.

Roll out server support before enabling new editors. Old pending proposals must be normalized and reviewed again if incomplete or ambiguous. During rollback, leave money validation and stale-approval checks enabled. If a client cannot display a safe review, disable execution for that action and offer a compatible review link.

## 09 / Acceptance tests and delivery

| ID  | Scenario                                                                                           | Required evidence                                                                                                                        |
| --- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| T01 | Create Jarvis Test, generate description, change priority by voice and date by hand                | One draft ID, zero tasks before approval, one matching row after reload                                                                  |
| T02 | Clear description and due date, retain estimate, then undo                                         | Explicit clears and restoration survive round trip                                                                                       |
| T03 | Edit task while generation runs in another tab                                                     | Late response cannot overwrite manual text. Old approve returns conflict                                                                 |
| T04 | Ask to delete a project with linked tasks                                                          | Show exact impact. Cancel leaves every row unchanged                                                                                     |
| T05 | Replay the screenshot conversation including “1”                                                   | No money proposal from the number, no budget, entry or commitment                                                                        |
| T06 | Submit missing, negative, boolean, conflicting or fractional-paisa amounts through each write path | Field error and zero writes. Explicit ₹0.01 remains distinguishable                                                                      |
| T07 | Save two budget limits then separately log rent                                                    | Two limits, one approved expense, accurate totals and no phantom income                                                                  |
| T08 | Void an expense or edit an inactive budget                                                         | Void history retained. No unreviewed reactivation                                                                                        |
| T09 | Double-click, replay an old batch, reconnect after a timeout                                       | One effect per approved operation and consistent receipts                                                                                |
| T10 | Change owner, chat, device or timezone during review                                               | No cross-account access or wrong-draft edits. Absolute due time preserved                                                                |
| T11 | Calendar conflict, delayed reminder, recurring schedule, duplicate habit completion                | Preview matches actual next run and no duplicate dispatch or log                                                                         |
| T12 | Mobile keyboard, keyboard-only navigation, screen reader and offline recovery                      | Every field reachable. No accidental approval or lost edit                                                                               |
| T13 | Read, create, edit and remove each entity from §05                                                 | Parameterized suite for all 12 types. Verify destination, snapshot cache and reload. Unsupported actions explicitly disabled with reason |
| T14 | Existing email, Sheets, alternative client and Inbox approvals                                     | Preserve previews and enforce revision checks everywhere                                                                                 |

## 10 / Definition of done

| Gate        | Evidence required                                                                                                                                                                                                             |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CI baseline | Restore a sanitized tracked .env.example aligned to SECRET_CATALOG. Provide isolated ephemeral AUTH_SECRET in tests only. Rerun backend verification and report every skipped case and its impact. Never commit live secrets. |
| P0          | A01–A04 and A08. Real PostgreSQL, concurrent tabs, lost responses, offline edits, stale approvals, finance replay. Attach redacted operation IDs and business row counts.                                                     |
| P1          | A05–A07 and A09. Run T01–T13. Capture desktop and mobile evidence, keyboard and voice tests. Compare the reviewed and persisted values for all supported operations.                                                          |
| P2          | A10 and T14. Test external effects with sandbox accounts first. Show changed-target rejection, partial outcome recovery and no duplicate sends.                                                                               |

**Implementation order for Codex**

1. Pin current main. Read AGENTS.md and compare changes against the linked baseline. Reproduce each issue before patching. Mark already fixed items with the passing test and commit.
2. Add failing regression tests for confirmed defects. Extend existing routes, stores and guards. Keep the PRD contract consistent across manual, chat, voice, recovered-tool and batch paths.
3. Split changes into reviewable increments by gate. Add a real browser suite alongside source checks in tests/jarvis-editable-approvals.test.ts. Use the repository’s configured test runner and register new tests in CI. Run each scenario with synthetic accounts and disposable data.
4. Report each A and T identifier as passed, failed, blocked or untested. Include actual commands, counts, screenshots, CI URL and remaining deployment prerequisites. A skipped or mocked integration does not establish live behavior.
5. Roll out to a test account first. Stop rollout on a duplicate effect, wrong target, silent field mismatch or unauthorized write. Disable affected editor actions while retaining server validation and existing records.

**QA and release evidence** — Run pnpm lint, pnpm typecheck, pnpm test, pnpm test:evals, pnpm test:e2e, pnpm build and bash scripts/verify-backend.sh --check. Report failures and skipped cases separately. Attach desktop and mobile captures, redacted before/after fixtures, stale approval responses, migration rehearsal where relevant and counts of domain writes before and after approval.

Measure draft-to-approval time, edit conflicts, generation errors, approval latency and preview-to-saved mismatches by entity. Any unauthorized write, duplicate financial effect or silent mismatch in the release suite blocks rollout. These are acceptance requirements. This document does not report executed tests or deployed changes.

## 11 / Ordered implementation and final sign-off

| PR  | Deliverable                                                             | Proof before promotion                                                         |
| --- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| 1   | Restore CI, inventory dependencies and profile current flows            | Reproducible baseline, redacted fixtures and a map of duplicate paths          |
| 2   | Fix A01–A04 and A08 in current paths                                    | No stale writes, lost edits or one-paisa fallback                              |
| 3   | Extract decision, suggestion, validation and tool boundaries            | Unchanged public contracts and behavior with flags off                         |
| 4   | F01–F02 and A05–A06, LangChain interpretation                           | Compare old and new outputs offline. Only one implementation can apply an edit |
| 5   | F03, task-only LangGraph pilot                                          | Resume and crash tests, storage forecast and rollback rehearsal                |
| 6   | Complete A07, A09 and Life OS parity. Split voice and workspace modules | T01–T13 plus mobile, microphone and cross-tab tests                            |
| 7   | F04 and A10, Obscura experiment and external services                   | Browser scorecard, isolation checks and T14                                    |
| 8   | Retire duplicated legacy paths and evaluate research migration          | Call-site audit, full CI and measured comparison with PR 1                     |

Proposed feature flags are LANGCHAIN_DRAFT_EDITS, LANGGRAPH_TASK_REVIEW and OBSCURA_ENABLED. Default off until each gate passes. Pin in-flight runs to their workflow version. Rollback routes new work to the previous verified path and drains or explicitly reconciles outstanding runs. Never silently abandon a pending review. Do not re-enable unsafe money or stale-approval behavior.

**References checked for this revision**

- [LangChain overview](https://docs.langchain.com/oss/python/langchain/overview) and [structured output](https://docs.langchain.com/oss/python/langchain/structured-output)
- [LangGraph interrupts](https://docs.langchain.com/oss/python/langgraph/interrupts) and [PostgreSQL checkpointing](https://docs.langchain.com/oss/python/langgraph/add-memory)
- [Obscura engine and CDP support](https://github.com/h4ckf0r0day/obscura)
- [Current backend dependencies](https://github.com/divyesh350/PortFolio/blob/b19f0f87f9262adc33ac523ccdd8aef21e712d27/backend/uv.lock)

This document specifies future work. No framework migration, deployment or Obscura benchmark was performed while preparing it.
