# Task 7 Report: PermissionBroker — permission cards, questions, no-client persistence

**Status:** DONE
**Commit:** `94d08ba` `feat: 权限与提问代理` (trailer `Co-Authored-By: Claude Code <noreply@anthropic.com>`)

## Files Changed

- `server/permissions.ts` (new, 307 lines) — `PermissionBroker implements PermissionsPort`
- `tests/server/permissions.test.ts` (new, 665 lines) — 17 tests covering all 10 required cases plus edge/defensive checks

Staged only these two files. `docs/superpowers/plans/` remains untracked.

## Implementation Summary

`PermissionBroker` exports the exact interface from the plan:

```ts
export class PermissionBroker implements PermissionsPort {
  constructor(deps: { emit: (event: ServerEvent) => void; now?: () => number });
  handleToolPermission(params: ToolPermissionParams): Promise<PermissionResult | null>;
  cancelForSession(sessionId: string): void;
  resolvePermission(input: { sessionId: string; requestId: string; decision: PermissionDecision }): boolean;
  resolveQuestion(input: { sessionId: string; requestId: string; answers: Record<string, string> }): boolean;
  getPendingPermissions(): PermissionRequest[];
  getPendingQuestions(): QuestionRequest[];
}
```

- **Pending map**: keyed `${sessionId}:${requestId}`, entries hold `kind`, `dto`, `promise`, `resolve`, `suggestions`, `signalCleanup` (and raw `originalQuestions` for question entries). Duplicate `requestId` returns the existing promise object (same reference) without emitting a second card.
- **Non-question tools**: derives `detail` with `deriveToolCallDetail`, sets `canAllowForSession = (suggestions?.length ?? 0) > 0`, includes optional `title`/`description`/`decisionReason`/`blockedPath` only when defined, sets `createdAt = now()`, emits `permission_request`, and returns a promise resolved by the first matching response.
- **`AskUserQuestion`**: parses with `parseAskUserQuestionInput`. Invalid input resolves `{ behavior: 'deny', message: '无法解析问题请求。' }` and emits nothing. Valid input emits `question_request`; `resolveQuestion` emits `permission_resolved` outcome `allow` and resolves `{ behavior: 'allow', updatedInput: { questions: <raw input.questions>, answers } }`. Answers (including comma-separated multi-select strings) pass through unchanged.
- **Decisions**:
  - `allow` → `{ behavior: 'allow' }`, outcome `allow`
  - `allow_session` with non-empty `suggestions` → `{ behavior: 'allow', updatedPermissions: suggestions }`, outcome `allow_session`
  - `allow_session` with absent/empty `suggestions` → `{ behavior: 'allow' }`, outcome `allow`
  - `deny` → `{ behavior: 'deny', message: decision.message?.trim() || '用户拒绝了此操作。' }`, outcome `deny`
- **First resolution wins**: entry is removed before emitting/resolving; later calls return `false` and emit nothing. Wrong-kind IDs (`resolveQuestion` on a permission or vice versa) return `false`.
- **Abort**: listener registered with `{ once: true }`; `signalCleanup` removes it on every resolve/cancel path. Abort while pending removes the entry, emits `permission_resolved` outcome `cancelled`, resolves `null` (applies to permissions and questions). A pre-aborted signal returns a resolved `null` immediately without creating a card/event.
- **`cancelForSession`**: snapshots and cancels every pending permission/question of that session only — emits `permission_resolved` `cancelled` for each, resolves each with `null`, leaves other sessions untouched.
- **No clients**: `handleToolPermission` has no client parameter and never auto-resolves; requests stay pending until answered/aborted/cancelled.
- **Getters**: return snapshot copies (new arrays; permission `detail` cloned including generic `input`; question options cloned) so callers cannot mutate pending DTOs.
- **Emit guard**: `emit` is wrapped in try/catch so broadcast failures cannot strand pending promises (matches runtime/manager callback guarding). `now` defaults to `Date.now()`.

