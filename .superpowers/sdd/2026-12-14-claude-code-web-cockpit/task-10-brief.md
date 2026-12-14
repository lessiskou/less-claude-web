> **From the plan header.** Its Global Constraints bind this task. The
> rest is context for the whole plan, not work for this task: your
> requirements are the Task 10 section after the line of dashes.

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

### Task 10: Read-only filesystem service and routes (path safety first)

**Files:**
- Create: `server/fs-service.ts`, `server/routes/fs-routes.ts`
- Modify: `server/context.ts`, `server/app.ts`
- Test: `tests/server/fs-service.test.ts`, `tests/server/fs-routes.test.ts`

**Interfaces:**
- Produces:
```ts
export class FsError extends Error { constructor(statusCode: number, message: string); statusCode: number }
export interface FsServiceDeps {
  allowedRoots: () => string[];   // recomputed per request
  homeDir: string;
}
export class FsService {
  constructor(deps: FsServiceDeps);
  listDirs(input?: { path?: string }): Promise<DirsResponse>; // arbitrary existing directory, dirs only
  listTree(input: { root: string; path?: string; showHidden?: boolean }): Promise<TreeResponse>;
  readFile(input: { root: string; path: string }): Promise<FilePreviewResponse>;
  getRawFile(input: { root: string; path: string }): Promise<{ absolutePath: string; mime: string; size: number }>;
}
```
- Safety algorithm (must be tested):
  1. Reject a `root` not in the allowed set after resolving and comparing case-insensitively on Windows; compare realpaths too.
  2. Resolve the requested path (absolute or relative to root) with `path.resolve`; reject anything whose normalized path is outside the root.
  3. `realpath` the root and target; reject targets whose real path is outside the real root (this blocks junctions/symlinks).
  4. Missing targets → 404; non-directory tree target → 400; invalid input → 400; outside root → 403.
- `listTree`: immediate children only, sorted directories first then names; `kind` from `Dirent` (`dir`/`file`/`symlink`); hide entries starting with `.` and heavy dirs `node_modules`, `dist`, `build`, `coverage` unless `showHidden`.
- `readFile`: cap text at `TEXT_PREVIEW_LIMIT_BYTES` (read up to limit+1; `truncated = stat.size > limit`); detect binary by NUL byte in the first 8192 bytes; images by extension (png/jpg/jpeg/gif/webp/svg) return `{kind:'image'}`; other binaries return `{kind:'binary', message:'无法预览二进制文件'}`; text returns `language` from an extension map (`ts/tsx/js/jsx/json/md/css/html/py/go/rs/java/sh` etc.).
- Routes:
  - `GET /api/fs/tree?root=<absolute>&path=<rel-or-abs>&showHidden=0|1` → `TreeResponse`.
  - `GET /api/fs/file?root=&path=` → `FilePreviewResponse`; `raw=1` streams the file with `Content-Type` from extension, `Content-Length`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`.
  - `GET /api/fs/dirs?path=` → `DirsResponse`; no path uses `homeDir`; parent is `null` at a filesystem root.
  - `FsError` maps to its status code with `{error: message}`; unknown errors → 500 `{error:'fs_error'}`.

- [ ] **Step 1: Write the failing filesystem safety tests**

Create temp roots with `vitest` lifecycle cleanup. Required cases:
1. `listTree` hides dotfiles and `node_modules` by default; `showHidden:true` reveals them; directories sort first.
2. `../outside`, an absolute outside path, and a sibling prefix (`root2` sharing `root` as a string prefix) are rejected 403.
3. A Windows directory junction inside the root pointing outside is rejected 403 (create with `fs.symlink(outside, path.join(root,'escape'), 'junction')`; `it.skip` only if the OS returns `EPERM`).
4. A root supplied with different Windows casing is accepted (skip the casing assertion on non-win32).
5. Text read returns content/language; a file just over 1 MB returns `truncated:true` with content length at most the limit; NUL bytes return `binary`; a `.png` returns `image`; `getRawFile` returns the right mime/size.
6. `listDirs` returns parent and child dirs only, with `parent:null` at a drive root.
7. `raw` route streams bytes and sets `Content-Type`; `tree`/`file` reject unapproved roots and traversal; invalid query → 400; unknown root → 403.

- [ ] **Step 2: Run the tests and verify they fail**

Run: `npm test -- tests/server/fs-service.test.ts tests/server/fs-routes.test.ts`
Expected: FAIL because the service/routes do not exist.

- [ ] **Step 3: Implement `server/fs-service.ts`**

Implement the safety algorithm in one exported helper `resolveWithinRoot(root, requested)` so tests can pin it directly. Use `fs/promises` (`realpath`, `stat`, `readdir`, `open/read`). On Windows, compare with `.toLowerCase()`. Never trust `path.relative` alone; combine lexical containment, realpath containment, and the root allowlist.

- [ ] **Step 4: Run the service tests and verify they pass**

Run: `npm test -- tests/server/fs-service.test.ts`
Expected: PASS.

- [ ] **Step 5: Implement `server/routes/fs-routes.ts` and wire it into context/app**

Add `fs: FsService` to `AppContext`; `FsServiceDeps.allowedRoots` returns `catalog.allowedRoots()` + `manager.getActiveCwds()` deduped. Register the routes in `buildApp`.

- [ ] **Step 6: Run both tests and verify they pass**

Run: `npm test -- tests/server/fs-service.test.ts tests/server/fs-routes.test.ts`
Expected: PASS.

- [ ] **Step 7: Lint, typecheck, commit**

Run: `npm run lint && npm run typecheck && npm test`
Expected: pass.
```bash
git add server/fs-service.ts server/routes/fs-routes.ts server/context.ts server/app.ts tests/server/fs-service.test.ts tests/server/fs-routes.test.ts
git commit -m "feat: 只读文件浏览服务与接口" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

