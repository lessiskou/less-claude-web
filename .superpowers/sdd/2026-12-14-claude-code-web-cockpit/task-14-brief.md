> **From the plan header.** Its Global Constraints bind this task. The
> rest is context for the whole plan, not work for this task: your
> requirements are the Task 14 section after the line of dashes.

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

### Task 14: Permission cards, question cards, and notifications

**Files:**
- Create: `web/src/components/PermissionCard.tsx`, `web/src/components/QuestionCard.tsx`, `web/src/components/PendingRequests.tsx`, `web/src/components/useNotifications.ts`
- Modify: `web/src/App.tsx`, `web/src/components/Sidebar.tsx` (notification toggle)
- Test: `web/src/components/PermissionCard.test.tsx`, `web/src/components/QuestionCard.test.tsx`, `web/src/components/useNotifications.test.ts`

**Interfaces:**
- `PermissionCard` props: `{ request: PermissionRequest; onRespond(decision: PermissionDecision): void }`. Shows tool name/title, detail (Bash command, edit old/new side by side, write preview with truncation note, read path, plan text, generic JSON), decision reason/blocked path if present, and buttons `允许一次`, `本会话允许` (only when `canAllowForSession`), `拒绝` with an optional reason input. Never render tool input as HTML.
- `QuestionCard` props: `{ request: QuestionRequest; onSubmit(answers: Record<string,string>): void }`. Renders each question with header chip, single-select radio or multi-select checkboxes, an “其他” free-text row per question (its text becomes the answer value for that question), and an answer summary. Enforce an answer for every question before submit; multi-select answers join with `, ` exactly as the SDK expects. No separate freeform response field is sent; the SDK’s auto-provided “其他” choice is represented by the per-question text row.
- `PendingRequests` props: `{ sessionId: string; permissions: PermissionRequest[]; questions: QuestionRequest[]; onPermission(...); onQuestion(...) }`. Stacks cards above the composer for the selected session.
- `useNotifications`:
```ts
export function shouldNotify(documentHidden: boolean, permission: NotificationPermission, notified: boolean): boolean;
export function usePermissionNotifications(input: {
  permissions: PermissionRequest[]; questions: QuestionRequest[];
  selectedSessionId: string | null;
  titleOf(sessionId: string): string;
  onSelectSession(sessionId: string): void;
}): void;
```
  When any request is pending and the document is hidden, show one browser `Notification` per requestId if permission is granted (body names the session/tool); clicking focuses the window and selects that session. Update `document.title` to `(<count> 待审批) Claude Code 驾驶舱` while any pending request exists. No auto request for permission: the sidebar exposes `开启审批通知`; clicking calls `Notification.requestPermission()` and updates the button label.
- App wiring: gather pending requests for the selected session, render `PendingRequests` after the message list before the composer; send `permission_response` / `question_answer`; call the notifications hook at app level; Sidebar gets `notificationsEnabled` + `onEnableNotifications`.

- [ ] **Step 1: Write the failing PermissionCard tests**

Render a bash request with `canAllowForSession:true`. Assert the command text; `允许一次` calls `onRespond({decision:'allow'})`; `本会话允许` calls `allow_session`; typing a denial reason and clicking `拒绝` passes it, while blank denial passes no message; a request with `canAllowForSession:false` hides the session button; an edit request shows old/new text.

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm run test:web -- web/src/components/PermissionCard.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement `PermissionCard.tsx` and `PendingRequests.tsx`**

Invoke `frontend-design` skill first. Use text nodes for all tool-provided strings; no `dangerouslySetInnerHTML`. Denial reason input can be revealed inline; submit button remains enabled with an empty reason (default server message applies).

- [ ] **Step 4: Run the PermissionCard tests and verify they pass**

Run: `npm run test:web -- web/src/components/PermissionCard.test.tsx`
Expected: PASS.

- [ ] **Step 5: Write the failing QuestionCard tests**

Two questions, one single-select and one multi-select. Assert submit is disabled until both answered; selecting labels updates the answers map; multi-select joins with `, `; the “其他” text input can supply a custom answer value for a question; onSubmit receives only the answers map and fires once.

- [ ] **Step 6: Run the test and verify it fails**

Run: `npm run test:web -- web/src/components/QuestionCard.test.tsx`
Expected: FAIL.

- [ ] **Step 7: Implement `QuestionCard.tsx`**

Follow the SDK shape: `answers` keyed by the full question text; multi-select comma-separated. Keep question/option text as plain strings. Do not add a freeform response to the answer payload.

- [ ] **Step 8: Run the QuestionCard tests and verify they pass**

Run: `npm run test:web -- web/src/components/QuestionCard.test.tsx`
Expected: PASS.

- [ ] **Step 9: Implement notifications and wire into App/Sidebar**

Add the pure `shouldNotify` test: hidden + granted + not notified → true; visible → false; denied → false; already notified → false. Use one notification per requestId via a `useRef` set; do not spam on every render. Sidebar notification button states: `开启审批通知` → `通知已开启` / `通知被浏览器拒绝`.

- [ ] **Step 10: Run all web tests, build, lint, typecheck, commit**

Run: `npm run test:web && npm run build && npm run lint && npm run typecheck`
Expected: pass.
```bash
git add web/src/components/PermissionCard.tsx web/src/components/QuestionCard.tsx web/src/components/PendingRequests.tsx web/src/components/useNotifications.ts web/src/components/PermissionCard.test.tsx web/src/components/QuestionCard.test.tsx web/src/components/useNotifications.test.ts web/src/components/Sidebar.tsx web/src/App.tsx
git commit -m "feat: 权限卡片、提问卡片与通知" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

