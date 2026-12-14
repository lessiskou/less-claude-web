# Task 2 Report: Freeze the shared protocol and implement the app state store

## Status

DONE

Commit: `30d4b9c feat: 定义共享协议与应用状态存储`

## What was implemented

- `shared/types.ts`: the frozen shared protocol contract exactly as declared in the brief:
  - `PERMISSION_MODES`, `PermissionMode`, `HISTORY_PAGE_SIZE = 200`, `WS_PATH = '/ws'`
  - session types (`ManagedStatus`, `SessionStatus`, `SessionSource`, `SessionSummary`, `ProjectGroup`)
  - chat/history types (`AssistantBlock`, `UserItem`, `AssistantItem`, `ToolResultItem`, `SystemNoteItem`, `TurnResultItem`, `ChatItem`, `HistoryPage`)
  - permission/question types (`ToolCallDetail`, `PermissionRequest`, `AskQuestionOption`, `AskQuestion`, `QuestionRequest`, `PermissionDecision`, `PermissionOutcome`)
  - `BootstrapPayload`, `ClientMessage`, `ServerEvent`
  - file browser DTOs (`DirEntry`, `TreeResponse`, `DirsResponse`, `FilePreviewResponse`)
- `server/state-store.ts`: `SessionPreferences`, `SessionPreferencesInput`, and `StateStore`:
  - Persisted shape `{ version: 1, webSessionIds: string[], preferences: Record<string, SessionPreferences> }`.
  - `load()` never throws; missing/corrupt/wrong-version files reset to empty state. Parsing is defensive: unknown top-level and preference fields are dropped, non-string/duplicate/empty session IDs dropped, invalid `permissionMode` values and `bypassPermissions` dropped, empty preference entries omitted.
  - `listWebSessionIds()` and `getPreferences()` return defensive copies.
  - `addWebSession()` dedupes; skips redundant writes while still awaiting the pending save chain.
  - `setPreferences()` merges defined fields, deletes `model` on `null`, deletes stored `permissionMode` on `null` or `bypassPermissions` (never persisted), deletes the preference entry when nothing remains so `getPreferences()` returns `undefined`.
  - Saves are serialized through a promise chain that continues after a failed write, write `<file>.tmp` then `rename`, and `mkdir` the state directory with `{ recursive: true }`.
- `tests/server/state-store.test.ts`: the three tests from the brief plus two focused tests covering defensive loading and preference round-trip/`bypassPermissions` never written to disk.

## TDD evidence

RED (before implementation):

```
$ npm test -- tests/server/state-store.test.ts
 FAIL  tests/server/state-store.test.ts
Error: Cannot find module '../../server/state-store' imported from .../tests/server/state-store.test.ts
 Test Files  1 failed (1)
      Tests  no tests
```

GREEN (after implementation):

```
$ npm test -- tests/server/state-store.test.ts
 Test Files  1 passed (1)
      Tests  5 passed (5)
```

Verification commands:

```
$ npm run typecheck   # tsc --noEmit -p tsconfig.json — pass, no output
$ npm run lint        # eslint . — pass, no output
$ npm test            # Test Files 3 passed (3), Tests 9 passed (9)
```

## Files changed

- `shared/types.ts` (new)
- `server/state-store.ts` (new)
- `tests/server/state-store.test.ts` (new)

Only these three files were staged/committed. The pre-existing untracked `docs/superpowers/plans/` was left untouched.

## Self-review findings

- Reviewed the full staged diff (`git diff --cached --stat` + file contents). All brief type names/shapes match verbatim; no extra exports were added to `shared/types.ts`.
- Only `HISTORY_PAGE_SIZE` and `WS_PATH` are defined in `shared/types.ts`; other constants were not redefined (they remain in `server/config.ts`).
- Confirmed the `.tmp` file is renamed away on success (asserted in test) and the file remains valid JSON after renames on Windows.
- One minor edge case noted: `setPreferences('s', { model: '' })` would store an empty model string, while defensive `load()` drops empty model strings. Callers use `null` to clear, so this is not exercised by the contract; left as-is rather than adding unspecified behavior.

## Concerns

None blocking. Non-blocking notes:
- `load()` treats any `version !== 1` as corrupt and starts empty; there is no migration path (only version 1 exists today).
- If `rename` fails after the tmp file is written, the `.tmp` file is left on disk; normal success paths clean it up.
