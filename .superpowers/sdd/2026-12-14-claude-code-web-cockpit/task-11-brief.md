> **From the plan header.** Its Global Constraints bind this task. The
> rest is context for the whole plan, not work for this task: your
> requirements are the Task 11 section after the line of dashes.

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

### Task 11: Web scaffold, API/WS clients, store, and formatting utilities

**Files:**
- Create: `web/index.html`, `web/vite.config.ts`, `web/tsconfig.json`, `web/vitest.config.ts`, `web/src/test-setup.ts`
- Create: `web/src/main.tsx`, `web/src/App.tsx` (layout placeholder), `web/src/styles.css`
- Create: `web/src/api.ts`, `web/src/ws.ts`, `web/src/store.ts`, `web/src/format.ts`
- Modify: `package.json` (dev/build/typecheck/test scripts)
- Test: `web/src/store.test.ts`, `web/src/format.test.ts`, `web/src/ws.test.ts`

**Interfaces:**
- `vite.config.ts`: `root` = directory of this config (use `fileURLToPath(new URL('.', import.meta.url))`), plugins `react()` and `tailwindcss()`, dev server port 5173, proxy `/api` → `http://127.0.0.1:3000` and `/ws` → `ws://127.0.0.1:3000` with `ws:true`, `build.outDir:'dist'`.
- `web/tsconfig.json`: extends `../tsconfig.json`, overrides `lib:['ES2022','DOM','DOM.Iterable']`, `jsx:'react-jsx'`, `types:['vite/client','node']`; includes `src`, `vite.config.ts`, and `../shared` so shared DTOs typecheck from the web side.
- `web/vitest.config.ts`: `react()` plugin; jsdom environment; set `root` to the repo root (`fileURLToPath(new URL('..', import.meta.url))`), `include: ['web/src/**/*.test.ts(x)']`, `setupFiles: ['web/src/test-setup.ts']` (RTL `cleanup` after each test), so the `web/src/...` filter arguments used throughout this plan resolve correctly when run from the repo root.
- `api.ts`:
```ts
export async function fetchBootstrap(scope: 'default'|'all', includeArchived: boolean): Promise<BootstrapPayload>;
export async function fetchMessages(sessionId: string, opts?: { limit?: number; offset?: number }): Promise<HistoryPage>;
export async function fetchTree(root: string, path: string, showHidden: boolean): Promise<TreeResponse>;
export async function fetchFile(root: string, path: string): Promise<FilePreviewResponse>;
export async function fetchDirs(path?: string): Promise<DirsResponse>;
export function rawFileUrl(root: string, path: string): string;
```
  All REST helpers throw `ApiError` with `status` and a readable Chinese message on non-2xx.
- `ws.ts`:
```ts
export type WsStatus = 'connecting' | 'open' | 'closed';
export interface WsClientOptions {
  url?: string; // default ws(s)://location.host/ws
  onEvent(event: ServerEvent): void;
  onStatus(status: WsStatus): void;
  createSocket?: (url: string) => WebSocket; // test injection
}
export class WsClient {
  constructor(opts: WsClientOptions);
  connect(): void;
  send(message: ClientMessage): void;   // drop when not open
  close(): void;
  get status(): WsStatus;
}
```
  Reconnect delays `[1000,2000,4000,8000,10000]`, reset after a successful open; on every reopen call `onStatus('open')` so the app can refetch.
- Store (`zustand`):
```ts
export interface AppStoreState {
  connection: WsStatus;
  sessions: SessionSummary[]; projects: ProjectGroup[];
  selectedSessionId: string | null;
  filter: { query: string; kind: 'all'|'running'|'waiting' };
  showInternal: boolean; showArchived: boolean;
  messages: Record<string, ChatItem[]>;
  history: Record<string, { offset: number; total: number; hasMore: boolean; loading: boolean }>;
  streaming: Record<string, { messageId: string; blocks: AssistantBlock[] } | null>;
  pendingPermissions: Record<string, PermissionRequest>;
  pendingQuestions: Record<string, QuestionRequest>;
  externalConfirmed: Record<string, boolean>;
  setConnection(status: WsStatus): void;
  applyBootstrap(payload: BootstrapPayload): void;
  applySessions(sessions: SessionSummary[], projects: ProjectGroup[]): void;
  applyEvent(event: ServerEvent): void;
  selectSession(id: string | null): void;
  setFilter(patch: Partial<AppStoreState['filter']>): void;
  setScope(showInternal: boolean, showArchived: boolean): void;
  setHistory(sessionId: string, page: HistoryPage): void;
  prependHistory(sessionId: string, page: HistoryPage): void;
  mergeHistory(sessionId: string, page: HistoryPage): void; // history + live items not present by id
  confirmExternal(sessionId: string): void;
}
export const useAppStore: ...; // zustand hook
```
  `applyEvent` rules:
  - `bootstrap`: replace lists + pending maps, `defaultModel/defaultPermissionMode` are informational.
  - `session_state`: upsert only known sessions (or merge when present); update status/model/permission/runtimeActive/queuedCount.
  - `user_message`/`assistant_message`/`tool_result`: append item if its `id` is not present; assistant item clears the streaming buffer for that session.
  - `stream_delta`: if buffer messageId differs, reset; append text to blockIndex/kind (blockType text/thinking).
  - `permission_request`/`question_request`: add by requestId; `permission_resolved`: delete.
  - `result`: append `TurnResultItem`, clear streaming, set the session status idle (success/interrupted) or error (others).
  - `error`: append a system note (`level:'error'`) when a sessionId exists; if code `runtime_error`, set status error.
  - `sessions_updated`: replace lists, preserve selected id.
  - `setHistory`: replace items; `prependHistory`: prepend page items and update offset/total/hasMore; `mergeHistory`: append history items, then any existing live items whose `id` is absent from both history and the existing list exactly once (used on reconnect/history refresh).
