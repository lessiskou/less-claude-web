# Task 16 Report — 全链路集成测试、README、合并门禁

Status: DONE_WITH_CONCERNS
Commit: `ce82f079206d453e646b0d90e6fe9013c0e28a1c4f7fd9d9d35976fa134d9d4d` (`ce82f07 test: 补齐全链路集成测试与使用文档`)
Branch: `worktree-claude-code-web-cockpit`
Commit scope (3 files, 932 insertions / 1 deletion):
- `README.md` (new, 108 lines)
- `tests/helpers/fake-sdk.ts` (modified: `interruptCalls` counter)
- `tests/server/app-integration.test.ts` (new, 822 lines, 9 scenarios)

`.superpowers/` artifacts intentionally not staged or committed. `package.json` / `package-lock.json` unchanged (no dependency changes needed). No server/web/shared production code changed.

## Per-scenario status

All 9 scenarios implemented in `tests/server/app-integration.test.ts` and passing. Each scenario uses a fresh temp workspace + temp `homeDir` (state under temp, never `~/.less-claude-web`), `dev: true` (no `web/dist` static plugin), `buildApp(context, { logger: false })`, `IntegrationSdk extends FakeSdkAdapter`, and in-memory hub client send callbacks.

| Scenario | Location | Status | Assertions covered |
| --- | --- | --- | --- |
| 1 Bootstrap + list | line 244 | PASS | Interactive/internal/archived seed; A default bootstrap only interactive; B all+archived via `refresh_sessions` gets all 3 and A receives nothing; `allowedRoots` contains temp cwd; `GET /api/fs/tree` accepts cwd root (200). |
| 2 Create/prompt/stream | line 307 | PASS | Client UUID `create_session`; fake prompt equals clientMessageId/text and options carry cwd/sessionId (no resume); both clients receive `user_message`; fake assistant + success result broadcast `assistant_message`/`result` to both; `sessions_updated` includes synthesized web session; history route returns empty page before fake writes `messages`, normalized 2-item transcript afterward; unknown session → 404 `unknown_session`. |
| 3 Permission round trip | line 430 | PASS | Fake invokes runtime `canUseTool` (Bash); both clients get `permission_request` with Bash detail; A allow resolves fake promise `{behavior:'allow'}`; both get single `permission_resolved` allow; status goes `waiting_permission` → `running`; B late deny produces no second event, no error, no pending. |
| 4 Reconnect while pending | line 515 | PASS | A removed (`removeClient`); new client C bootstrap snapshot contains pending permission; `subscribe` replays `permission_request` + `waiting_permission` state only to C; C can answer allow and receives `permission_resolved`. |
| 5 Interrupt with queue | line 578 | PASS | Pending permission + queued second prompt (both clients see queued prompt `user_message` and queuedCount 1, fake received exactly 1 prompt); `interrupt` calls broker `cancelForSession(sessionId)` and fake `interruptCalls === 1`; pending permission resolves `null` and `permission_resolved` cancelled is broadcast; fake `error_during_execution` yields `result` subtype `interrupted` and state `idle` queuedCount 0; no second prompt reaches fake input. |
| 6 Handoff | line 660 | PASS | Running `release_session` yields targeted `handoff_blocked` error to A only (B event stream untouched); after fake success result → idle, release succeeds, runtime removed, both clients see `session_state` `{status:'idle', runtimeActive:false, queuedCount:0}`. |
| 7 File API | line 697 | PASS | Tree hides `node_modules`; text preview `notes.ts` (typescript, untruncated); `../outside/secret.txt` traversal → 403; raw PNG → 200 `image/png` with exact bytes. |
| 8 Refresh scope | line 752 | PASS | `refresh_sessions` all+archived from B sends exactly one personalized `sessions_updated` to B with interactive+internal+archived; A event stream unchanged. |
| 9 History pagination | line 793 | PASS | 250 normalized messages seeded; default HTTP history returns latest 200 (`offset=50`, `total=250`, `hasMore:true`, items u-50..u-249). |

`tests/helpers/fake-sdk.ts`: added `interruptCalls = 0` (line 18) and increment in `FakeQueryHandle.interrupt()` (line 110). Default interrupt behavior remains a resolved no-op; existing `vi.spyOn(handle, 'interrupt')` tests unaffected.

## Wiring gaps found and fixes

None. Every server wiring path listed as a common expected gap was already implemented correctly by Tasks 1–15 and passed the integration suite as-is:
- Queued prompt/user message + `session_state` broadcasts: present via `RuntimeManager` emit → `WsHub.broadcast`.
- Release state broadcast (and absent `sessions_updated` after release): `session_state` with `runtimeActive:false` is broadcast by `manager.releaseRuntime`; tests assert that event rather than inventing a list broadcast.
- Session list refresh after create: `WsHub.handleCreateSession` calls `catalog.refresh()` + `broadcastSessions()`.
- Per-client scope: `sessionsUpdatedEvent` personalizes scope/includeArchived; `refresh_sessions` replies only to requester.
- Pending snapshot on reconnect: `buildBootstrap` includes broker pending arrays; `handleSubscribe` replays per-session pending permissions/questions.
- History route unknown-session handling: 404 `unknown_session` in `server/routes/session-routes.ts`.
- Prior ruling preserved without changes: `subscribe` unconditionally assigns `subscribedSessionId`; `broadcast` fans out to all clients; broker emits `permission_resolved` for permission/question/cancel paths.

