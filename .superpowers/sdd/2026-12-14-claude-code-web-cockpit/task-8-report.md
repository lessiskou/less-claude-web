# Task 8 report — WebSocket hub, per-client session scope, and bootstrap snapshots

## Status: DONE

Commit `b718f09` — `feat: WebSocket 中枢与会话快照`
(trailer `Co-Authored-By: Claude Code <noreply@anthropic.com>`), 4 files, 1361 insertions.

## What was implemented

### `server/bootstrap.ts`

- `BootstrapDeps` / `buildBootstrap(deps, params)` exactly as the brief's Produces block.
- Returns `catalog.getSessions(params)` + `catalog.getProjects(params)` for the requested
  `scope`/`includeArchived`, `allowedRoots` = `catalog.allowedRoots()` ∪
  `manager.getActiveCwds()` deduped case-insensitively (catalog casing wins because catalog
  roots are added first; empty roots skipped), `defaultModel: null`,
  `defaultPermissionMode: 'default'`, and `permissions.getPendingPermissions()` /
  `getPendingQuestions()` snapshots.
- No catalog refresh inside the builder: callers own refresh timing (Task 9 startup/loop,
  the hub's create/prompt/refresh handlers).
- `allowedRoots` union is idempotent when the catalog already folds runtime cwds in via its
  `runtimeSessions` callback (pinned by test).

### `server/ws-hub.ts`

- `WsHubDeps` / `WsHub` public surface exactly as the brief's Produces block.
- Per-client record `{ id, send, scope (default 'default'), includeArchived (default false),
  subscribedSessionId (default null) }`; client ids from `crypto.randomUUID()`.
- `addClient`: registers immediately, calls `manager.setClientCount(size)`, awaits the
  default-scope bootstrap and sends it to that client, returns the id. A bootstrap-build
  failure is reported as a targeted `runtime_error` and the id is still returned.
- `removeClient`: deletes, updates the manager client count, no broadcast.
- `sendTo` catches a throwing send / missing client; `broadcast` iterates a key snapshot and
  continues past failures; `broadcastSessions` sends each client a `sessions_updated` built
  with that client's own scope/archived preferences (preferences live on the client record
  and survive later updates).
- `handleMessage` structurally validates every message and never closes the socket:
  - `subscribe`: stores the session id; sends a targeted current `session_state` only if
    runtime info exists; replays broker pending `permission_request`/`question_request`
    entries filtered by `request.sessionId` (global broker getters, no new broker methods).
  - `create_session`: UUID regex on `sessionId`, non-empty prompt/clientMessageId, optional
    model string, optional mode in `PERMISSION_MODES`, cwd absolute (`path.isAbsolute`) and
    an existing directory (`fs.stat`); rejects active/known ids; then
    `manager.createSession` → `await catalog.refresh()` → `broadcastSessions()`. Manager
    rejection maps to targeted `bad_request`. No `sessions_updated` is emitted before the
    refresh; `session_state` comes only from manager callbacks.
  - `prompt`: cwd from `catalog.findSession(id)?.cwd ?? manager.getInfo(id)?.cwd`; missing
    or unknown → targeted `error unknown_session`; otherwise `manager.sendPrompt` →
    `await catalog.refresh()` → `broadcastSessions()`.
  - `interrupt` / `release_session`: no runtime → no-op. Release follows
    `manager.releaseForHandoff`; `{ ok:false, reason:'busy' }` → targeted
    `error` code `handoff_blocked` with the exact message
    `会话正在运行或等待审批，先在网页处理后再交接。`. Successful release emits nothing from the
    hub; the manager's state event (broadcast via the wired emit callback) is authoritative.
  - `permission_response` / `question_answer`: shape-validated, then delegate to the broker;
    `false` from the broker (unknown/late/other-client-won) is ignored silently.
    `permission_resolved` is produced by the broker's emit callback and broadcast by the
    hub wiring, not by the hub itself. Question answers carry only `answers`.
  - `set_model`: model must be string or null; `set_permission_mode`: mode must be in
    `PERMISSION_MODES`; otherwise targeted `bad_request`.
  - `refresh_sessions`: validates `scope` / `includeArchived`, updates the requesting
    client's preferences, `await catalog.refresh()`, sends only that client a personalized
    `sessions_updated` (no broadcast).
  - Unknown `type` or structurally invalid message → targeted `error bad_request`.
  - A scoped generic catch around dispatch converts unexpected service failures into a
    targeted `runtime_error` (with `sessionId` when present); `handleMessage` does not reject
    for app-level errors.