## TDD Evidence

### RED (before implementation)

Command:
```
npm test -- tests/server/permissions.test.ts
```
Output:
```
FAIL  tests/server/permissions.test.ts [ tests/server/permissions.test.ts ]
Error: Cannot find module '../../server/permissions' imported from C:/Users/kouqiang/Documents/GitHub/less-claude-web/.claude/worktrees/claude-code-web-cockpit/tests/server/permissions.test.ts
 Test Files  1 failed (1)
      Tests  no tests
```

### GREEN (after implementation)

Command:
```
npm test -- tests/server/permissions.test.ts
```
Output:
```
 Test Files  1 passed (1)
      Tests  17 passed (17)
```

Final focused run after the lint edit (adding a `questionRequests(events)` assertion):
```
 Test Files  1 passed (1)
      Tests  17 passed (17)
```

### Verification

- `npm run lint` — first run failed on unused test helper `questionRequests`; fixed by asserting the question card through it; re-run passed (exit 0).
- `npm run typecheck` — passed (exit 0).
- `npm test` — `Test Files 11 passed (11)`, `Tests 105 passed (105)`.

## Required Cases Coverage

1. Bash `permission_request` (`detail.kind='bash'`, command, `canAllowForSession:false`), allow resolution and `permission_resolved` outcome `allow` — `emits permission_request for a Bash tool and resolves allow`.
2. Deny with reason and blank reason default (`用户拒绝了此操作。`; also missing message) — `maps deny reasons and falls back to the default message for blank reasons`.
3. `allow_session` with suggestions returns `updatedPermissions`; without/empty suggestions returns plain allow — `returns updatedPermissions for allow_session with suggestions and falls back to plain allow without suggestions`.
4. Second resolve returns `false`, only one resolved event — `allows only the first resolution and ignores a second response`.
5. Valid 2-question `AskUserQuestion`: normalized `question_request`, resolved `updatedInput.questions` (raw original) + `answers` (comma-separated multi-select unchanged), `permission_resolved` outcome `allow` — `emits a question_request for AskUserQuestion and resolves answers with the original questions`.
6. Invalid question input denies with exact message and emits no card — `denies invalid AskUserQuestion input with the expected message and emits no card`.
7. No-client persistence: no client parameter, pending stays in `getPendingPermissions()`, promise unsettled via `Promise.race` with a 25ms timer tick — `keeps a request pending with no clients connected until resolved`.
8. AbortSignal cancels pending permission -> null, pending removed, `cancelled` broadcast; plus question abort, listener cleanup after resolution, and already-aborted signal — four tests.
9. `cancelForSession` cancels multiple permissions and questions for one session only, leaves other session pending and resolvable — `cancels pending permissions and questions only for the requested session`.
10. Duplicate `requestId`: two simultaneous calls create one entry/card and share the same promise; one resolve settles both — `is idempotent for duplicate requestIds and resolves all waiters with one response`.

Additional tests: optional metadata forwarding, custom `now()` clock for `createdAt`, wrong-kind resolution returns `false`, snapshot copies from pending getters.

## Self-Review Findings / Judgment Calls

- **`allow_session` without suggestions outcome** is `allow` (not `allow_session`), because the returned SDK result is plain allow. With suggestions it is `allow_session`.
- **Pre-aborted signal** returns `null` immediately and creates no entry/card/event; abort while pending emits `cancelled` per the brief.
- **`updatedInput.questions`** uses raw `input.questions` (not the parsed/normalized copy), proven in test by an extra raw field that normalization drops.
- **`emit` exceptions** are swallowed to keep permission promises from stranding; event recording tests still observe all events.
- **Snapshots** in getters clone nested detail/options to prevent caller mutation of broker state.
- **No auto-resolution** exists anywhere; with zero clients the promise stays pending indefinitely.

## Concerns

None blocking. Minor: the no-client test uses a 25ms real timer; generous but theoretically timing-sensitive under extreme CPU load.