## RED → GREEN evidence

No RED failure was observed, because no wiring gap existed when the test was first run. Honest log:

Command (exact brief command):
```
$ npm test -- tests/server/app-integration.test.ts
> vitest run --config vitest.config.ts && vitest run --config web/vitest.config.ts tests/server/app-integration.test.ts

 RUN  v5.1.2 D:/Documents/GitHub/less-claude-web
 Test Files  16 passed (16)
      Tests  157 passed (157)
 ...
 RUN  v5.1.2 D:/Documents/GitHub/less-claude-web
No test files found, exiting with code 1
filter: tests/server/app-integration.test.ts
include: web/src/**/*.test.{ts,tsx}
```
The server half included the new integration file and passed all 157 tests; the exit code 1 comes from npm appending the file filter to the chained web vitest config (see Concerns).

Focused command used for GREEN evidence:
```
$ npx vitest run --config vitest.config.ts tests/server/app-integration.test.ts --reporter=verbose
 ✓ tests/server/app-integration.test.ts > app integration > scenario 1: ... 139ms
 ✓ scenario 2 ... 17ms
 ✓ scenario 3 ... 45ms
 ✓ scenario 4 ... 9ms
 ✓ scenario 5 ... 54ms
 ✓ scenario 6 ... 16ms
 ✓ scenario 7 ... 20ms
 ✓ scenario 8 ... 5ms
 ✓ scenario 9 ... 9ms
 Test Files  1 passed (1)
      Tests  9 passed (9)
```
No unhandled rejections, no open-handles warnings, no logger output.

## README summary

Created repo-root `README.md` in Chinese (commands/paths/code verbatim). Includes:
- Purpose and links to spec (`docs/superpowers/specs/2026-12-14-claude-code-web-cockpit-design.md`) and plan (`docs/superpowers/plans/2026-12-14-claude-code-web-cockpit.md`).
- Requirements: Windows 11, Node >=22.12, local proxy auth in `~/.claude/settings.json` (`ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN`), startup self-check note.
- Install (`npm install`, optional `npm run smoke`).
- Dev workflow `npm run dev` → `http://127.0.0.1:5173` (proxied to 3000).
- Local use `npm run build && npm start` → `http://127.0.0.1:3000`, `PORT` override (PowerShell example), port-in-use message.
- Scripts table with all real scripts from `package.json`: `dev`, `dev:server`, `dev:web`, `start`, `build`, `typecheck`, `test`, `test:web`, `lint`, `smoke`.
- Architecture in exactly 5 bullets (Fastify+ws single process / SDK streaming-input runtime manager with warm cap, idle/no-client release, queue & interrupt / SDK-helper-only discovery & state file without transcripts / shared bootstrap & permission broker / read-only FsService root containment).
- Security model: loopback `127.0.0.1` only, no auth, no auto-approval, `bypassPermissions` not persisted, read-only roots, no external requests.
- Known limitations: all 5 required items (SDK sessions missing from terminal `/resume` picker → `claude --resume <id>`; simultaneous web/terminal writes may lose transcript messages; terminal→web resume undetectable; no file edits/watchers; server restart loses in-flight turns).
- Manual checklist 13 items copied verbatim from the brief, marked as requiring real local proxy/browser.

## Merge gate output

Command: `npm run lint && npm run typecheck && npm test && npm run build` — all exited 0.
- `npm run lint` (`eslint .`): PASS, no output.
- `npm run typecheck` (tsconfig server/shared/tests + web): PASS, no output.
- `npm test`:
  - server: 16 test files passed, 157 tests passed (includes 9 new integration tests).
  - web: 16 test files passed, 145 tests passed.
  - Total automated: 32 test files, 302 tests passed. No unhandled rejection or open-handles warnings; no harness output noise.
- `npm run build`: typecheck PASS + Vite build PASS (2866 modules, built in 6.57s). Pre-existing Vite chunk-size warning only (chunks >500 kB); not a failure.

Logs saved under `.superpowers/sdd/2026-12-14-claude-code-web-cockpit/task-16-{lint,typecheck,test,build,focused,red}.log`.

## Manual end-to-end checklist status

NOT EXECUTED (all 13 items remain a human verification step). This environment is non-interactive, has no browser automation/UI session, and no real local proxy at port 3425; context explicitly forbids faking it. I did not start the real server for a health curl because doing so would invoke real SDK `listSessions` against the user's actual `~/.claude` and `~/.less-claude-web` state, outside the test-isolation boundary. No manual item is claimed as passed; items 1–13 must be run by a human with the local proxy running and browser open at `http://127.0.0.1:5173` (dev) or `http://127.0.0.1:3000` (build+start).

## Concerns

1. Manual checklist (Step 7, 13 items) unexecuted due to non-interactive environment; remains required human verification before release.
2. No RED→GREEN gap fix occurred: the integration suite passed on first run (all wiring already present). The brief's Step 2 "FAIL for wiring gaps" could not be truthfully demonstrated; no assertions were weakened and no code was changed to manufacture a failure.
3. The brief's exact focused command `npm test -- tests/server/app-integration.test.ts` exits 1 because the root `test` script chains server and web vitest runs and npm appends the path filter to the final (web) command. Server tests still run and pass, and the unargumented `npm test` merge gate passes both configs. Left `package.json` unchanged per scope guidance.
4. Vite build prints a chunk-size warning (>500 kB chunks) on `npm run build`; pre-existing and non-blocking (exit 0).