## TDD RED/GREEN evidence

Baseline before this task: HEAD `bd29a1f`, `npm test` → 11 files, 105/105 passed;
`npm run lint` and `npm run typecheck` exit 0.

### Bootstrap RED (before implementation)

Command: `npm test -- tests/server/bootstrap.test.ts`

```
 ❯ tests/server/bootstrap.test.ts (0 test)
⎯⎯⎯⎯⎯⎯ Failed Suites 1 ⎯⎯⎯⎯⎯⎯
 FAIL  tests/server/bootstrap.test.ts [ tests/server/bootstrap.test.ts ]
Error: Cannot find module '../../server/bootstrap' imported from D:/Documents/GitHub/less-claude-web/tests/server/bootstrap.test.ts
...
 Test Files  1 failed (1)
      Tests  no tests
```

### Bootstrap GREEN (after implementation)

Command: `npm test -- tests/server/bootstrap.test.ts`

```
 Test Files  1 passed (1)
      Tests  2 passed (2)
```

Covered: scope/archive pass-through (default excludes internal + archived; all includes
internal; includeArchived includes archived), projects match the catalog, pending
permissions/questions snapshots (copy semantics checked), `defaultModel:null`,
`defaultPermissionMode:'default'`, and `allowedRoots` union with case-insensitive dedupe
(catalog casing wins; catalog-not-wired and catalog-wired wirings both produce the same
deduped union).

### Hub RED (before implementation)

Command: `npm test -- tests/server/ws-hub.test.ts`

```
 ❯ tests/server/ws-hub.test.ts (0 test)
⎯⎯⎯⎯⎯⎯ Failed Suites 1 ⎯⎯⎯⎯⎯⎯
 FAIL  tests/server/ws-hub.test.ts [ tests/server/ws-hub.test.ts ]
Error: Cannot find module '../../server/ws-hub' imported from D:/Documents/GitHub/less-claude-web/tests/server/ws-hub.test.ts
...
 Test Files  1 failed (1)
      Tests  no tests
```

### Hub GREEN (after implementation)

Command: `npm test -- tests/server/ws-hub.test.ts`

```
 Test Files  1 passed (1)
      Tests  11 passed (11)
```

### Both focused files

Command: `npm test -- tests/server/bootstrap.test.ts tests/server/ws-hub.test.ts`

```
 Test Files  2 passed (2)
      Tests  13 passed (13)
```

## Hub test coverage vs. brief's required cases

1. `addClient` sends exactly one `bootstrap`; manager `setClientCount` called with 1 on add
   and 0 on remove; `getClientCount` follows.
2. Two clients with different scopes/archive flags receive personalized
   `sessions_updated` (default hides internal + archived; `all` sees internal; archiving is
   per client).
3. `create_session` with `randomUUID()` and a real temp directory starts a runtime
   (query cwd/sessionId/model/mode asserted), broadcasts `session_state` with
   `runtimeActive:true` to both clients, and sends `sessions_updated` containing the
   synthesized session (`title:'Fix login bug'` from titleHint, `source:'web'`, cwd, model,
   mode).
4. Duplicate/occupied id (active runtime and known catalog UUID), invalid UUID, empty
   prompt, relative cwd, missing cwd, invalid permission mode, invalid refresh scope,
   invalid set_permission_mode mode, invalid set_model value, unknown type, and invalid
   subscribe payload each produce a targeted `bad_request`; the other client receives
   nothing and no extra runtime starts.
5. `prompt` for a known catalog session uses its cwd (`C:/proj/a`) and start options
   (`resume:'ext1'`), pushes the exact SDK user message, marks the session web, refreshes
   and publishes `runtimeActive`; an unknown UUID → targeted `unknown_session`.
