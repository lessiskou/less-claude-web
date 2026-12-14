> **From the plan header.** Its Global Constraints bind this task. The
> rest is context for the whole plan, not work for this task: your
> requirements are the Task 3 section after the line of dashes.

# Claude Code Local Web Cockpit Implementation Plan

**Goal:** Build a local-only web cockpit at `http://127.0.0.1:3000` that lists every local Claude Code session, runs multiple SDK-driven sessions concurrently, streams conversations, answers permission requests as cards, and previews project files read-only.

**Architecture:** One Node 22 TypeScript process runs Fastify (REST + static build) and raw `ws` for structured events. Every web-driven conversation is an Agent SDK `query()` in streaming-input mode; a runtime manager keeps warm sessions, enforces a 6-runtime cap, and releases idle runtimes. React + Vite + Zustand is the client. Session content is read only through SDK helpers (`listSessions`, `getSessionInfo`, `getSessionMessages`); the server persists only web session IDs and per-session model/permission preferences.

**Tech Stack:** TypeScript 5.9.3, Node 22.23.5, Fastify 5.12.9, `ws` 8.23.2, `@anthropic-ai/claude-agent-sdk` 0.3.346, React 19.3.1, Vite 8.4.3, Tailwind CSS 4.3.5, Zustand 5.1.0, react-markdown 10.1.0, Shiki 4.6.1, Vitest 5.1.2.

**Spec:** [`docs/superpowers/specs/2026-12-14-claude-code-web-cockpit-design.md`](../specs/2026-12-14-claude-code-web-cockpit-design.md). Executors must read both this plan and the spec.

## Global Constraints

- Platform: Windows 11, Node >=22.12 (verified 22.23.5), npm 10.9.9. Server binds `127.0.0.1` only; default port `3000`, overridable with `PORT`; no auth.
- Pin exact versions. In particular: SDK `@anthropic-ai/claude-agent-sdk@0.3.346` with peers `@anthropic-ai/sdk@1.20.0`, `@modelcontextprotocol/sdk@1.32.2`, `zod@4.6.7`; TypeScript `5.9.3` (typescript-eslint 8.75.0 requires `<6.1.0`, so never install TS 7); `@fastify/static@8.3.0` (the 8.x line matches Fastify 5; do not use 11.x).
- SDK sessions use `query()` with an `AsyncIterable<SDKUserMessage>` prompt (streaming input), `systemPrompt: { type: 'preset', preset: 'claude_code' }`, `includePartialMessages: true`, `settingSources` omitted (inherit user settings/proxy auth). `allowDangerouslySkipPermissions: true` is passed so the user can later switch to `bypassPermissions`; it does not itself change `permissionMode`.
- Never parse `~/.claude/projects/**/*.jsonl` and never build a session database. Session discovery/history must go through SDK helpers.
- App state lives at `~/.less-claude-web/state.json` and contains only `webSessionIds` and per-session model/permission preferences. Never store transcript content. A corrupt state file starts empty.
- `bypassPermissions` is never persisted. Selecting it clears the session’s persisted permission preference, so after runtime release, restart, or recreation the mode returns to `default`; other non-bypass modes persist normally.
- No auto-approval in `canUseTool`. With zero connected browser clients a permission request stays pending until a client answers.
- Constants: `HISTORY_PAGE_SIZE=200`, `IDLE_RELEASE_MS=15*60_000`, `WARM_RUNTIME_LIMIT=6`, `NO_CLIENT_RELEASE_MS=30_000`, `LIST_REFRESH_MS=10_000`, `SWEEP_INTERVAL_MS=60_000`, `TEXT_PREVIEW_LIMIT_BYTES=1_048_576`, `TOOL_RESULT_PREVIEW_CHARS=20_000`, `WRITE_PREVIEW_CHARS=4_000`.
- UI copy is Chinese; paths/code unchanged. Default dark developer theme. Before writing UI components, the implementer must load the `frontend-design` skill.
- Every commit ends with the trailer `Co-Authored-By: Claude Code <noreply@anthropic.com>`.
- Merge gate: `npm run lint`, `npm run typecheck`, `npm test`, `npm run build` all pass, then the manual checklist in Task 16.

## Review Focus

These are the five failure modes most likely to hurt a real user; each is pinned to a test in the owning task.

