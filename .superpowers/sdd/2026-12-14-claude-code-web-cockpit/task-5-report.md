# Task 5 Report: Async prompt queue and SessionRuntime state machine

## Status

DONE

Commit: `0d9e7e6 feat: 会话运行时与输入队列`

## What was implemented

- `server/runtime/prompt-queue.ts`
  - `AsyncPromptQueue<T>` implements `AsyncIterable<T>` with `push`, `close`, `size` and `QueueClosedError`.
  - Single-consumer handoff: pushing while a consumer waits resolves the pending `next()` directly; otherwise items are buffered in FIFO order.
  - `close()` is idempotent, wakes a waiting consumer with `done: true`, and lets already-buffered items drain before the `for await` loop completes. `push()` after close throws `QueueClosedError`.
- `server/runtime/runtime.ts`
  - Exported exact brief interfaces: `ToolPermissionParams`, `PermissionsPort`, `RuntimeState`, `RuntimeCallbacks`, `SessionRuntimeOptions`, `SessionRuntime`.
  - `sendPrompt`: emits `onUserMessage` immediately; queues prompts while `running`/`waiting_permission` with `{queued:true}` and updated `queuedCount`; starts a single `query()` via `startPromise` on the first prompt; builds the exact prompt message `{ type:'user', uuid, message:{ role:'user', content }, parent_tool_use_id:null }`.
  - Query options always pass `cwd`, `permissionMode`, `canUseTool`, and `AbortController`; `resume` when set, otherwise `sessionId`; `model` when defined. SDK preset/partial/allowDangerouslySkipPermissions options remain in Task 3's real adapter.
  - Result handling: emits `onResult`, marks `success`/`interrupted` as `idle` and genuine failures as `error`, clears the queue on error and emits `onError`; when idle with queued prompts, emits idle state, dequeues exactly one prompt, pushes it into the SDK input stream, sets `running`, and emits state.
  - Interrupt: clears the outbound queue first, calls `permissions.cancelForSession(sessionId)` before `query.interrupt()`, keeps `interruptRequested` until the next result so an `error_during_execution` result becomes subtype `interrupted` + `idle` (no `onError`), and on `interrupt()` rejection emits one synthetic interrupted `TurnResultItem` immediately, sets idle, and suppresses the next SDK result.
  - canUseTool: increments pending count, transitions/emits `waiting_permission`, forwards all `ToolPermissionParams` fields (`requestId`, `toolUseID`→`toolUseId`, signal, suggestions, blockedPath, decisionReason, title, displayName, description, defaultToNo), decrements in `finally`, stays `waiting_permission` while other asks are pending, and returns to `running` only when the turn is still running, no ask is pending, and interrupt was not requested.
  - Message dispatch: `system/init` captures `model`/`permissionMode` and emits state; mismatched init session id marks `error` + emits `onError` without changing the readonly preassigned id. Subagent assistant/user/stream messages ignored; `assistant.error` emits `onError(code, true)` without setting error state; user messages emit only normalized `tool_result` blocks; `stream_event` maps through `mapStreamEvent` with `currentMessageId` tracked from `message_start`; echoed user text ignored.
  - Iterator ends without release: status `error`, queue cleared, `cancelForSession` called, `onError('SDK 会话进程意外结束', true)` emitted, state emitted. Iterator ends after release: silent, no error/cancel.
  - `release()`: idempotent, closes input queue, waits up to 5s for the iterator (timer cleared when it finishes), then aborts the controller and marks inactive.
  - Start failure: caught synchronously/asynchronously inside `performStart`, marks error, clears queue, calls `cancelForSession`, emits exact `无法启动 SDK 会话：${message}。请检查本地代理与 ~/.claude/settings.json，并运行 claude -p "hi" 自检。` error, and resolves `sendPrompt` with `{queued:false}`.
  - `setModel`/`setPermissionMode` forward to the active handle and emit updated state; `lastActivityAt` updates via `now()` on prompts, results, and state emissions; callback invocations guarded so callback exceptions cannot break the iterator loop.
- Tests
  - `tests/server/prompt-queue.test.ts` (6 tests): waiting consumer resolution, buffering/size, close completion, draining before completion, push-after-close `QueueClosedError`, idempotent close.
  - `tests/server/runtime.test.ts` (19 tests): all 12 required cases plus concurrent first-prompt single start with `resume`, assistant.error behavior, release 5s timeout with fake timers, setModel/setPermissionMode, and `lastActivityAt` updates. Uses `FakeSdkAdapter` + `FakeQueryHandle`, a controllable `FakePermissions`, and a callback collector.

## TDD evidence

RED (queue, before implementation):

```
$ npm test -- tests/server/prompt-queue.test.ts
 FAIL  tests/server/prompt-queue.test.ts [ tests/server/prompt-queue.test.ts ]
Error: Cannot find module '../../server/runtime/prompt-queue' imported from .../tests/server/prompt-queue.test.ts
 Test Files  1 failed (1)
      Tests  no tests
```

GREEN (queue, after implementation):

```
$ npm test -- tests/server/prompt-queue.test.ts
 Test Files  1 passed (1)
      Tests  6 passed (6)
```

RED (runtime, before implementation):

```
$ npm test -- tests/server/runtime.test.ts
 FAIL  tests/server/runtime.test.ts [ tests/server/runtime.test.ts ]
Error: Cannot find module '../../server/runtime/runtime' imported from .../tests/server/runtime.test.ts
 Test Files  1 failed (1)
      Tests  no tests
```

GREEN (both focused tests, after implementation):

```
$ npm test -- tests/server/prompt-queue.test.ts tests/server/runtime.test.ts
 Test Files  2 passed (2)
      Tests  25 passed (25)
```

## Verification results

```
$ npm run lint        # eslint . — pass
$ npm run typecheck   # tsc --noEmit -p tsconfig.json — pass
$ npm test            # Test Files 9 passed (9), Tests 69 passed (69)
```

## Files changed

- `server/runtime/prompt-queue.ts` (new)
- `server/runtime/runtime.ts` (new)
- `tests/server/prompt-queue.test.ts` (new)
- `tests/server/runtime.test.ts` (new)

## Self-review findings

- Review Focus #3 verified by test: two queued prompts are cleared before `interrupt()`, event order is `cancel` then `interrupt`, the following `error_during_execution` result is normalized to subtype `interrupted` with status `idle` and no `onError`, and the fake input stream still contains only the first prompt.
- Start failure path catches `startQuery` throws and resolves `sendPrompt`; concurrent first prompts start one query via the single `startPromise`.
- `release()` intentionally does not emit `onState` and does not call `cancelForSession`; Task 6's manager owns the released `session_state` emission (including the `external` fallback for non-web sessions), and the Task 5 test pins that release does not cancel pending permissions.
- Callback invocations are wrapped defensively; permission finalization decrements count even if the broker rejects.
- Queued-prompt delivery after a successful result follows the brief ordering literally: emit idle state first, then dequeue/push/set running/emit running state.
- `setModel(null)` passes `undefined` to `RuntimeQueryHandle.setModel(model?: string)` and clears local model.

## Concerns

- Exact copy for the init-session-id mismatch `onError` and for genuine error result `onError` (joined SDK errors, fallback `回合执行失败`) is not pinned by the brief; chosen descriptive Chinese messages with `retryable: true`. All `onError` calls currently use `retryable: true` (only `assistant.error` was pinned to `true`).
- `runtimeActive` stays `true` after an error result while the iterator is still alive (runtime remains warm so the manager can release/recreate it); it becomes `false` on start failure, iterator end, or release.
