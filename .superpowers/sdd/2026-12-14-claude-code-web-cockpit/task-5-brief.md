> **From the plan header.** Its Global Constraints bind this task. The
> rest is context for the whole plan, not work for this task: your
> requirements are the Task 5 section after the line of dashes.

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

### Task 5: Async prompt queue and SessionRuntime state machine

**Files:**
- Create: `server/runtime/prompt-queue.ts`, `server/runtime/runtime.ts`
- Test: `tests/server/prompt-queue.test.ts`, `tests/server/runtime.test.ts`

**Interfaces:**
- Produces:
```ts
// prompt-queue.ts
export class AsyncPromptQueue<T> implements AsyncIterable<T> {
  push(item: T): void;          // throws QueueClosedError after close
  close(): void;
  get size(): number;
}
export class QueueClosedError extends Error {}

// runtime.ts
export interface ToolPermissionParams {
  sessionId: string; toolName: string; input: Record<string, unknown>;
  requestId: string; toolUseId: string; signal: AbortSignal;
  suggestions?: PermissionUpdate[]; blockedPath?: string; decisionReason?: string;
  title?: string; displayName?: string; description?: string; defaultToNo?: boolean;
}
export interface PermissionsPort {
  handleToolPermission(params: ToolPermissionParams): Promise<PermissionResult | null>;
  cancelForSession(sessionId: string): void;
}
export interface RuntimeState {
  status: ManagedStatus; model?: string; permissionMode: PermissionMode;
  queuedCount: number; runtimeActive: boolean;
}
export interface RuntimeCallbacks {
  onState(state: RuntimeState): void;
  onUserMessage(item: UserItem): void;
  onAssistant(item: AssistantItem): void;
  onStreamDelta(delta: { messageId: string; blockIndex: number; blockType: 'text'|'thinking'; text: string }): void;
  onToolResult(item: ToolResultItem): void;
  onResult(item: TurnResultItem): void;
  onError(message: string, retryable: boolean): void;
}
export interface SessionRuntimeOptions {
  sessionId: string; cwd: string; resume?: string; model?: string;
  permissionMode: PermissionMode;
  sdk: Pick<SdkAdapter, 'startQuery'>;
  permissions: PermissionsPort;
  callbacks: RuntimeCallbacks;
  now?: () => number;
}
export class SessionRuntime {
  readonly sessionId: string;
  readonly cwd: string;
  get status(): ManagedStatus;
  get model(): string | undefined;
  get permissionMode(): PermissionMode;
  get queuedCount(): number;
  get runtimeActive(): boolean;
  get lastActivityAt(): number;
  sendPrompt(text: string, clientMessageId: string): Promise<{ queued: boolean }>;
  interrupt(): Promise<void>;
  release(): Promise<void>;
  setModel(model: string | null): Promise<void>;
  setPermissionMode(mode: PermissionMode): Promise<void>;
}
```
- Runtime semantics (all pinned by tests):
  - First prompt starts `query()` exactly once, with prompt iterable = `AsyncPromptQueue<SDKUserMessage>`, options include `cwd`, `resume` when set, `sessionId` only when no `resume`, `model`, `permissionMode`, an `AbortController`, and a `canUseTool` wrapper, plus the Global Constraints SDK options (`systemPrompt` preset, `includePartialMessages: true`, `allowDangerouslySkipPermissions: true`, `settingSources` omitted).
  - The prompt message is `{ type:'user', uuid: clientMessageId, message:{ role:'user', content:text }, parent_tool_use_id:null }`; the runtime emits `onUserMessage` immediately with id `clientMessageId`.
  - Prompt while `running` or `waiting_permission` queues (no input push), emits state with the new `queuedCount`, returns `{queued:true}`.
  - On `result`: emit `onResult`; then status becomes `idle` for success/interrupted or `error` for genuine failures; emit `onState`. If idle and the queue is non-empty, dequeue exactly one prompt, push it into the input stream, set `running`, emit `onState`. On error, clear the queue.
  - Interrupt: clear the outbound queue first, call `permissions.cancelForSession(sessionId)`, then `query.interrupt()`. Mark the next `error_during_execution` result as subtype `interrupted`, status `idle`, not error. If `interrupt()` rejects, set idle, emit one interrupted result immediately, and set a flag that suppresses the next SDK result so it cannot append a duplicate turn result.
  - `canUseTool`: increment pending count, set/emit `waiting_permission`, call `permissions.handleToolPermission` with `{ sessionId, toolName, input, requestId: ask.requestId, toolUseId: ask.toolUseID, signal: ask.signal, suggestions, blockedPath, decisionReason, title, displayName, description, defaultToNo }`, decrement count after resolution; remain `waiting_permission` while another request is pending; go back to `running` only when the turn is still running and no permission is pending.
  - `system/init` captures `model` and `permissionMode` and emits state. If the init session id differs from the preassigned id, mark an error and do not silently re-key.
  - `assistant` messages with `parent_tool_use_id !== null` are ignored for the main thread. `assistant.error` emits `onError(message, true)` but does not by itself set status error.
  - `user` messages are inspected only for tool_result blocks with `parent_tool_use_id === null`; echoed user text and subagent tool results are ignored. `stream_event` maps through `mapStreamEvent`; track `currentMessageId` from `message_start`.
  - Iterator ends without release: mark `error` (`SDK 会话进程意外结束`), call `permissions.cancelForSession(sessionId)`, and emit error. Iterator ends after `release()`: no error.
  - `release()` closes the input queue, waits up to 5s for the iterator to finish, then aborts the controller; idempotent.
  - Start failure: mark error, call `permissions.cancelForSession(sessionId)`, emit error with `无法启动 SDK 会话：${message}。请检查本地代理与 ~/.claude/settings.json，并运行 claude -p "hi" 自检。`, clear queue, never throw out of `sendPrompt` into the WS handler.