1. **File-browser path escape** — traversal (`..`), a junction/symlink pointing outside the approved root, or a differently-cased Windows root must never read outside the allowed directory. Pinned in Task 10 (`fs-service.test.ts`).
2. **Permission requests with no clients / reconnect** — a pending request must stay pending (never auto-allow), survive client disconnect, and reappear in the reconnect/bootstrap snapshot. Pinned in Task 7 and Task 8.
3. **Interrupt while prompts are queued** — Stop must clear the server-side queue before interrupting, and the resulting `error_during_execution` must become `idle` + “已打断”, not `error`; no queued prompt may execute afterward. Pinned in Task 5.
4. **Session list boundaries** — default list = interactive sessions + this app’s recorded web sessions; programmatic/internal and archived sessions stay hidden until the matching toggle; a web session must remain after a server restart. Pinned in Task 4.
5. **Terminal handoff while busy** — release is refused for `running`/`waiting_permission` sessions and allowed only after an idle runtime is released. Pinned in Task 6.

---

## File Structure

```
package.json                     scripts, pinned deps
tsconfig.json                    server/shared/tests typecheck (noEmit)
vitest.config.ts                 server unit tests (node)
eslint.config.js                 flat ESLint config
scripts/smoke-sdk.ts             real-SDK auth/list/history smoke check
shared/
  types.ts                       frozen DTOs: sessions, chat items, permissions, WS protocol, fs
server/
  config.ts                      env/port/paths/constants/settings self-check
  state-store.ts                 ~/.less-claude-web/state.json load + atomic save
  sdk/
    adapter.ts                   SdkAdapter interface + real SDK binding
    mapping.ts                   SDK messages/history → shared DTOs; tool-card detail
  session-catalog.ts             listSessions + web records + runtime overlay → projects
  history-service.ts             getSessionMessages → normalized HistoryPage
  permissions.ts                 PermissionBroker: pending cards/questions, first answer wins
  runtime/
    prompt-queue.ts              async input queue with push/close/size
    runtime.ts                   SessionRuntime: start query, queue, interrupt, release, states
    manager.ts                   RuntimeManager: warm cap, idle sweep, prefs, handoff, no-client release
  ws-hub.ts                      per-client scopes, subscribe replay, WS actions, broadcasts
  bootstrap.ts                   buildBootstrap shared by REST and WS
  fs-service.ts                  read-only dirs/tree/file/raw with root containment
  context.ts                     createContext(): wire services, late-bound hub emitter
  app.ts                         buildApp(): Fastify routes, static build, WS upgrade
  index.ts                       startup, initial catalog refresh, 10s refresh loop, shutdown
  routes/
    session-routes.ts            /api/health, /api/bootstrap, /api/sessions/:id/messages
    fs-routes.ts                 /api/fs/dirs, /tree, /file (JSON + raw)
web/
  index.html
  vite.config.ts                 root=web, React+Tailwind, /api + /ws proxy
  tsconfig.json                  DOM/JSX typecheck
  vitest.config.ts               jsdom component tests
  src/
    main.tsx, App.tsx, styles.css
    api.ts                       typed REST client
    ws.ts                        reconnecting WebSocket client
    store.ts                     Zustand store + event reducer
    format.ts                    relative time, bytes, cost, duration
    components/
      Sidebar.tsx, NewSessionDialog.tsx, EmptyState.tsx
      SessionHeader.tsx, MessageList.tsx, ToolCard.tsx, Composer.tsx
      PermissionCard.tsx, QuestionCard.tsx, PendingRequests.tsx
      FilePanel.tsx, FileTree.tsx, FilePreview.tsx
      useNotifications.ts        browser notification + title count
tests/
  helpers/fake-sdk.ts            FakeSdkAdapter + FakeQueryHandle (no network)
  server/
    config.test.ts, app.test.ts, state-store.test.ts
    mapping.test.ts, adapter.test.ts
    session-catalog.test.ts, history-service.test.ts
    prompt-queue.test.ts, runtime.test.ts, manager.test.ts
    permissions.test.ts, ws-hub.test.ts, bootstrap.test.ts
    fs-service.test.ts, fs-routes.test.ts
    app-integration.test.ts
web/src/
  store.test.ts, format.test.ts, ws.test.ts
  components/*.test.tsx
```

Milestones map to the spec as: M1 scaffold/list/history = Tasks 1–4, 9, 11–12; M2 runtime/permissions = Tasks 5–8, 13–14; M3 files = Tasks 10, 15; M4 hardening = Task 16.

---

### Task 3: SDK adapter and message normalization

**Files:**
- Create: `server/sdk/adapter.ts`, `server/sdk/mapping.ts`
- Create: `tests/helpers/fake-sdk.ts`
- Test: `tests/server/mapping.test.ts`, `tests/server/adapter.test.ts`

