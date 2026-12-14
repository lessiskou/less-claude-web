# Task 3 Report: SDK adapter and message normalization

## Status

DONE

Commit: `ffefe4d feat: 封装 SDK 适配层与消息归一化`

## What was implemented

- `server/sdk/mapping.ts`: derived the exact Produces signatures:
  - `normalizeAssistantMessage`: maps `text`, `thinking`, `tool_use` blocks (defensive `isRecord`/array guards; malformed `tool_use` without string id/name skipped, non-object input becomes `{}`), ignores unknown blocks, uses `msg.uuid` as id and forwards `msg.timestamp` when present.
  - `normalizeHistoryMessages`: flattens `user` text (string or text-block array), `assistant` text/thinking/tool_use, and `user` `tool_result` blocks in order; user/assistant items use `SessionMessage.uuid`; tool results use `tool_result:<toolUseId>`; skips subagent messages (`parent_tool_use_id != null`) and ignores `system` messages; skips assistant items with no recognized blocks.
  - `normalizeToolResults`: joins text tool-result content arrays with `\n`, labels image blocks `[图片]`, sets `isError` strictly from `is_error === true`, ids `tool_result:<toolUseId>`; caps content at `TOOL_RESULT_PREVIEW_CHARS` with `truncated: true` (imported from `server/config.ts`).
  - `mapStreamEvent`: `message_start` returns `event.message.id`; `content_block_delta` maps `text_delta.text` / `thinking_delta.thinking` to deltas with `event.index`; other deltas/events return no deltas and preserve `currentMessageId ?? null`.
  - `deriveToolCallDetail`: Bash `{command, description?}`, Edit `{filePath, oldText, newText}`, Write `{filePath, contentPreview capped at WRITE_PREVIEW_CHARS, truncated}`, Read `{filePath}`, ExitPlanMode `{plan}` only when `input.plan` is a string, otherwise `{kind:'generic', summary: toolName, input}` (also falls back to generic for known tools whose required fields are missing).
  - `parseAskUserQuestionInput`: validates/normalizes questions and options (`header` default `''`, option `description` default `''`, optional `preview`, `multiSelect` default `false`), clamps to the first 4 questions; invalid/non-array/empty input or any malformed question/option returns `null`.
  - `normalizeTurnResult`: maps success and all SDK error subtypes directly, `interrupted` overrides the subtype; `id = msg.uuid`, `durationMs = duration_ms`, `costUsd = total_cost_usd`, `numTurns = num_turns`, and preserves `errors` (string-filtered) when present on the SDK error result.
- `server/sdk/adapter.ts`: exact Produces interfaces/exports (`CanUseToolAsk`, `CanUseToolHandler`, `RuntimeQueryOptions`, `RuntimeQueryInput`, `RuntimeQueryHandle`, `SdkAdapter`, `createSdkAdapter`), plus `SdkBindings`.
  - Real binding maps options to `{ cwd, permissionMode, includePartialMessages: true, systemPrompt: { type: 'preset', preset: 'claude_code' }, canUseTool, abortController, allowDangerouslySkipPermissions: true }`; `resume`/`sessionId`/`model` are added only when defined; `settingSources` key is omitted. No Task 1 fallback config added (default backend smoke passed).
  - Wrapped `canUseTool` builds `CanUseToolAsk` forwarding `requestId`, `toolUseID`, `signal`, and defined values of `suggestions`, `blockedPath`, `decisionReason`, `title`, `displayName`, `description`, `defaultToNo`; returns the handler's `PermissionResult | null` promise.
  - `startQuery` returns the SDK `Query` as `RuntimeQueryHandle`; list/info/messages delegate through injected or real SDK functions.
