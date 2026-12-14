> **From the plan header.** Its Global Constraints bind this task. The
> rest is context for the whole plan, not work for this task: your
> requirements are the Task 9 section after the line of dashes.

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

### Task 9: Fastify assembly, session REST routes, WS upgrade, startup/shutdown

**Files:**
- Create: `server/context.ts`, `server/routes/session-routes.ts`
- Modify: `server/app.ts`, `server/index.ts`
- Modify: `tests/server/app.test.ts`
- Test: `tests/server/app.test.ts` (extended)

**Interfaces:**
- Produces:
```ts
export interface AppContext {
  config: Config; state: StateStore; sdk: SdkAdapter;
  permissions: PermissionBroker; manager: RuntimeManager; catalog: SessionCatalog;
  history: HistoryService; hub: WsHub;
  buildBootstrap: (params: { scope: 'default'|'all'; includeArchived: boolean }) => Promise<BootstrapPayload>;
}
export async function createContext(opts: { config: Config; sdk?: SdkAdapter; now?: () => number }): Promise<AppContext>;
export function buildApp(context: AppContext): FastifyInstance;
```
- REST routes:
  - `GET /api/health` → `{ ok: true }`.
  - `GET /api/bootstrap?scope=default|all&includeArchived=0|1` → `BootstrapPayload`; invalid → 400 `{ error: 'bad_request' }`.
  - `GET /api/sessions/:id/messages?limit=&offset=` → `HistoryPage`; missing/unknown catalog session → 404 `{ error: 'unknown_session' }`; invalid numeric params → 400.
- `buildApp` registers the three routes, static `web/dist` when `!config.dev`, and the `/ws` upgrade.
- WS upgrade: path must be `/ws`; use `ws.WebSocketServer({ noServer:true })`. On connection create the client through `hub.addClient(event => ws.send(JSON.stringify(event)))`, parse message strings to `ClientMessage`, call `hub.handleMessage`, send a `bad_request` event on JSON/parse failure, and `hub.removeClient` on close.
- `createContext`: `await state.load()`, construct the SDK adapter, broker, manager, catalog (with `runtimeSessions: () => manager.listRuntimeSessions()`), history, and hub. Manager/broker emit into a late-bound closure that forwards to the hub. `buildBootstrap` closes over catalog/manager/permissions.
- `index.ts`: load config, check proxy settings, `createContext`, `await catalog.refresh()`, `buildApp`, listen on 127.0.0.1, start an unref’d `setInterval(LIST_REFRESH_MS)` that refreshes the catalog and calls `hub.broadcastSessions()` (guard overlapping refreshes with a boolean). If `!dev` and `web/dist` is missing, print `未找到 web/dist，请先运行 npm run build。` and exit 1. On SIGINT/SIGTERM clear the interval, `await manager.shutdown()`, `await app.close()`, exit 0.
- Static fallback: non-`/api` GET requests accepting HTML receive `index.html`; `/api/*` stays 404 JSON.

- [ ] **Step 1: Update the failing app route tests**

Extend `tests/server/app.test.ts` to build a context with `FakeSdkAdapter` (seeded session + web id), refresh the catalog, and:
1. `GET /api/bootstrap?scope=default&includeArchived=0` returns the boot payload; invalid scope → 400.
2. `GET /api/sessions/<known>/messages` returns 200 `HistoryPage`; unknown → 404; invalid limit → 400.
3. health still 200.
4. WS upgrade is not unit-tested here; the hub is covered in Task 8 and the integration test in Task 16.

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm test -- tests/server/app.test.ts`
Expected: FAIL because routes/context are not wired.

- [ ] **Step 3: Implement `server/context.ts`, `server/routes/session-routes.ts`, and rewrite `server/app.ts`**

Keep route handlers thin: validate query params, call services, map errors to JSON. `buildApp` should accept an optional `{ logger?: boolean }`? Use `config.dev` for logger. In tests, `buildApp(context)` must not bind a port.

- [ ] **Step 4: Implement startup/shutdown wiring in `server/index.ts`**

Use the exact startup checks and log messages above. Keep the interval unref’d so the process exits cleanly.

- [ ] **Step 5: Run the app test and verify it passes**

Run: `npm test -- tests/server/app.test.ts`
Expected: PASS.

- [ ] **Step 6: Manually verify the real server boot**

Run: `npm run dev:server`
Expected: logs the settings warning only if the proxy config is absent; prints `http://127.0.0.1:3000`; `curl http://127.0.0.1:3000/api/health` returns `{"ok":true}`; stop with Ctrl+C and no error. (Use a separate terminal; do not leave it running.)

- [ ] **Step 7: Lint, typecheck, commit**

Run: `npm run lint && npm run typecheck && npm test`
Expected: pass.
```bash
git add server/context.ts server/app.ts server/index.ts server/routes/session-routes.ts tests/server/app.test.ts
git commit -m "feat: 装配 Fastify 应用与会话 REST 接口" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