6. `subscribe` while permission + question cards are pending replays both to the
   subscribing client only (filtered by `request.sessionId`; a pending card for another
   session is not replayed), sends the current `session_state` (waiting_permission,
   runtimeActive), and the bootstrap snapshot also carries the pending cards back on
   reconnect.
7. `permission_response` allow resolves the broker once, broadcasts
   `permission_resolved` to both clients, and a second client's late deny is ignored with
   no error event.
8. `question_answer` resolves with `answers` only (`updatedInput.questions` original +
   `answers`), broadcasts `permission_resolved`; a late answer is ignored.
9. `release_session` on a running runtime → targeted `handoff_blocked` with the exact
   Chinese message (other client untouched); after the turn completes, release yields
   `session_state` with `runtimeActive:false` from the manager callback and the runtime
   entry is gone; release/interrupt with no runtime is a no-op.
10. `refresh_sessions` performs two `listSessions` calls (catalog refresh) and updates only
    the requester (other client event count unchanged).
11. A client whose `send` throws during its own bootstrap and during broadcasts does not
    break delivery to other clients; client counts stay correct.

Harness: real `SessionCatalog`, `RuntimeManager`, `PermissionBroker` over
`FakeSdkAdapter`/`FakeQueryHandle`, real `StateStore` in a temp dir, broker/manager emit
callbacks wired to `hub.broadcast` (late-bound), `sweepIntervalMs: 0`, managers shut down
and temp dirs removed in `afterEach`.

## Verification commands and results (final)

- `npm run lint` → exit 0 (after fixing two test-only lint findings: `prefer-const` for the
  late-bound hub binding, replaced with a mutable emitter object; removal of an unused test
  helper).
- `npm run typecheck` → exit 0.
- `npm test` (full suite) → **13 files, 118/118 tests passed** (105 baseline + 13 new).

Note: `node_modules` was present on this machine; Node v22.23.5 / npm 10.9.9.

## Files changed (commit b718f09)

- `server/bootstrap.ts` (new)
- `server/ws-hub.ts` (new)
- `tests/server/bootstrap.test.ts` (new)
- `tests/server/ws-hub.test.ts` (new)

Not committed (pre-existing workspace modifications, left untouched):
`.superpowers/sdd/2026-12-14-claude-code-web-cockpit/progress.md` and
`.superpowers/sdd/2026-12-14-claude-code-web-cockpit/task-8-brief.md`.

## Self-review findings

- Rulings verified: `allowedRoots` dedupe keeps catalog casing and skips empty roots;
  `subscribe` replays global pending getters filtered by `request.sessionId` without adding
  broker methods; `create_session` ordering is manager → refresh → broadcastSessions and no
  `sessions_updated` precedes the refresh (manager callbacks emit `session_state` through
  `hub.broadcast`, not through the list path); busy handoff wording/code are exact and
  targeted; successful release emits only the manager's `session_state`.
- Per-client scope/archive survive `sessions_updated` and `broadcastSessions`.
- Structural validation uses only frozen shared types (`PERMISSION_MODES`) plus Node
  `fs`/`path`; `shared/types.ts` was not modified.
- Question answer path passes only `answers` (carried ruling).

## Concerns / residual risks (non-blocking)

- If `buildBootstrap` rejects inside `addClient`, the client stays registered and receives a
  targeted `runtime_error` instead of a bootstrap; Task 9 should be aware of this
  degradation path (untested).
- Any unexpected throw during dispatch becomes a targeted `runtime_error` rather than a
  rejection; Task 9 callers can rely on `handleMessage` not rejecting for app-level
  failures.
- Structurally invalid `bad_request` errors do not carry a `sessionId` (only
  `unknown_session`, `handoff_blocked`, and the generic catch include it when known);
  `bad_request` is targeted to the requesting client regardless.
- `set_model` / `set_permission_mode` validate only types/mode membership, not session
  existence, matching the brief; the manager persists preferences and emits inactive state
  for external sessions.
- Prompt text is validated on trimmed content but forwarded unchanged, which preserves
  intentional leading/trailing whitespace in chat text.
