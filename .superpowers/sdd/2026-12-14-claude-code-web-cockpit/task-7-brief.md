> **From the plan header.** Its Global Constraints bind this task. The
> rest is context for the whole plan, not work for this task: your
> requirements are the Task 7 section after the line of dashes.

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

### Task 7: PermissionBroker — permission cards, questions, no-client persistence

**Files:**
- Create: `server/permissions.ts`
- Test: `tests/server/permissions.test.ts`

**Interfaces:**
- Produces:
```ts
export class PermissionBroker implements PermissionsPort {
  constructor(deps: { emit: (event: ServerEvent) => void; now?: () => number });
  handleToolPermission(params: ToolPermissionParams): Promise<PermissionResult | null>;
  cancelForSession(sessionId: string): void;
  resolvePermission(input: { sessionId: string; requestId: string; decision: PermissionDecision }): boolean;
  resolveQuestion(input: { sessionId: string; requestId: string; answers: Record<string, string> }): boolean;
  getPendingPermissions(): PermissionRequest[];
  getPendingQuestions(): QuestionRequest[];
}
```
- Behavior:
  - Non-question tool: derive detail, create `PermissionRequest` with `canAllowForSession = (suggestions?.length ?? 0) > 0`, emit `permission_request`, and return a promise resolved by the first matching response.
  - `AskUserQuestion`: parse questions; on invalid input return `{ behavior:'deny', message:'无法解析问题请求。' }` and emit no card. Valid input emits `question_request` and resolves with `{ behavior:'allow', updatedInput: { questions: originalQuestions, answers } }`; the resolution broadcasts `permission_resolved` outcome `allow` so other clients close the card.
  - Answers: `allow` → `{behavior:'allow'}`; `allow_session` → `{behavior:'allow', updatedPermissions:suggestions}` (falls back to allow if no suggestions); `deny` → `{behavior:'deny', message: decision.message?.trim() || '用户拒绝了此操作。'}`.
  - First resolution wins; a second `resolvePermission` returns `false` and emits nothing. Duplicate `requestId` handling is idempotent (return the existing promise instead of creating a second card).
  - `signal.aborted` while pending: remove the entry, emit `permission_resolved` outcome `cancelled`, resolve the promise with `null`.
  - `cancelForSession`: cancel every pending permission/question of that session, broadcast `permission_resolved` for each, resolve questions with `null` (runtime treats turn as interrupted).
  - `permission_resolved` carries `outcome` from `PermissionOutcome`.

- [ ] **Step 1: Write the failing broker tests**

Required cases:
1. Bash request emits `permission_request` with `detail.kind='bash'`, `command`, `canAllowForSession:false`; `resolvePermission allow` resolves `{behavior:'allow'}` and broadcasts `permission_resolved` outcome `allow`.
2. Deny with reason and blank reason (`用户拒绝了此操作。`).
3. `allow_session` with suggestions returns `updatedPermissions`; without suggestions returns plain allow.
4. Two calls to resolve the same request: second returns false, only one resolved event.
5. AskUserQuestion: valid 2-question input emits `question_request` with normalized options; answering resolves `updatedInput.questions` + `answers` and broadcasts `permission_resolved` outcome `allow`; multi-select answer string comma-separated passes through unchanged.
6. Invalid question input denies with the message and emits no card.
7. No client involvement: call has no client parameter at all; pending remains in `getPendingPermissions()` and the promise is unsettled until resolve (use a `Promise.race` tick check).
8. AbortSignal cancels a pending permission: resolved null, removed from pending, `cancelled` broadcast.
9. `cancelForSession` cancels multiple permissions and questions for one session only.
10. Duplicate `requestId`: two simultaneous `handleToolPermission` calls create one pending entry and one card; one resolve settles both promises.

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm test -- tests/server/permissions.test.ts`
Expected: FAIL because `server/permissions.ts` does not exist.

- [ ] **Step 3: Implement `server/permissions.ts`**

Store pending entries in a map keyed `${sessionId}:${requestId}` with `{kind:'permission'|'question', dto, resolve, suggestions, signalCleanup}`. Callback listeners must be removed on resolution/cancel to avoid leaks. Never auto-resolve when no client is connected.

- [ ] **Step 4: Run the test and verify it passes**

Run: `npm test -- tests/server/permissions.test.ts`
Expected: PASS.

- [ ] **Step 5: Lint, typecheck, commit**

Run: `npm run lint && npm run typecheck`
Expected: pass.
```bash
git add server/permissions.ts tests/server/permissions.test.ts
git commit -m "feat: 权限与提问代理" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