**Interfaces:**
- Produces:
```ts
// adapter.ts
export interface CanUseToolAsk {
  requestId: string; toolUseID: string; signal: AbortSignal;
  suggestions?: PermissionUpdate[]; blockedPath?: string; decisionReason?: string;
  title?: string; displayName?: string; description?: string; defaultToNo?: boolean;
}
export type CanUseToolHandler =
  (toolName: string, input: Record<string, unknown>, ask: CanUseToolAsk) => Promise<PermissionResult | null>;
export interface RuntimeQueryOptions {
  cwd: string; resume?: string; sessionId?: string; model?: string;
  permissionMode: PermissionMode; canUseTool: CanUseToolHandler; abortController: AbortController;
}
export interface RuntimeQueryInput { prompt: AsyncIterable<SDKUserMessage>; options: RuntimeQueryOptions }
export interface RuntimeQueryHandle extends AsyncIterable<SDKMessage> {
  interrupt(): Promise<unknown>;
  setModel(model?: string): Promise<void>;
  setPermissionMode(mode: PermissionMode): Promise<{ mode?: PermissionMode } | undefined>;
}
export interface SdkAdapter {
  startQuery(input: RuntimeQueryInput): RuntimeQueryHandle;
  listSessions(opts?: { includeProgrammatic?: boolean }): Promise<SDKSessionInfo[]>;
  getSessionInfo(sessionId: string): Promise<SDKSessionInfo | undefined>;
  getSessionMessages(sessionId: string, opts?: { limit?: number; offset?: number }): Promise<SessionMessage[]>;
}
export function createSdkAdapter(bindings?: SdkBindings): SdkAdapter;
```
  `SdkBindings` wraps the four SDK functions so tests can inject fakes. Real binding passes `query({ prompt, options })` and maps options: `cwd`, `resume`, `sessionId`, `model`, `permissionMode`, `includePartialMessages: true`, `systemPrompt: { type: 'preset', preset: 'claude_code' }`, `canUseTool`, `abortController`, `allowDangerouslySkipPermissions: true`, `settingSources` omitted. Apply the Task 1 fallback configuration only if the smoke required it.
- Produces mapping functions in `mapping.ts`:
```ts
export function normalizeAssistantMessage(msg: SDKAssistantMessage): AssistantItem;
export function normalizeHistoryMessages(messages: SessionMessage[]): ChatItem[];
export function normalizeToolResults(msg: SDKUserMessage): ToolResultItem[];
export function mapStreamEvent(partial: SDKPartialAssistantMessage, currentMessageId: string | undefined):
  { messageId: string | null; deltas: { blockIndex: number; blockType: 'text'|'thinking'; text: string }[] };
export function deriveToolCallDetail(toolName: string, input: Record<string, unknown>): ToolCallDetail;
export function parseAskUserQuestionInput(input: Record<string, unknown>): AskQuestion[] | null;
export function normalizeTurnResult(msg: SDKResultMessage, interrupted: boolean): TurnResultItem;
```
- Test helper produces:
```ts
// tests/helpers/fake-sdk.ts
export class FakeQueryHandle implements RuntimeQueryHandle {
  readonly receivedPrompts: SDKUserMessage[];
  pushMessage(msg: SDKMessage): void;
  finish(): void;
  requestPermission(toolName: string, input: Record<string, unknown>, ask: CanUseToolAsk): Promise<PermissionResult | null>;
  interrupt(): Promise<void>; setModel(model?: string): Promise<void>; setPermissionMode(mode: PermissionMode): Promise<{ mode?: PermissionMode }>;
}
export class FakeSdkAdapter implements SdkAdapter {
  sessions: SDKSessionInfo[]; messages: Record<string, SessionMessage[]>;
  readonly queries: FakeQueryHandle[];
  startQuery(input: RuntimeQueryInput): RuntimeQueryHandle; // stores the input and begins consuming prompt
  listSessions(opts?: { includeProgrammatic?: boolean }): Promise<SDKSessionInfo[]>;
  getSessionInfo(id: string): Promise<SDKSessionInfo | undefined>;
  getSessionMessages(id: string, opts?: { limit?: number; offset?: number }): Promise<SessionMessage[]>;
}
```
  `FakeQueryHandle` auto-ends its message iterator when the input prompt iterable closes and its message queue is empty, so `release()` never waits the full 5s; `finish()` forces the same immediately. It records every prompt message it receives.

- [ ] **Step 1: Write the failing mapping tests**