- `format.ts`: `relativeTime(timestampMs, now = Date.now())` (compares `now - timestampMs`), `formatBytes(bytes)`, `formatCost(usd)`, `formatDuration(ms)` with Chinese output (`刚刚`, `X 分钟前`, `X 小时前`, `X 天前`; `$0.0123`; `12.3s`).
- Scripts added: `"dev":"concurrently -k -n server,web -c blue,green \"npm:dev:server\" \"npm:dev:web\""`, `"dev:web":"vite --config web/vite.config.ts"`, `"build":"npm run typecheck && vite build --config web/vite.config.ts"`, `"typecheck":"tsc --noEmit -p tsconfig.json && tsc --noEmit -p web/tsconfig.json"`, `"test":"vitest run --config vitest.config.ts && vitest run --config web/vitest.config.ts"`, `"test:web":"vitest run --config web/vitest.config.ts"`.
- `web/tsconfig.json` `types` must include both `"vite/client"` and `"node"`, because `vite.config.ts` imports `node:url`.

- [ ] **Step 1: Create the web scaffold and scripts**

Add `web/index.html` (title `Claude Code 驾驶舱`), `vite.config.ts`, `web/tsconfig.json`, `web/vitest.config.ts`, `web/src/test-setup.ts`, `styles.css` with `@import "tailwindcss";` and dark tokens on `:root`, a placeholder `main.tsx`/`App.tsx` showing the three-pane skeleton, and the package scripts listed in Interfaces. Do not implement `format.ts`, `store.ts`, or `ws.ts` yet.

- [ ] **Step 2: Write the failing format tests**

With `const now = 1_000_000`, assert `relativeTime(now - 59_000, now)='刚刚'`, `relativeTime(now - 5*60_000, now)='5 分钟前'`, `relativeTime(now - 3*3600_000, now)='3 小时前'`, `formatBytes(1_048_576)='1.0 MB'`, `formatCost(0.01234)='$0.0123'`, `formatDuration(12_345)='12.3s'`.

- [ ] **Step 3: Run the test and verify it fails**

Run: `npm run test:web -- web/src/format.test.ts`
Expected: FAIL because `web/src/format.ts` does not exist.

- [ ] **Step 4: Implement `format.ts` and run the test to green**

Run: `npm run test:web -- web/src/format.test.ts`
Expected: PASS.

- [ ] **Step 5: Write the failing store and WS tests**

Store tests:
1. bootstrap fills sessions/projects/pending and connection unchanged.
2. `user_message` twice with the same id appends once.
3. `stream_delta` builds a buffer; two deltas for the same message/kind append; a different messageId resets.
4. `assistant_message` clears streaming and appends one assistant item.
5. `permission_request` then `permission_resolved` adds/removes.
6. `result` success→idle, error→error, both append `turn_result`.
7. `sessions_updated` replaces lists while preserving selected id; unknown `session_state` is ignored.
8. `prependHistory` prepends and updates hasMore/offset.
9. `mergeHistory` keeps a live-only item and does not duplicate ids present in both history and live items.

WS tests with `vi.useFakeTimers()` and an injected fake socket: connect raises `open`; close schedules a reconnect after 1s; a second close waits 2s; open resets delay; `send` before open is dropped; reopen triggers `onStatus('open')`.

- [ ] **Step 6: Run the web tests and verify they fail**

Run: `npm run test:web -- web/src/store.test.ts web/src/ws.test.ts`
Expected: FAIL because store/ws do not exist.

- [ ] **Step 7: Implement `api.ts`, `ws.ts`, and `store.ts`**

Implement per Interfaces. Keep the store free of side effects (no network/socket creation at import). `applyEvent` must be a pure switch over event type with no throws on unknown payloads. Use immutable updates and stable ids for dedupe.

- [ ] **Step 8: Run all web tests and verify they pass**

Run: `npm run test:web`
Expected: PASS.

- [ ] **Step 9: Build, lint, typecheck, commit**

Run: `npm run build && npm run lint && npm run typecheck`
Expected: pass; `web/dist/index.html` exists.
```bash
git add package.json web
git commit -m "feat: Web 前端脚手架与全局状态" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