- `tests/helpers/fake-sdk.ts`: `FakeQueryHandle` and `FakeSdkAdapter` per contract.
  - Handle records every consumed prompt in `receivedPrompts`; `pushMessage` queues; `finish()` ends immediately and clears queued messages; auto-ends when the input prompt iterable closes and the queue is drained; `requestPermission` invokes `input.options.canUseTool(toolName, input, ask)`; `interrupt`/`setModel` no-op; `setPermissionMode` returns `{ mode }`.
  - Adapter stores each query handle in `queries`; `listSessions` filters `programmatic === true` fixtures when `includeProgrammatic === false` (undefined/true returns all, matching SDK default); `getSessionInfo` searches seeded `sessions`; `getSessionMessages` applies clamped offset/limit.
- Tests: `tests/server/mapping.test.ts` (10 tests covering brief items 1-8) and `tests/server/adapter.test.ts` (5 tests covering options pass-through, canUseTool wrapper forwarding/result, FakeSdkAdapter delegates + programmatic filtering + paging, fake prompt recording/permission/auto-end, queue drain/finish).

## TDD evidence

RED (mapping, before implementation):

```
$ npm test -- tests/server/mapping.test.ts
 FAIL  tests/server/mapping.test.ts [ tests/server/mapping.test.ts ]
Error: Cannot find module '../../server/sdk/mapping' imported from C:/Users/kouqiang/Documents/GitHub/less-claude-web/.claude/worktrees/claude-code-web-cockpit/tests/server/mapping.test.ts
 Test Files  1 failed (1)
      Tests  no tests
```

GREEN (mapping, after implementation):

```
$ npm test -- tests/server/mapping.test.ts
 Test Files  1 passed (1)
      Tests  10 passed (10)
```

RED (adapter, before implementation):

```
$ npm test -- tests/server/adapter.test.ts
 FAIL  tests/server/adapter.test.ts [ tests/server/adapter.test.ts ]
Error: Cannot find module '../../server/sdk/adapter' imported from C:/Users/kouqiang/Documents/GitHub/less-claude-web/.claude/worktrees/claude-code-web-cockpit/tests/server/adapter.test.ts
 Test Files  1 failed (1)
      Tests  no tests
```

GREEN (both focused tests, after implementation):

```
$ npm test -- tests/server/mapping.test.ts tests/server/adapter.test.ts
 Test Files  2 passed (2)
      Tests  15 passed (15)
```

## Verification results

```
$ npm run typecheck   # tsc --noEmit -p tsconfig.json — pass
$ npm run lint        # eslint . — pass
$ npm test            # Test Files 5 passed (5), Tests 24 passed (24)
```

## Files changed

- `server/sdk/adapter.ts` (new)
- `server/sdk/mapping.ts` (new)
- `tests/helpers/fake-sdk.ts` (new)
- `tests/server/mapping.test.ts` (new)
- `tests/server/adapter.test.ts` (new)

Only these five files were staged/committed; untracked `docs/superpowers/plans/` left untouched.

## SDK type-shape inspection notes / deviations

Inspected `node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts` (0.3.346) and `@anthropic-ai/sdk` beta message types before implementing:

