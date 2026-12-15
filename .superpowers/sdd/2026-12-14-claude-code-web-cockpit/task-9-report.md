# Task 9 Report: Fastify assembly, session REST routes, WS upgrade, startup/shutdown

## Outcome

Task 9 is complete. I took ownership of the prior WIP (`f441dad`, on base `31bfd6c`),
verified all five WIP files against `task-9-brief.md` and the Task 8 rulings, and
finished the missing work on top of `dd557ec`.

Final task commit:

- `49d9827 feat: 装配 Fastify 应用与会话 REST 接口`
  (`Co-Authored-By: Claude Code <noreply@anthropic.com>` trailer present)

The commit contains the finishing changes only (`server/app.ts`,
`tests/server/app.test.ts`). The WIP commit `f441dad` already contained
`server/context.ts`, `server/routes/session-routes.ts`, `server/app.ts`,
`server/index.ts`, and `tests/server/app.test.ts`. No commit was amended or
rebased. `.superpowers/` was not committed.

## WIP verification against the brief

Verified and kept as-is (no defects found requiring change):

- `server/context.ts`
  - `new StateStore(config.stateFilePath)` then `await state.load()`; default
    SDK adapter via `createSdkAdapter()`; optional `sdk`/`now` injection.
  - Broker and manager both receive the same late-bound `emit` closure
    (`forward` initially a no-op, then pointed at `hub.broadcast` after hub
    construction). The app does not re-emit service events.
  - `new PermissionBroker({ emit, now })`,
    `new RuntimeManager({ sdk, state, permissions, emit, now })`,
    `new SessionCatalog({ sdk, state, runtimeSessions: () => manager.listRuntimeSessions(), now })`,
    `new HistoryService({ sdk })`,
    `new WsHub({ catalog, manager, permissions, buildBootstrap })`.
  - One `buildBootstrap` closure is created from
    `{catalog, manager, permissions}` and is both passed to the hub and exposed
    as `context.buildBootstrap`, satisfying the REST/WS shared-builder pin.
  - `AppContext` shape matches the brief's interface.
- `server/routes/session-routes.ts`
  - `GET /api/health` → `{ ok: true }`.
  - `GET /api/bootstrap?scope=default|all&includeArchived=0|1`: absent params
    default to `default`/`false`; invalid scope/archive → 400
    `{ error: 'bad_request' }`; on success calls `context.buildBootstrap`.
  - `GET /api/sessions/:id/messages?limit=&offset=`: unknown/missing catalog
    session → 404 `{ error: 'unknown_session' }` via
    `catalog.findSession`; non-digit or out-of-range numeric params → 400
    `{ error: 'bad_request' }`; otherwise `history.getPage`.
  - Handlers stay thin.
- `server/index.ts` startup/shutdown
  - `loadConfig(process.env, { dev: --dev })`, non-dev missing `web/dist` check
    with the exact message and exit 1, proxy-settings check with the existing
    warning, `createContext`, `await catalog.refresh()`, `buildApp`,
    `listen({ host: '127.0.0.1', port })`; existing friendly EADDRINUSE
    message and exit 1 retained.
  - Unref'd `setInterval(LIST_REFRESH_MS)` with a `refreshing` overlap guard;
    successful refresh calls `hub.broadcastSessions()`.
  - SIGINT/SIGTERM handler: idempotent guard, clears the interval, awaits
    `manager.shutdown()` then `app.close()` (each in its own try/catch), then
    `process.exit(0)`.
- `tests/server/app.test.ts` structure: temp `homeDir`, `dev: true` config
  (static skipped), `FakeSdkAdapter` seeded with the known session + web id,
  `catalog.refresh()`, bootstrap/history/health coverage plus invalid scope,
  archive flag, limit and offset cases.

Finishing changes made by me:

1. `server/app.ts` — required pristine test output:
   `buildApp(context, opts?: { logger?: boolean })` with
   `logger = opts.logger ?? context.config.dev`. `buildApp(context)` still
   enables dev logging; tests pass `logger: false`.