- [ ] **Step 1: Write the failing queue tests**

Assert: a pushed item resolves a waiting consumer; `size` reflects pending items; `for await` completes after `close()`; `push` after close throws `QueueClosedError`; `close()` twice is safe.

- [ ] **Step 2: Run the queue test and verify it fails**

Run: `npm test -- tests/server/prompt-queue.test.ts`
Expected: FAIL because the file does not exist.

- [ ] **Step 3: Implement `server/runtime/prompt-queue.ts`**

Single-consumer async queue with an internal waiter resolver. Do not buffer unboundedly in tests; behavior only.

- [ ] **Step 4: Run the queue test and verify it passes**

Run: `npm test -- tests/server/prompt-queue.test.ts`
Expected: PASS.

- [ ] **Step 5: Write the failing runtime tests**

Use `FakeSdkAdapter` + `FakeQueryHandle`, a fake `PermissionsPort` whose resolution is controlled by the test, and a callback collector. Required cases:
1. first prompt starts one query, leaves `resume`/`sessionId` correct, and emits an immediate user item;
2. second prompt while running returns `{queued:true}`, does not enter the SDK input stream, and `queuedCount` is 1;
3. success result after queued prompt delivers exactly the queued prompt and sets `running`; then a second result returns to idle;
4. genuine error result sets `error`, clears the queue, emits `onError`, and does not deliver queued prompts;
5. interrupt while two prompts are queued clears both, calls `cancelForSession` before `interrupt()`, and an `error_during_execution` result becomes `interrupted` + `idle`; no queued prompt is delivered;
6. `interrupt()` rejection produces exactly one interrupted result and idle state, and a later fake result does not append a second turn result;
7. one permission ask sets `waiting_permission`; with two concurrent asks resolving one keeps `waiting_permission`, resolving the second returns to `running`;
8. init captures model/permission; mismatched init session id sets error;
9. assistant, tool result, and stream delta callbacks receive normalized items;
10. `release()` closes input, ends the fake iterator, and a later `release()` is a no-op;
11. iterator ending unexpectedly without release sets error and cancels pending permissions; after release it does not;
12. `startQuery` throwing marks error, emits one error, clears the queue, and `sendPrompt` does not reject.

- [ ] **Step 6: Run the runtime tests and verify they fail**

Run: `npm test -- tests/server/runtime.test.ts`
Expected: FAIL because `server/runtime/runtime.ts` does not exist.

- [ ] **Step 7: Implement `server/runtime/runtime.ts`**

Follow the semantics list. Use a single `startPromise` so concurrent `sendPrompt` calls start only one query. Keep `interruptRequested` until the next result. All callbacks are synchronous and must never throw into the iterator loop; wrap callback invocation defensively only if needed by tests.

- [ ] **Step 8: Run both tests and verify they pass**

Run: `npm test -- tests/server/prompt-queue.test.ts tests/server/runtime.test.ts`
Expected: PASS.

- [ ] **Step 9: Lint, typecheck, commit**

Run: `npm run lint && npm run typecheck`
Expected: pass.
```bash
git add server/runtime/prompt-queue.ts server/runtime/runtime.ts tests/server/prompt-queue.test.ts tests/server/runtime.test.ts
git commit -m "feat: 会话运行时与输入队列" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

