> **From the plan header.** Its Global Constraints bind this task. The
> rest is context for the whole plan, not work for this task: your
> requirements are the Task 15 section after the line of dashes.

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

### Task 15: File panel — lazy tree and preview

**Files:**
- Create: `web/src/components/FilePanel.tsx`, `web/src/components/FileTree.tsx`, `web/src/components/FilePreview.tsx`
- Modify: `web/src/App.tsx`
- Test: `web/src/components/FileTree.test.tsx`, `web/src/components/FilePreview.test.tsx`

**Interfaces:**
- `FilePanel` props: `{ cwd: string | null; loadTree(root,path,showHidden): Promise<TreeResponse>; loadFile(root,path): Promise<FilePreviewResponse>; rawUrl(root,path): string }`. Collapsible panel; refresh button; hidden-files toggle (`显示隐藏文件`); renders `FileTree` + `FilePreview`.
- `FileTree` props: `{ root: string; loadTree; onOpenFile(path: string): void; showHidden: boolean; onToggleHidden(): void; refreshKey: number }`. Lazy: initial root entries; expanding a dir loads its children once (cached per `path + showHidden + refreshKey`); collapse; selected file highlight; directories first from the server. No watcher. The FilePanel increments `refreshKey` when hidden-files toggles or the user refreshes, so cached children are discarded.
- `FilePreview` props: `{ root: string; path: string; loadFile; rawUrl; highlight?: (code:string, language?:string) => Promise<string>; onClose(): void }`. Text: line numbers + highlighted HTML (injected `highlight`; default Shiki with `github-dark`, skip highlighting for >200 KB or unknown language and show plain monospace). Markdown: rendered preview with a `看源码` / `看预览` toggle. Image: `<img src={rawUrl}>` with alt = filename. Binary: size/mime + `无法预览`. Truncated: notice `文件超过 1 MB，仅显示前 1 MB`.
- App wiring: right panel follows the selected session’s cwd; if no session selected, show `选择一个会话以查看项目文件`. Switching sessions resets tree/preview. Pass `fetchTree`/`fetchFile`/`rawFileUrl` adapters. Manual refresh increments `refreshKey`.

- [ ] **Step 1: Write the failing FileTree tests**

With a fake `loadTree`, assert root entries render; clicking a folder calls `loadTree(root, folderPath, showHidden)` and renders children; clicking a file calls `onOpenFile`; toggling hidden calls `onToggleHidden`; refreshKey reloads the root (and clears cached children).

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm run test:web -- web/src/components/FileTree.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement `FileTree.tsx` and `FilePanel.tsx`**

Invoke `frontend-design` skill first. Keep tree state local; cache children in a `Map` keyed by absolute path. Render loading/error text inline in Chinese.

- [ ] **Step 4: Run the FileTree tests and verify they pass**

Run: `npm run test:web -- web/src/components/FileTree.test.tsx`
Expected: PASS.

- [ ] **Step 5: Write the failing FilePreview tests**

With injected `loadFile`/`highlight`: text file renders injected highlighted HTML plus line numbers; truncated text shows the notice; markdown shows rendered preview and toggles to source; image renders `<img>` with the injected raw URL; binary shows size/mime and no image.

- [ ] **Step 6: Run the test and verify it fails**

Run: `npm run test:web -- web/src/components/FilePreview.test.tsx`
Expected: FAIL.

- [ ] **Step 7: Implement `FilePreview.tsx`**

Default highlighter: lazy singleton `createHighlighter({ themes:['github-dark'], langs:[] })` and load a language with `loadLanguage` on demand; catch failures and fall back to plain text. Escape/avoid untrusted HTML: Shiki output is generated from code; for the injected fallback ensure it is also sanitized text or explicitly trusted in tests.

- [ ] **Step 8: Wire `FilePanel` into `App.tsx`, run all web tests/build/lint/typecheck**

Run: `npm run test:web && npm run build && npm run lint && npm run typecheck`
Expected: pass.

- [ ] **Step 9: Commit**

```bash
git add web/src/components/FilePanel.tsx web/src/components/FileTree.tsx web/src/components/FilePreview.tsx web/src/components/FileTree.test.tsx web/src/components/FilePreview.test.tsx web/src/App.tsx
git commit -m "feat: 文件树与文件预览" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

