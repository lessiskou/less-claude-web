> **From the plan header.** Its Global Constraints bind this task. The
> rest is context for the whole plan, not work for this task: your
> requirements are the Task 12 section after the line of dashes.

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

### Task 12: Sidebar, new-session dialog, empty state

**Files:**
- Create: `web/src/components/Sidebar.tsx`, `web/src/components/NewSessionDialog.tsx`, `web/src/components/EmptyState.tsx`
- Modify: `web/src/App.tsx`
- Test: `web/src/components/Sidebar.test.tsx`, `web/src/components/NewSessionDialog.test.tsx`, `web/src/components/EmptyState.test.tsx`

**Interfaces:**
- `Sidebar` props:
```ts
export interface SidebarProps {
  sessions: SessionSummary[]; projects: ProjectGroup[];
  selectedSessionId: string | null;
  filter: AppStoreState['filter'];
  showInternal: boolean; showArchived: boolean;
  waitingCount: number;
  notificationsEnabled: boolean;
  onSelect(sessionId: string): void;
  onNewSession(): void;
  onRefreshSessions(): void; // sends refresh_sessions with the current scope
  onFilterChange(patch: Partial<AppStoreState['filter']>): void;
  onScopeChange(showInternal: boolean, showArchived: boolean): void;
  onEnableNotifications(): void;
}
```
  Layout: search field, “新建会话” button, a 刷新 button, filter chips `全部 / 运行中 / 等待审批`, scope toggles `显示内部会话` and `显示已归档`, project groups with a chevron (collapse) and count; clicking a project name selects its most recent session. Rows show status dot (绿=running, 琥珀=waiting_permission, 灰=idle, 红=error, 空心=external), source chip (`网页`/`外部`/`内部`), title, branch, relative time, queued badge. Empty list message `没有匹配的会话`.
- `NewSessionDialog` props:
```ts
export interface CreateSessionInput {
  sessionId: string; clientMessageId: string; cwd: string; prompt: string;
  model?: string; permissionMode?: PermissionMode;
}
export interface NewSessionDialogProps {
  open: boolean;
  browseDirs: (path?: string) => Promise<DirsResponse>; // injected for tests
  generateId?: () => string;                            // defaults crypto.randomUUID
  onCreate(input: CreateSessionInput): void;
  onClose(): void;
}
```
  Contains: path text field + 前往 button, parent (`..`) button, directory list, current path display; prompt textarea; model select with `CLI 默认 / fable / opus / sonnet / haiku` and a free-text “其他模型” input; permission mode select with the six Chinese descriptions; selecting `bypassPermissions` reveals a red warning and a required checkbox `我明白风险，仅本会话生效` before creation. Disable create until cwd + prompt + bypass confirmation are satisfied. Generate a UUID session id and a separate UUID clientMessageId.
- `EmptyState` props: `sessions`, `onSelect`, `onNewSession`; shows running/waiting counts, up to 5 recent sessions, and a quick new button.

- [ ] **Step 1: Write the failing Sidebar and EmptyState tests**

Seed sessions in two projects with different statuses/sources. Assert: search filters by title/cwd/branch; `运行中` shows only running; `等待审批` shows only waiting; clicking a row calls `onSelect`; source chips render; scope toggles call `onScopeChange`; the 刷新 button calls `onRefreshSessions`; waiting count visible. EmptyState: running/waiting counts, up to five recent rows, row click calls `onSelect`, quick new calls `onNewSession`. Use RTL `render`, `screen`, `userEvent`.

- [ ] **Step 2: Run the tests and verify they fail**

Run: `npm run test:web -- web/src/components/Sidebar.test.tsx web/src/components/EmptyState.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement `Sidebar.tsx` and `EmptyState.tsx`**

Invoke the `frontend-design` skill before styling. Keep filtering and grouping pure and exported (`filterSessions`, `groupProjects`) so the tests pin them without brittle DOM details where possible.

- [ ] **Step 4: Run the Sidebar and EmptyState tests and verify they pass**

Run: `npm run test:web -- web/src/components/Sidebar.test.tsx web/src/components/EmptyState.test.tsx`
Expected: PASS.

- [ ] **Step 5: Write the failing NewSessionDialog tests**

With a fake `browseDirs` returning two dirs, assert: clicking a directory then typing a prompt produces `onCreate` with that cwd, trimmed prompt, a UUID sessionId, a distinct clientMessageId, and no model by default; selecting a model includes it; selecting `bypassPermissions` keeps Create disabled until the checkbox is checked; `onClose` fires on cancel. Use an injected deterministic `generateId` sequence.

- [ ] **Step 6: Run the test and verify it fails**

Run: `npm run test:web -- web/src/components/NewSessionDialog.test.tsx`
Expected: FAIL.

- [ ] **Step 7: Implement `NewSessionDialog.tsx`**

Do not call network directly; use the injected `browseDirs`. Handle directory load errors with inline Chinese text, not a throw. `crypto.randomUUID()` default may be unavailable in tests without a secure context, which is why the prop exists.

- [ ] **Step 8: Run the NewSessionDialog and EmptyState tests and verify they pass**

Run: `npm run test:web -- web/src/components/NewSessionDialog.test.tsx web/src/components/EmptyState.test.tsx`
Expected: PASS.

- [ ] **Step 9: Wire `App.tsx` to the sidebar/dialog/empty state and build**

`App.tsx` wires the store, WS client, API, sidebar, dialog, and empty state; creating a session optimistically inserts a `SessionSummary` (title = first 40 chars of prompt, source web, status running, runtimeActive true), selects it, sends `create_session`, and closes the dialog. Scope changes update the store, persist to `localStorage` (`lcw.scope`), and send `refresh_sessions`. The sidebar’s 刷新 button sends `refresh_sessions` with the current scope. On every WS open (including reconnect), re-fetch bootstrap/messages for the selected session and send `subscribe` for it; a new socket is a server-side client with no subscription yet. Run `npm run build && npm run lint && npm run typecheck`.
Expected: pass.

- [ ] **Step 10: Commit**

```bash
git add web/src/components/Sidebar.tsx web/src/components/NewSessionDialog.tsx web/src/components/EmptyState.tsx web/src/components/Sidebar.test.tsx web/src/components/NewSessionDialog.test.tsx web/src/components/EmptyState.test.tsx web/src/App.tsx
git commit -m "feat: 侧栏、新建会话与空状态" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