- `SDKAssistantMessage.message` is `BetaMessage` (`content: BetaContentBlock[]`, `thinking` block field is `thinking`, `tool_use.input` is `unknown`); `SDKUserMessage.message` is `MessageParam` (`content: string | ContentBlockParam[]`); `SessionMessage.message` is `unknown` — all mapping uses defensive runtime guards and never throws on malformed content.
- `SDKPartialAssistantMessage.event` is `BetaRawMessageStreamEvent`: `message_start` carries `message.id`; `content_block_delta` carries `index` and `delta` of `text_delta` (`text`) / `thinking_delta` (`thinking`) / others (`input_json_delta`, `signature_delta`, …).
- `SDKResultMessage` is `SDKResultSuccess | SDKResultError`: success has no `errors` property; error subtypes carry `errors: string[]`; both carry `duration_ms`, `total_cost_usd`, `num_turns`, `uuid`. `errors` is read defensively via `Array.isArray` and omitted for success results.
- `Query.setPermissionMode` returns `Promise<SDKControlSetPermissionModeResponse | undefined>` where response is `{ mode?: PermissionMode }`; structurally compatible with `RuntimeQueryHandle.setPermissionMode`. `Query` is also an `AsyncGenerator<SDKMessage, void>` with `interrupt`, `setModel`, `setPermissionMode`, so it is returned directly as `RuntimeQueryHandle` and typechecks.
- `CanUseTool` SDK options include the brief's ask fields (`requestId`, `toolUseID`, `signal`, `suggestions?`, `blockedPath?`, `decisionReason?`, `title?`, `displayName?`, `description?`, `defaultToNo?`) plus extra fields (`mcpServer`, `agentID`, `autoModeUnchecked`, …) which the wrapper ignores. `CanUseToolAsk` is not taken from SDK; it is the narrowed interface required by the brief.
- `SDKSessionInfo` has no `programmatic` field. Per the brief's test-fixture marker, `FakeSdkAdapter.sessions` is typed as `Array<SDKSessionInfo & { programmatic?: boolean }>` (assignable to `SDKSessionInfo[]`, allows later Task 4 fixtures to write `programmatic: true` without casts). This is a slight typing widening from the literal `sessions: SDKSessionInfo[]` in the Produces block.
- `SdkBindings` is not enumerated in the brief's Produces block. Defined as an exported interface with four optional properties typed as `typeof query`, `typeof listSessions`, `typeof getSessionInfo`, `typeof getSessionMessages`; `createSdkAdapter(bindings: SdkBindings = {})` falls back to real SDK imports for omitted fields and allows tests to inject only `query`.
- `SDKUserMessage.uuid` is optional in the SDK types (our sent prompts always supply it).

## Self-review findings

- Reviewed staged diff for all five files; brief interfaces/exports and function signatures match verbatim; mapping imports `TOOL_RESULT_PREVIEW_CHARS`/`WRITE_PREVIEW_CHARS` from `server/config.ts` rather than duplicating.
- Confirmed `startQuery` omits `settingSources` entirely and passes `allowDangerouslySkipPermissions: true` regardless of `permissionMode`; no env/executable fallback options were added.
- Confirmed no mapping path throws on unknown/malformed block shapes (guards around arrays, records, string fields).
- Confirmed `normalizeHistoryMessages` filters sidechain messages (`parent_tool_use_id != null`) and ignores `system` entries; tool results share the cap/image/isError logic between history and live `normalizeToolResults`.
- Confirmed fake iterator termination paths: auto-end on prompt close with empty queue, draining queued messages before ending, and immediate `finish()` (including clearing queued messages); no hanging pending promise in tests.
- Confirmed `FakeSdkAdapter.listSessions(undefined)` returns all sessions (matching SDK default `includeProgrammatic: true`), while `{includeProgrammatic:false}` excludes flagged programmatic fixtures; `getSessionMessages` clamps negative offset/limit and returns empty for unknown ids.

## Concerns

None blocking. Non-blocking notes:
- `normalizeHistoryMessages` skips subagent history messages based on `parent_tool_use_id != null`; brief's note says runtime filters live subagent messages, so if a downstream caller expects raw flattening of sidechain history, this filter would need revisiting. Main-thread history fixtures are unaffected.
- Tool-result content arrays join text/image items with `\n` (separator was not specified in the brief).
- `parseAskUserQuestionInput` is strict: any malformed question/option in the first 4 entries (missing string question/header? header defaults, but missing/non-array options, empty options, or option without string label) returns `null`; `header` defaults to `''`, option `description` to `''`.
- `normalizeTurnResult` preserves `errors` on interrupted turns when the underlying SDK error result carries them (subtype is overridden to `interrupted`).
- `deriveToolCallDetail` returns generic detail when a known tool's required fields are missing/non-string (e.g. Bash without string `command`, ExitPlanMode without string `plan`); generic `summary` is `toolName`.
- `FakeQueryHandle` constructor takes `RuntimeQueryInput` (not listed in the brief's class sketch); normal usage is via `FakeSdkAdapter.startQuery` and `sdk.queries[i]`.
