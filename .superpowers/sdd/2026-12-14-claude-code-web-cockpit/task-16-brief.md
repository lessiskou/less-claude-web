> **From the plan header.** Its Global Constraints bind this task. The
> rest is context for the whole plan, not work for this task: your
> requirements are the Task 16 section after the line of dashes.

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

### Task 16: Full integration tests, README, manual checklist, final hardening

**Files:**
- Create: `tests/server/app-integration.test.ts`
- Create: `README.md`
- Modify: any files required by integration failures
- Test: `tests/server/app-integration.test.ts`

**Interfaces:**
- Uses existing `createContext({ config, sdk: FakeSdkAdapter, now })`, `buildApp(context)`, `hub.addClient`, and a temp workspace directory. No test may touch the real SDK/network.
- Integration scenarios:
  1. **Bootstrap + list**: seed one interactive session in a temp cwd; boot context; two clients (`A` default, `B` all + archived) receive the correct lists; file API sees the cwd as an allowed root.
  2. **Create/prompt/stream**: `A` sends `create_session` with a client-generated UUID; fake query receives the prompt; fake emits an assistant text + result success; both clients receive `user_message`/`assistant_message`/`result`; session appears in `sessions_updated`; history endpoint returns the normalized transcript once the fake writes `messages`.
  3. **Permission round trip**: fake invokes the runtime `canUseTool` for Bash; both clients receive `permission_request`; `A` answers allow; both receive `permission_resolved`; the fake promise resolves allow; `B`’s later answer produces no second event.
  4. **Reconnect while pending**: remove `A`, add `C`; C’s bootstrap contains the pending permission; `subscribe` replays it; C can answer.
  5. **Interrupt with queue**: start a query, queue a second prompt, send `interrupt`; assert fake input received exactly one prompt, the fake interrupt was called, `permission.cancelForSession` happened, and the fake’s `error_during_execution` result yields `interrupted`+idle and no second prompt.
  6. **Handoff**: while running, `release_session` yields targeted `handoff_blocked`; after faking a success result (idle), release succeeds and `runtimeActive:false`.
  7. **File API**: tree hides `node_modules`; preview text; traversal outside cwd → 403; raw image response has `image/png`.
  8. **Refresh scope**: `refresh_sessions` from B updates only B’s personalized list.
  9. **History pagination**: with >200 normalized messages, default returns the latest 200 and `hasMore:true`.

- [ ] **Step 1: Write the failing integration test**

Follow the scenario list. Build a fake runtime that can be driven from the test: the fake `query` handle must let the test push assistant/user/system/result messages and request permissions. Reuse `tests/helpers/fake-sdk.ts`; extend it if needed before writing the test (that extension is part of this task).

- [ ] **Step 2: Run the integration test and verify it fails**

Run: `npm test -- tests/server/app-integration.test.ts`
Expected: FAIL for wiring gaps (not because the SDK/network is touched).

- [ ] **Step 3: Fix the wiring gaps the integration test exposes**

Common expected gaps: websocket event broadcasts on queued prompts, release state events, session list refresh after create, per-client scope, pending snapshot on reconnect, and history route unknown-session handling. Fix in the owning service, not by weakening assertions. Re-run the focused test after each fix.

- [ ] **Step 4: Run the integration test and verify it passes**

Run: `npm test -- tests/server/app-integration.test.ts`
Expected: PASS.

- [ ] **Step 5: Write `README.md`**

Include: purpose; requirements (Windows 11, Node >=22.12, local proxy auth in `~/.claude/settings.json`); install; `npm run dev` (open `http://127.0.0.1:5173`); `npm run build && npm start` (open `http://127.0.0.1:3000`, `PORT` override); scripts table; architecture in 5 bullets; security model (loopback only, no auth); known limitations (SDK sessions are not in the terminal `/resume` picker and must be resumed with `claude --resume <id>`; simultaneous web/terminal writes can lose transcript messages; terminal→web resume is undetectable; no file edits/watchers; server restart loses in-flight turns); manual checklist below; pointer to spec and plan.

- [ ] **Step 6: Run the automated merge gate**

Run: `npm run lint && npm run typecheck && npm test && npm run build`
Expected: all pass, no unhandled rejections or open handles warnings.

- [ ] **Step 7: Run the manual end-to-end checklist**

Start the local proxy if needed, then `npm run dev` and open `http://127.0.0.1:5173` (or `npm run build && npm start` and `http://127.0.0.1:3000`). Check, in order:
1. New session in `less-claude-web`: prompt “列出当前目录文件”；tool card appears; permission card can 允许一次; streaming text continues.
2. Deny a Bash request with a reason; Claude’s next response reflects the denial.
3. Send a second prompt while the first turn runs; it shows 已排队 and runs after the result.
4. Click Stop with a queued prompt; the turn shows 已打断, status idle, queue cleared, no queued prompt executes.
5. Open a second session in another project; both statuses are visible; switching streams correctly.
6. Reload the page mid-run: history loads, live updates resume, a pending permission card reappears.
7. Close the page >30s while a session is idle: reopening shows it idle; a running session keeps running.
8. Terminal handoff: idle session → copy `claude --resume <id>` and run it in a terminal; the conversation continues. A running session refuses handoff.
9. External session: create one in a terminal, open it in the web, send a message after the one-time warning; the session continues.
10. File panel: expand folders, preview Ts/Markdown/image files, toggle hidden files, verify the refresh button.
11. Stop the local proxy (port 3425) and send a message: an error card appears with the self-check hint; restart the proxy and retry.
12. Notifications: unfocus the window, trigger a permission in another session; a browser notification and `(n) 待审批` title appear (after enabling notifications).
13. Port conflict: run a second server on the same port; it prints the friendly port-in-use message and exits.

Record any failure in the plan’s final commit message and fix it before claiming completion.

- [ ] **Step 8: Final commit**

```bash
git add -A README.md tests server web shared package.json package-lock.json
git commit -m "test: 补齐全链路集成测试与使用文档" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

