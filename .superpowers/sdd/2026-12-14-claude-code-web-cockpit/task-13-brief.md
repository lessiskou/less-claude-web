> **From the plan header.** Its Global Constraints bind this task. The
> rest is context for the whole plan, not work for this task: your
> requirements are the Task 13 section after the line of dashes.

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

### Task 13: Conversation UI — header, message stream, tool cards, composer

**Files:**
- Create: `web/src/components/SessionHeader.tsx`, `web/src/components/MessageList.tsx`, `web/src/components/ToolCard.tsx`, `web/src/components/Composer.tsx`
- Modify: `web/src/App.tsx`
- Test: `web/src/components/SessionHeader.test.tsx`, `web/src/components/MessageList.test.tsx`, `web/src/components/Composer.test.tsx`

**Interfaces:**
- `SessionHeader` props:
```ts
export interface SessionHeaderProps {
  session: SessionSummary;
  onSetModel(model: string | null): void;
  onSetPermissionMode(mode: PermissionMode): void;
  onReleaseForHandoff(): void; // sends release_session when a runtime is active
}
```
  Shows title, cwd, source chip, status text, session id with a copy button, model select (`CLI 默认/fable/opus/sonnet/haiku` + a free-text custom entry), permission mode select with Chinese descriptions, and “在终端恢复”.
  Handoff rules: if `status==='running'||'waiting_permission'`, show blocking text (`先打断或处理审批后再交接`); otherwise show a confirmation dialog warning that simultaneous web/terminal writes can lose messages, with the command `claude --resume <sessionId>` and a copy button. If `runtimeActive`, send release first and only show the command once a subsequent `session_state` has `runtimeActive:false` (prop `onReleaseForHandoff`; the header watches its `session.runtimeActive` prop).
  Model/permission display: when `session.model` is absent show `CLI 默认`; when `session.permissionMode` is absent (external session not yet managed) show `未选择（首次发送按默认询问）`.
  Permission mode `bypassPermissions`: require a confirmation checkbox `我明白这会跳过全部权限检查` before sending; the header shows a persistent red banner while the session mode is bypass. Disable the bypass option while `!session.runtimeActive` and show `发送一条消息后可在运行时中开启 bypass`; starting a new session directly in bypass remains available in the new-session dialog.
- `MessageList` props:
```ts
export interface MessageListProps {
  sessionId: string; items: ChatItem[];
  streaming: { messageId: string; blocks: AssistantBlock[] } | null;
  loadingEarlier: boolean; hasMore: boolean;
  onLoadEarlier(): void;
}
```
  Renders user bubbles; assistant text via `react-markdown` + `remark-gfm`; thinking blocks in a collapsed `<details>`; tool_use blocks as `ToolCard`s; tool results are paired by `toolUseId` into the matching card (unmatched results render as a small “工具结果” card); system notes styled by level; turn results as a muted footer (`耗时 / 费用 / 轮次`), with “已打断” for interrupted. Auto-scroll to bottom only when the user is within 80px of the bottom. “加载更早” button at the top when `hasMore`.
- `ToolCard` props: `block: Extract<AssistantBlock,{type:'tool_use'}>`, `result?: ToolResultItem`; header shows tool name + a one-line summary (Bash command, Edit/Write/Read path, generic name), status badge (运行中/完成/出错), expandable input JSON and result text; result content truncated note when `truncated`.
- `Composer` props:
```ts
export interface ComposerProps {
  session: SessionSummary | null;
  disabled: boolean;
  queuedCount: number;
  externalConfirmed: boolean;
  generateId?: () => string; // defaults crypto.randomUUID; injected in tests
  onSend(text: string, clientMessageId: string): void;
  onInterrupt(): void;
  onExternalConfirm(): void; // marks the external session warning as accepted
}
```
  Textarea auto-grow; Enter sends, Shift+Enter newlines; ignore Enter while an IME is composing (`event.nativeEvent.isComposing`, important for Chinese input); while running/waiting, send shows `已排队` styling and the hint `当前回合结束后发送`; Stop button visible during running/waiting; empty/whitespace sends ignored. When `session.status==='error'`, show an error banner with a `恢复会话` button that focuses the textarea and explains that a new message will recreate the runtime with `resume` (it must not auto-send). For `source:'external'` and not `externalConfirmed`, the first send opens a warning dialog: “该会话可能仍在终端运行，同时续写可能导致记录丢消息。” Confirm calls `onExternalConfirm()` and then sends; cancel sends nothing.
