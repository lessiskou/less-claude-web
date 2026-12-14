> **From the plan header.** Its Global Constraints bind this task. The
> rest is context for the whole plan, not work for this task: your
> requirements are the Task 4 section after the line of dashes.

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

### Task 4: Session catalog and paginated history service

**Files:**
- Create: `server/session-catalog.ts`, `server/history-service.ts`
- Test: `tests/server/session-catalog.test.ts`, `tests/server/history-service.test.ts`

**Interfaces:**
- Produces:
```ts
export interface RuntimeSessionLite {
  sessionId: string; cwd: string; status: ManagedStatus; model?: string;
  permissionMode: PermissionMode; queuedCount: number; lastActivityAt: number; titleHint?: string;
}
export interface SessionCatalogDeps {
  sdk: Pick<SdkAdapter, 'listSessions' | 'getSessionInfo'>;
  state: Pick<StateStore, 'listWebSessionIds' | 'isWebSession' | 'getPreferences'>;
  runtimeSessions: () => RuntimeSessionLite[];
  now?: () => number;
}
export class SessionCatalog {
  constructor(deps: SessionCatalogDeps);
  refresh(): Promise<void>;  // calls listSessions({includeProgrammatic:false}) and listSessions({includeProgrammatic:true}) + getSessionInfo for recorded web ids missing from both
  getSessions(opts: { scope: 'default'|'all'; includeArchived: boolean }): SessionSummary[];
  getProjects(opts: { scope: 'default'|'all'; includeArchived: boolean }): ProjectGroup[];
  findSession(sessionId: string): SessionSummary | undefined; // merged all + archived + runtime
  allowedRoots(): string[]; // deduped cwds across all known sessions and runtime sessions
}

export interface HistoryServiceDeps { sdk: Pick<SdkAdapter, 'getSessionMessages'>; pageSize?: number }
export class HistoryService {
  constructor(deps: HistoryServiceDeps);
  getPage(sessionId: string, opts?: { limit?: number; offset?: number }): Promise<HistoryPage>;
}
```
- Catalog rules: `source = 'web'` when the id is a recorded web session; `'internal'` when it appears only in `includeProgrammatic:true` and is neither interactive nor web-recorded; otherwise `'external'`. `status` = runtime overlay when active; otherwise `'idle'` for web sessions and `'external'` for external/internal. Title = `customTitle ?? summary ?? firstPrompt ?? runtime titleHint ?? '(无标题)'`. Hide `archived === true` unless `includeArchived`. Sort `lastModified` desc; group by `cwd` (undefined group key `unknown`, name `未知目录`), project name = `path.basename(cwd)` or the cwd itself for a drive root. Runtime-only sessions are synthesized with `source='web'` when recorded, else `'external'`, `lastModified=lastActivityAt`, `runtimeActive=true`, and the runtime’s status/model/permission/queuedCount.
- History rules: call `getSessionMessages(sessionId)` with no limit, normalize, then slice. Default `limit=HISTORY_PAGE_SIZE` (clamped 1..500); default `offset=max(0, total-limit)` (latest page); explicit offset clamped to `[0, total]`; `hasMore = offset > 0`; return `offset` as the start index of the returned slice.

- [ ] **Step 1: Write the failing catalog tests**

Seed a `FakeSdkAdapter` with:
- interactive `ext1` (cwd `C:/proj/a`, lastModified 30);
- programmatic `int1` returned only when `includeProgrammatic:true` (cwd `C:/proj/b`);
- archived interactive `arch1` (archived true);
- recorded web session `web1` present only via `getSessionInfo` (programmatic), with state `webSessionIds=['web1']`;
- runtime-only `web2` reported by `runtimeSessions` (cwd `C:/proj/a`, status running, titleHint '新任务').

Assertions:
1. Default scope excludes `int1`; includes `ext1`, `web1`, `web2`; `arch1` hidden by default.
2. `scope:'all'` includes `int1` marked `internal`, and `includeArchived:true` includes `arch1`.
3. `web1` is `source:'web'` and no runtime → status `idle`; `ext1` is `external`; `web2` is synthesized with title `新任务`, status `running`, `runtimeActive:true`.
4. Runtime overlay changes `ext1`’s status to `waiting_permission` when runtimeSessions reports it.
5. Projects group by cwd, sorted sessions, counts, and project name derivation.
6. `findSession` finds `web1`/`int1` even when default scope hides them.
7. `allowedRoots` contains cwds from all sessions + runtime sessions, deduped case-insensitively.

- [ ] **Step 2: Run the catalog test and verify it fails**

Run: `npm test -- tests/server/session-catalog.test.ts`
Expected: FAIL because the catalog does not exist.

- [ ] **Step 3: Implement `server/session-catalog.ts`**

Implement `refresh()` with the two `listSessions` calls and `getSessionInfo` for missing recorded ids (skip undefined results). Cache the merged raw lists; derive summaries on demand so runtime overlay is always live. A web id with no discoverable info and no runtime is omitted. Keep `findSession` independent of the current scope/archive filter.

- [ ] **Step 4: Run the catalog test and verify it passes**

Run: `npm test -- tests/server/session-catalog.test.ts`
Expected: PASS.

- [ ] **Step 5: Write the failing history tests**

With 450 normalized fixture messages, assert: no params returns 200 items starting at offset 250, `hasMore:true`, `total:450`; `offset:50,limit:200` returns 50..249; `offset:0,limit:200` returns 0..199 and `hasMore:false`; limit clamps; unknown/empty session returns an empty page with `total:0`. Also assert the fake received only the session id (no limit/offset passed through, because the service reads all then slices).

- [ ] **Step 6: Run the history test and verify it fails**

Run: `npm test -- tests/server/history-service.test.ts`
Expected: FAIL because the service does not exist.

- [ ] **Step 7: Implement `server/history-service.ts`**

Use `normalizeHistoryMessages` from Task 3. Enforce the offset/limit math above; never throw for an empty transcript.

- [ ] **Step 8: Run both tests and verify they pass**

Run: `npm test -- tests/server/session-catalog.test.ts tests/server/history-service.test.ts`
Expected: PASS.

- [ ] **Step 9: Lint, typecheck, commit**

Run: `npm run lint && npm run typecheck`
Expected: pass.
```bash
git add server/session-catalog.ts server/history-service.ts tests/server/session-catalog.test.ts tests/server/history-service.test.ts
git commit -m "feat: 会话目录与历史分页服务" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

