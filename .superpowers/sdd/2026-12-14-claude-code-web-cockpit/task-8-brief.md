> **From the plan header.** Its Global Constraints bind this task. The
> rest is context for the whole plan, not work for this task: your
> requirements are the Task 8 section after the line of dashes.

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

### Task 8: WebSocket hub, per-client session scope, and bootstrap snapshots

**Files:**
- Create: `server/bootstrap.ts`, `server/ws-hub.ts`
- Test: `tests/server/bootstrap.test.ts`, `tests/server/ws-hub.test.ts`

**Interfaces:**
- Produces:
```ts
// bootstrap.ts
export interface BootstrapDeps {
  catalog: SessionCatalog; manager: RuntimeManager; permissions: PermissionBroker;
}
export function buildBootstrap(deps: BootstrapDeps, params: { scope: 'default'|'all'; includeArchived: boolean }): Promise<BootstrapPayload>;

// ws-hub.ts
export interface WsHubDeps {
  catalog: SessionCatalog; manager: RuntimeManager; permissions: PermissionBroker;
  buildBootstrap: (params: { scope: 'default'|'all'; includeArchived: boolean }) => Promise<BootstrapPayload>;
}
export class WsHub {
  constructor(deps: WsHubDeps);
  addClient(send: (event: ServerEvent) => void): Promise<string>; // registers immediately, sends bootstrap, returns id
  removeClient(clientId: string): void;
  sendTo(clientId: string, event: ServerEvent): void;
  handleMessage(clientId: string, message: ClientMessage): Promise<void>;
  broadcast(event: ServerEvent): void;
  broadcastSessions(): void; // personalized sessions_updated per client scope
  getClientCount(): number;
}
```
- Behavior:
  - Client record: `{ id, send, scope:'default'|'all' (default 'default'), includeArchived:false, subscribedSessionId:null }`. `addClient` calls `manager.setClientCount(n)` and sends a bootstrap built with default scope.
  - `refresh_sessions`: update the requesting client's `scope`/`includeArchived`, `await catalog.refresh()`, then send only that client a personalized `sessions_updated`.
  - `broadcastSessions`: for every client, build `catalog.getSessions/getProjects` with that client's scope/archive and send `sessions_updated`.
  - `subscribe`: store the session id; send that client a targeted current `session_state` (if runtime info exists) and its pending `permission_request`/`question_request` entries. No history is sent over WS.
  - `create_session`: validate UUID string, non-empty prompt, and a cwd that is absolute and an existing directory (`fs.stat`); reject active/known ids; call `manager.createSession`; then `await catalog.refresh()` + `broadcastSessions()`. On validation failure send targeted `error` code `bad_request`.
  - `prompt`: look up `catalog.findSession(sessionId) ?? manager.getInfo`; require a cwd; unknown → `error` code `unknown_session`; call `manager.sendPrompt`; then refresh catalog + `broadcastSessions`.
  - `interrupt` / `release_session`: no runtime → no-op. Release busy → targeted `error` code `handoff_blocked` with message `会话正在运行或等待审批，先在网页处理后再交接。`; successful release handled by manager’s state event.
  - `permission_response` / `question_answer`: call the broker; unknown/late responses are ignored silently (another client may have won).
  - `set_model`: `model` must be string or null; `set_permission_mode`: mode must be in `PERMISSION_MODES`; otherwise `bad_request`.
  - `removeClient`: delete, update manager client count, no broadcast.
  - `broadcast` catches a throw or missing client send and continues.

- [ ] **Step 1: Write the failing bootstrap test**

Assert `buildBootstrap` returns: sessions/projects from the catalog scope, `allowedRoots` = catalog roots + active runtime cwds deduped case-insensitively, `defaultModel:null`, `defaultPermissionMode:'default'`, pending permissions/questions from the broker, and the same data used by REST later.

- [ ] **Step 2: Run the bootstrap test and verify it fails**

Run: `npm test -- tests/server/bootstrap.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `server/bootstrap.ts`**

- [ ] **Step 4: Run the bootstrap test and verify it passes**

Run: `npm test -- tests/server/bootstrap.test.ts`
Expected: PASS.

- [ ] **Step 5: Write the failing hub tests**

Use a real `SessionCatalog`, `RuntimeManager`, and `PermissionBroker` over `FakeSdkAdapter` (or minimal fakes satisfying the deps) and a helper `client()` that records events. Required cases:
1. `addClient` sends one `bootstrap`, manager client count increments; removing decrements.
2. Two clients with different scopes receive personalized `sessions_updated`: one default hides internal, one `all` sees internal; `includeArchived` filters per client.
3. `create_session` with a generated UUID starts a runtime, broadcasts a `session_state`, and sends `sessions_updated` containing the synthesized session (title hint).
4. Duplicate/occupied session id → targeted `error` `bad_request`; invalid mode/scope/UUID likewise.
5. `prompt` for a known session calls the fake runtime input with its cwd; unknown id → `error unknown_session`.
6. `subscribe` while a permission is pending sends the `permission_request` again to that client only.
7. `permission_response` resolves the broker and broadcasts `permission_resolved` to both clients; second client’s response is ignored.
8. `release_session` on running runtime → targeted `error handoff_blocked`; on idle runtime → `session_state` with `runtimeActive:false`.
9. `refresh_sessions` updates only the requester’s personalized list.
10. Throwing client send does not break broadcasts to others.

- [ ] **Step 6: Run the hub test and verify it fails**

Run: `npm test -- tests/server/ws-hub.test.ts`
Expected: FAIL because the hub does not exist.

- [ ] **Step 7: Implement `server/ws-hub.ts`**

Follow the behavior list. Parse/validate messages structurally; unknown `type` → targeted `error bad_request`. Do not close sockets on app-level errors. Scope/archived preferences live per client and survive `sessions_updated`.

- [ ] **Step 8: Run both tests and verify they pass**

Run: `npm test -- tests/server/bootstrap.test.ts tests/server/ws-hub.test.ts`
Expected: PASS.

- [ ] **Step 9: Lint, typecheck, commit**

Run: `npm run lint && npm run typecheck`
Expected: pass.
```bash
git add server/bootstrap.ts server/ws-hub.ts tests/server/bootstrap.test.ts tests/server/ws-hub.test.ts
git commit -m "feat: WebSocket 中枢与会话快照" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