- App wiring: selected session header kicker, message list, pending cards (Task 14 slot), composer; selecting loads messages; scroll/queue state from store; `set_model`/`set_permission_mode`/`interrupt`/`prompt` sent over WS.

- [ ] **Step 1: Write the failing MessageList tests**

Assert: renders assistant markdown (bold text), hidden thinking content not visible until the summary is toggled, a tool card pairs with its result (command visible, result appears after expanding), unmatched tool result renders, system error note visible, turn result footer shows cost/duration, “加载更早” invokes callback when `hasMore`.

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm run test:web -- web/src/components/MessageList.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement `MessageList.tsx` and `ToolCard.tsx`**

Invoke `frontend-design` skill first. Keep the renderer defensive: unknown/malformed item payloads render nothing rather than throwing. Markdown links open in a new tab with `rel="noopener noreferrer"`.

- [ ] **Step 4: Run the MessageList tests and verify they pass**

Run: `npm run test:web -- web/src/components/MessageList.test.tsx`
Expected: PASS.

- [ ] **Step 5: Write the failing Composer tests**

Assert: Enter sends trimmed text with a UUID clientMessageId; Shift+Enter does not send; an Enter with `isComposing:true` does not send; whitespace does not send; running state shows the queue hint and Stop sends interrupt; error status shows the 恢复会话 banner and clicking it focuses the textarea without sending; external first send shows the warning and only confirm calls `onExternalConfirm` plus `onSend`, while cancel calls neither.

- [ ] **Step 6: Run the test and verify it fails**

Run: `npm run test:web -- web/src/components/Composer.test.tsx`
Expected: FAIL.

- [ ] **Step 7: Implement `Composer.tsx`**

Use `crypto.randomUUID()` via the optional `generateId` prop (default `crypto.randomUUID`) so tests can assert a deterministic id. Keep text state local; clear on send. Do not auto-send queued text.

- [ ] **Step 8: Write the failing SessionHeader tests**

Assert: copy session id uses `navigator.clipboard.writeText`; running/waiting blocks handoff with the warning; idle shows the terminal command and requires the release flow when `runtimeActive`; bypass mode requires checkbox confirmation and shows a red banner afterward; selecting a non-bypass mode sends it immediately; with `runtimeActive:false`, the bypass option is disabled and no bypass mode is sent.

- [ ] **Step 9: Implement `SessionHeader.tsx` and wire the conversation in `App.tsx`**

Use a small modal component for handoff/bypass confirmations. On selecting a session, `App` calls `fetchMessages` and `mergeHistory` (so live events that arrived during the fetch survive); on reconnect, refetch history for the selected session, call `mergeHistory` again, and re-send `subscribe` because the new socket has no server-side subscription. Send `subscribe` after selection. Load earlier uses the current `history.offset - HISTORY_PAGE_SIZE` and calls `prependHistory`.

- [ ] **Step 10: Run all component tests, build, lint, typecheck, commit**

Run: `npm run test:web && npm run build && npm run lint && npm run typecheck`
Expected: pass.
```bash
git add web/src/components/SessionHeader.tsx web/src/components/MessageList.tsx web/src/components/ToolCard.tsx web/src/components/Composer.tsx web/src/components/SessionHeader.test.tsx web/src/components/MessageList.test.tsx web/src/components/Composer.test.tsx web/src/App.tsx
git commit -m "feat: 对话区、流式消息与输入队列" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