2. `tests/server/app.test.ts` — harness calls `buildApp(context, { logger: false })`.
3. `server/app.ts` — shutdown fix: WebSocket cleanup moved from `onClose` to a
   `preClose` hook that closes the `WebSocketServer` and terminates connected
   clients (see "Shutdown hang" below).

## RED/GREEN evidence for changes made now

### Logger noise (required fix)

RED (current WIP code, before my change): `npm test -- tests/server/app.test.ts`
passes 3/3 but emits 16 Fastify/Pino JSON logger lines
(`"level":30`, `"reqId":"req-1"`, `"msg":"incoming request"` / `"request completed"`).
Counted from the captured run: `grep -c '"level":30'` → `16`.

GREEN (after adding `{ logger: false }` in the harness and the opt-in option):
same test command passes 3/3 and `grep -c '"level":30'` → `0`; output contains
only the Vitest summary.

Honesty note: the original WIP RED run (routes/context absent before
implementation) was **not captured** before the prior implementer was stopped.
The only prior log is `.superpowers/sdd/2026-12-14-claude-code-web-cockpit/task-9-wip-test.log`, which
is a post-implementation noisy run; I do not present it as RED evidence. The
RED above is only for the logger-noise fix I made in this session.

### Shutdown hang with an open WebSocket (additional fix, in Task 9 scope)

The brief requires SIGINT/SIGTERM to `await app.close()` and exit 0. During the
manual WS smoke, with one WS client connected, the real shutdown path hung:

RED (before the fix), real `server/index.ts` loaded in-process, SIGINT emitted
on the live process with the WS client connected:
`SMOKE_FAIL: SIGINT shutdown did not exit within 10s (app.close likely waiting on the open WebSocket)`,
script exit code 2. Cause: Fastify's `server.close()` waits for open
connections; upgraded `ws` sockets are not idle HTTP connections, and the old
`onClose` hook could not run before Fastify's own server-close step (Avvio
runs onClose hooks in reverse registration order, so the internal close hook
runs first).

GREEN (after the fix): same smoke run with a connected WS client, using the
real SIGINT handler → `SCRIPT_EXIT=0`, and with SIGTERM → `SCRIPT_EXIT=0`.
The `preClose` hook runs before Fastify closes the HTTP server, calls
`wss.close()`, then `client.terminate()` for each tracked client; per-socket
`close` handlers still call `hub.removeClient`.

## Manual Step 6 real-server boot evidence

Method: `tsx watch` cannot be driven cleanly from a non-interactive Windows
shell, so the authorized equivalent `node --import tsx server/index.ts --dev`
(the same entry point as `npx tsx server/index.ts --dev` / `npm run dev:server`,
without watch) was used, default `PORT=3000`, cwd repo.

- Startup stdout:
  - `{"level":30,...,"msg":"Server listening at http://127.0.0.1:3000"}`
  - `Claude Code Web 驾驶舱已启动: http://127.0.0.1:3000 (dev)`
- `curl.exe -s http://127.0.0.1:3000/api/health` → HTTP 200 `{"ok":true}`.
- No proxy warning was printed because `~/.claude/settings.json` contains the
  local proxy config; the warning branch is unchanged from the accepted base.
- Stopped the process tree with `taskkill /PID <pid> /T /F` (message-based
  Ctrl+C/SIGINT delivery to a detached native process is not available from
  this shell). After stop: started PID gone, `Get-NetTCPConnection -LocalPort 3000`
  listener count 0, no leftover node processes. The graceful SIGINT/SIGTERM
  code path was separately verified in-process (see GREEN above).
- EADDRINUSE check: dummy `TcpListener` on 127.0.0.1:3103, then
  `PORT=3103 node --import tsx server/index.ts --dev` → exit code 1 with stderr
  `端口 3103 已被占用，请关闭占用进程或设置 PORT 后重试。`
- Missing `web/dist` (non-dev) check: ran the entry point without `--dev` →
  exit code 1 with the exact stderr
  `未找到 web/dist，请先运行 npm run build。`