Cover:
1. `normalizeAssistantMessage` maps text, thinking, and `tool_use` blocks; ignores unknown block types.
2. `normalizeHistoryMessages` flattens a user text message, an assistant text+tool_use message, and a user tool_result message into the right `ChatItem` order and ids (`user`/`assistant` use the `SessionMessage.uuid`; tool results use `tool_result:<toolUseId>`).
3. `normalizeToolResults` joins text tool-result content arrays, labels images as `[图片]`, and sets `isError` from `is_error`.
4. Tool-result content is capped at `TOOL_RESULT_PREVIEW_CHARS` with `truncated: true`.
5. `mapStreamEvent`: `message_start` returns its message id with no deltas; `content_block_delta` returns `text_delta`/`thinking_delta` text and otherwise no deltas.
6. `deriveToolCallDetail` returns bash command, edit old/new, write preview capped at `WRITE_PREVIEW_CHARS`, read path, plan text for `ExitPlanMode` when `input.plan` is a string, and generic otherwise.
7. `parseAskUserQuestionInput` returns normalized questions and clamps to 4; invalid input returns `null`.
8. `normalizeTurnResult` maps SDK error subtypes and `interrupted` to the shared `TurnResultItem`, including duration/cost/turns/errors.

Example for the history fixture:
```ts
const history = [
  { type: 'user', uuid: 'u1', session_id: 's', parent_tool_use_id: null, parent_agent_id: null,
    message: { role: 'user', content: [{ type: 'text', text: 'hi' }] } },
  { type: 'assistant', uuid: 'a1', session_id: 's', parent_tool_use_id: null, parent_agent_id: null,
    message: { id: 'm1', role: 'assistant', content: [
      { type: 'text', text: 'running' },
      { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } },
    ] } },
] as SessionMessage[];
const items = normalizeHistoryMessages(history);
expect(items.map(i => i.kind)).toEqual(['user', 'assistant']);
expect(items[1]).toMatchObject({ kind: 'assistant', id: 'a1' });
```

- [ ] **Step 2: Run the mapping test and verify it fails**

Run: `npm test -- tests/server/mapping.test.ts`
Expected: FAIL because mapping does not exist.

- [ ] **Step 3: Implement `server/sdk/mapping.ts`**

Use defensive runtime guards for `unknown` message content; never throw on unknown block shapes. Follow the ids and caps from Interfaces/Global Constraints. Keep subagent messages out of the main thread (`parent_tool_use_id !== null` is filtered by the runtime, not here unless normalizing live assistant messages — `normalizeAssistantMessage` should return the item and let callers decide).

- [ ] **Step 4: Run the mapping test and verify it passes**

Run: `npm test -- tests/server/mapping.test.ts`
Expected: PASS.

- [ ] **Step 5: Write the failing adapter test**

With an injected fake `query` binding that captures its argument and returns a fake async generator, assert:
- `options.systemPrompt` is `{ type: 'preset', preset: 'claude_code' }`;
- `options.includePartialMessages` is `true`;
- `options.cwd`, `resume`, `sessionId`, `model`, `permissionMode`, and `abortController` pass through;
- `options.allowDangerouslySkipPermissions` is `true`;
- `options.settingSources` is `undefined`;
- the wrapped `canUseTool` forwards `requestId`, `toolUseID`, `signal`, `suggestions`, and the prompt text to the handler and returns its `PermissionResult`.

Also seed a `FakeSdkAdapter` and assert list/info/messages delegates return the seeded values.

- [ ] **Step 6: Run the adapter test and verify it fails**

Run: `npm test -- tests/server/adapter.test.ts`
Expected: FAIL because `server/sdk/adapter.ts` does not exist.

- [ ] **Step 7: Implement `server/sdk/adapter.ts` and `tests/helpers/fake-sdk.ts`**

Implement the adapter options exactly as in Interfaces. Implement the fake with a controllable message queue; `startQuery` consumes `input.prompt` in the background, recording each message in `receivedPrompts`, and exposes `requestPermission()` that invokes `input.options.canUseTool`. `listSessions` returns `sessions`, filtered by `includeProgrammatic` using a `programmatic?: boolean` marker on test fixtures. `getSessionMessages` applies offset/limit when present.

- [ ] **Step 8: Run both tests and verify they pass**

Run: `npm test -- tests/server/mapping.test.ts tests/server/adapter.test.ts`
Expected: PASS.

- [ ] **Step 9: Lint, typecheck, commit**

Run: `npm run lint && npm run typecheck`
Expected: pass.
```bash
git add server/sdk/adapter.ts server/sdk/mapping.ts tests/helpers/fake-sdk.ts tests/server/mapping.test.ts tests/server/adapter.test.ts
git commit -m "feat: 封装 SDK 适配层与消息归一化" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

