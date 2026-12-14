# Task 6 Report: RuntimeManager — warm cap, idle sweep, preferences, handoff, no-client release

**Status:** DONE
**Commit:** `250cbb2` `feat: 运行时管理与温热回收` (trailer `Co-Authored-By: Claude Code <noreply@anthropic.com>`)

## Files Changed

- `server/runtime/manager.ts` (new) — `RuntimeManager`, `RuntimeInfo`, `RuntimeManagerDeps`
- `tests/server/manager.test.ts` (new) — 19 tests covering the 9 required cases plus callback mapping and defensive/edge rules

Staged only these two files. `docs/superpowers/plans/` remains untracked and was not staged.

## Implementation Summary

`server/runtime/manager.ts` implements the Task 6 interface and rules:

- **Runtime construction** is centralized in `createRuntime(...)`, which wires `RuntimeCallbacks` once per runtime and maps each callback to the corresponding session-scoped `ServerEvent` (`session_state`, `user_message`, `assistant_message`, `stream_delta`, `tool_result`, `result`, `error` with `code: 'runtime_error'`). `titleHint` is stored on the map entry; `lastActivityAt` and other `RuntimeSessionLite` fields come live from `SessionRuntime` getters.
- **`createSession`**: rejects duplicate active ids (inside a per-session lock), awaits `state.addWebSession`, persists a provided non-bypass `permissionMode` and non-empty model (passing `bypassPermissions` to `StateStore.setPreferences` clears any stored mode rather than storing it), creates a runtime with no `resume`, derives `titleHint` from the first prompt line trimmed to 80 chars, sends the prompt, then enforces the warm cap.
- **`sendPrompt`**: reuses the runtime when `status !== 'error' && runtimeActive`; releases an error/ended runtime and recreates with `resume: sessionId` and persisted prefs (`permissionMode ?? 'default'`, non-empty model). For a not-yet-web session, awaits `state.addWebSession` before creating the runtime so its later release reports `idle` rather than `external`.
- **Warm cap**: after creating any runtime, repeatedly evicts the least-recently-active (`runtime.lastActivityAt`) `idle` runtime until `runtimes.size <= warmLimit`; leaves the map over cap when all runtimes are busy.
- **Idle sweep**: `sweep(now)` releases `idle` runtimes with `now - lastActivityAt >= idleReleaseMs`. A 60s interval (`SWEEP_INTERVAL_MS`, unref'd, cleared on `shutdown`) calls it with the injected clock.
- **No-client release**: `setClientCount(0)` schedules an unref'd 30s timer; if still zero it calls `releaseAllIdle()`. Any count > 0 cancels the timer; `shutdown` clears it too.
- **`releaseForHandoff`**: returns `{ok:false, reason:'busy'}` for `running`/`waiting_permission`, `{ok:true}` with no runtime, releases `idle`/`error` otherwise.
- **Release handling**: `releaseRuntime` awaits `runtime.release()`, emits a `session_state` with `status: isWeb ? 'idle' : 'external'`, `runtimeActive:false`, `queuedCount:0`, persisted `permissionMode ?? 'default'` and persisted non-empty model, then deletes the runtime map entry (so `getInfo` returns `null` and `titleHint` is not retained).
- **Preferences**: `setModel` applies to a present runtime and persists (`null` deletes via `StateStore`); `setPermissionMode` applies and persists (bypass clears stored mode). Without a runtime these emit a synthetic inactive `session_state` (status `idle` for web sessions, `external` otherwise). Without an active runtime (`entry` absent or `runtimeActive` false), `bypassPermissions` emits the exact `runtime_error` refusal message and changes nothing.
- **Errors / shutdown**: SDK callback and SDK method errors become `error` events with `code:'runtime_error'` and never reject manager calls. `shutdown` marks closed, clears both timers, and releases all runtimes including busy ones.
- **Serialization**: per-session promise lock serializes create/prompt/handoff/preference/interrupt operations; warm-cap eviction runs outside the creating session's lock and acquires the victim's lock, avoiding cross-session deadlocks.

## TDD Evidence

### RED (before implementation)

Command:
```
npm test -- tests/server/manager.test.ts
```
Output:
```
FAIL  tests/server/manager.test.ts [ tests/server/manager.test.ts ]
Error: Cannot find module '../../server/runtime/manager' imported from C:/Users/kouqiang/Documents/GitHub/less-claude-web/.claude/worktrees/claude-code-web-cockpit/tests/server/manager.test.ts
 ❯ tests/server/manager.test.ts:9:1
 Test Files  1 failed (1)
      Tests  no tests
```

### GREEN (after implementation)

Command:
```
npm test -- tests/server/manager.test.ts
```
First pass after implementation:
```
 Test Files  1 passed (1)
      Tests  17 passed (17)
```
Final focused run (after adding createSession-bypass and inactive-error-runtime bypass tests):
```
 Test Files  1 passed (1)
      Tests  19 passed (19)
```

### Verification

- `npm run lint` — passed (exit 0)
- `npm run typecheck` — passed (exit 0)
- `npm test` — `Test Files 10 passed (10)`, `Tests 88 passed (88)`

## Required Cases Coverage

1. create session / web id / first prompt / state event / titleHint — `createSession ...` test
2. reuse, handoff release, recreate with `resume` + persisted prefs — `sendPrompt reuses one runtime ...`
3. warm cap idle LRU eviction + busy runtimes not evicted — two warm-cap tests
4. idle sweep at 14m no release, 15m release (fake timers + interval, plus direct boundary `sweep`) — `sweeps idle runtimes ...`
5. no-client 30s idle-only release + reconnect cancellation (`vi.useFakeTimers()`) — two tests
6. preferences persistence, bypass clearing, no-runtime bypass refusal with exact message, recreation uses `opus`/`default` — `persists model and permission preferences ...`
7. handoff running/waiting refusal, idle release `runtimeActive:false`, external → web release reports `idle` — `handles handoff ...` plus defensive `external` test
8. error runtime next prompt recreates with `resume`, no duplicate — `recreates with resume ...`
9. shutdown releases idle + busy and clears timers (timer count 0, no events on later timer advance) — final test

Additional tests: duplicate `createSession` rejection, `createSession` bypass not persisted, inactive errored runtime bypass refusal, SDK `startQuery` throw emits `runtime_error` without rejecting, full runtime-callback → server-event mapping, preference updates without runtime (including `setModel(null)`), `getActiveCwds` dedupe.

## Self-Review Findings / Judgment Calls

- **Released `session_state` uses persisted preferences** (`model` only if non-empty, `permissionMode: prefs?.permissionMode ?? 'default'`), not the runtime's in-memory mode. This guarantees a transient `bypassPermissions` is never shown as surviving release and matches `SessionCatalog`'s summary overlay for released sessions.
- **`getInfo` returns `null` after release** (map entry deleted after emitting the final state). `RuntimeInfo.lastReleasedAt` is left optional/unpopulated because no released-info cache is kept; Task 8's `subscribe` can fall back to `SessionCatalog` summary for released sessions. This follows the brief's "delete the runtime map entry after emitting the final state" and keeps `titleHint` runtime-scoped.
- **Bypass guard** uses `entry === undefined || !entry.runtime.runtimeActive`, matching the UI rule (`Disable the bypass option while !session.runtimeActive`) and the brief's "without an active runtime". An iterator-ended error runtime (`runtimeActive:false`) is covered by a dedicated test.
- **`createSession` with `permissionMode: 'bypassPermissions'`** passes the mode to `StateStore.setPreferences`, which deletes any stored permission preference instead of persisting bypass; the runtime itself runs with bypass while warm.
- **Per-session locking** prevents duplicate runtimes on concurrent prompts/recreates; warm-cap eviction drains outside the originating lock so two sessions cannot deadlock each other.
- All direct `emit` calls are guarded against listener exceptions; SDK errors are surfaced as `error` events without crashing.

## Concerns

None blocking. Two intentional design choices worth noting for reviewers: (1) released `session_state` model/permission derive from persisted prefs (so bypass cannot appear preserved after release); (2) `RuntimeInfo.lastReleasedAt` remains unused because there is no released-runtime cache and `getInfo` returns `null` after release.