## WS protocol smoke (real server, in-process)

Connected a real `ws` client to `ws://127.0.0.1:<port>/ws`:

- Received the `bootstrap` event after connect.
- Sent malformed text `{not-json` → received a targeted
  `{"type":"error","code":"bad_request",...}` event; socket stayed open.
- Sent `{"type":"refresh_sessions","scope":"default","includeArchived":false}`
  → received `sessions_updated`.
- Client remained connected through the SIGINT/SIGTERM shutdown checks
  (exit 0 after the preClose fix).
All PASS.

## Production static fallback smoke (dev:false, fake web/dist)

Used `loadConfig({}, { dev: false, homeDir: <temp>, repoRoot: <tempRepoRoot> })`
with a temporary `web/dist/index.html`, `FakeSdkAdapter`, `logger:false`, and
`app.inject` (repo was not modified):

- `GET /some/spa/route` with `Accept: text/html` → 200, served `index.html`.
- `GET /` with `Accept: text/html` → 200, served `index.html`.
- `GET /api/nope` with `Accept: text/html` → 404 `{"error":"not_found"}` (JSON).
- `GET /some/route` with `Accept: application/json` → 404 JSON.
- `GET /api/health` → 200 `{"ok":true}`.
All PASS; temporary dirs removed.

## Gate results (current tree, after all changes)

- `npm run lint` → pass (no findings).
- `npm run typecheck` (`tsc --noEmit -p tsconfig.json`) → pass.
- `npm test` (full suite) → **13 test files passed, 120 tests passed**.
- `npm test -- tests/server/app.test.ts` → 3/3 pass, pristine output (0 logger lines).

## Files changed in final commit

- `server/app.ts` — `BuildAppOptions { logger?: boolean }` and
  `opts.logger ?? context.config.dev`; WS cleanup switched to `preClose` with
  client termination.
- `tests/server/app.test.ts` — `buildApp(context, { logger: false })`.

WIP files verified unchanged: `server/context.ts`,
`server/routes/session-routes.ts`, `server/index.ts`.

Not committed (per instructions): `.superpowers/.../progress.md` (pre-existing
dirty file from the workspace-save commit) and this report.

## Self-review findings

- Context wiring matches the Task 8 pins: one `buildBootstrap` builder shared by
  REST and WS; both broker and manager emit through the same late-bound
  forwarder; services emit, app does not re-emit.
- WS upgrade path check strips query strings and requires exactly `/ws`; other
  upgrade requests destroy the socket. Message handling is serialized in a
  promise chain; a close that occurs while `addClient` is still resolving is
  handled by the `closed` flag (client removed after id resolution); `removeClient`
  runs on every close path.
- App-level WS errors are delivered as events and do not close sockets.
- `preClose` client termination is abrupt (`terminate()`, no close frame) but
  only runs when the app is closing; acceptable for process shutdown.
- Route numeric validation rejects empty, non-digit, array, float/exponent,
  0/negative limit, and negative offset with 400. Absent scope/archive default
  to `default`/`false`, consistent with the hub's initial client state.
- Session messages existence is checked against the catalog only, per the
  "unknown catalog session" ruling; runtime-only sessions present in the
  catalog overlay are accepted.

## Concerns

- Original WIP RED evidence was never captured before the prior agent stopped;
  the report does not fabricate it (only the logger-noise RED is from this session).
- Real console Ctrl+C / external SIGINT delivery is not feasible from this
  non-interactive Windows shell, so the manual boot was stopped with
  `taskkill /T /F`; the actual SIGINT/SIGTERM handlers and full graceful
  shutdown path (interval clear, `manager.shutdown()`, `app.close()`, exit 0)
  were exercised in-process against the real server module, including with a
  connected WS client.
- Static fallback was verified with a temporary fake `web/dist`; the real build
  is Task 11's deliverable.
- The app tests exercise routes with `FakeSdkAdapter`; the brief explicitly
  leaves WS upgrade unit-testing to Task 16's integration test. The WS path was
  verified manually here (bootstrap, bad_request, refresh, shutdown).
