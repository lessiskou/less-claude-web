# Task 1 Report: Scaffold, config, health endpoint, real-SDK smoke check

## What was implemented

- `package.json` / `package-lock.json`: private ESM package, `engines.node >=22.12.0`, all pinned dependencies/devDependencies from Global Constraints, and exactly the Task 1 scripts (`dev:server`, `start`, `test`, `typecheck`, `lint`, `smoke`). `npm install` succeeded: 483 packages, no peer conflicts.
- `tsconfig.json`: ES2022, ESNext, Bundler resolution, strict, `noUncheckedIndexedAccess`, noEmit, node types; includes server/shared/tests/scripts/vitest config.
- `vitest.config.ts`: node environment, `tests/server/**/*.test.ts`, 15000 ms timeout.
- `eslint.config.js`: flat config; JS recommended for config files, typescript-eslint recommended for TS/TSX, Node globals for server/tests/scripts, browser globals for `web/src`, ignores node_modules/web/dist/coverage.
- `server/config.ts`: `Config` and `loadConfig(env, opts)` (127.0.0.1 host, PORT 1..65535 with default 3000, repoRoot discovered from `import.meta.url` upward to package.json, homeDir/repoRoot overridable, derived state/settings/webDist paths); `checkProxySettings` that never throws on missing/corrupt/absent env keys; server-only constants `IDLE_RELEASE_MS`, `WARM_RUNTIME_LIMIT`, `NO_CLIENT_RELEASE_MS`, `LIST_REFRESH_MS`, `SWEEP_INTERVAL_MS`, `TEXT_PREVIEW_LIMIT_BYTES`, `TOOL_RESULT_PREVIEW_CHARS`, `WRITE_PREVIEW_CHARS`. `HISTORY_PAGE_SIZE` / `WS_PATH` intentionally not exported here.
- `server/app.ts`: `buildApp(config)` Fastify instance with `GET /api/health -> { ok: true }`. Config is accepted but not needed by the health route yet (`void config` with a comment; Task 9 replaces this with `buildApp(context)`).
- `server/index.ts`: parses `--dev`, loads config, awaits proxy self-check and logs one warning when not found, listens on `127.0.0.1:<port>`, logs the URL on success, prints the exact EADDRINUSE Chinese message and exits 1.
- `scripts/smoke-sdk.ts`: real SDK `query()` with client-generated UUID `sessionId`, `systemPrompt` claude_code preset, `permissionMode: 'dontAsk'`, `maxTurns: 1`; captures system/init (`session_id`, `model`, `apiKeySource`) and result (`subtype`, `is_error`); then `getSessionInfo` + `getSessionMessages`. Exits 1 unless result `is_error === false`, init `session_id` equals the preassigned UUID, info is found, and history length >= 2. Includes a 90 s timeout and the spec's fallback ladder (A: `options.env` from `~/.claude/settings.json`; B: `pathToClaudeCodeExecutable` from PATH; plus the combined A+B variant). A session-id mismatch stops immediately as protocol-level BLOCKED.

## What was tested and results

1. TDD config test: RED then GREEN, 3/3 tests pass.
2. TDD health test: RED then GREEN, 1/1 test passes.
3. Full gate `npm run lint && npm run typecheck && npm test`: all pass (2 test files, 4 tests).
4. Real SDK smoke `npm run smoke`: exit 0 on the plain/default configuration. No fallback was needed.
5. Manual server boot: `PORT=3917 npm run start` logged `Claude Code Web 驾驶舱已启动: http://127.0.0.1:3917`; `curl /api/health` returned HTTP 200 `{"ok":true}`; server stopped afterwards.
6. EADDRINUSE path: with port 3918 occupied, `PORT=3918 npm run start` printed `端口 3918 已被占用，请关闭占用进程或设置 PORT 后重试。` and exited 1.

### Smoke output

```
npm notice run less-claude-web@0.1.0 smoke
npm notice run tsx scripts/smoke-sdk.ts
backend=default
init session_id=a0ff288e-b812-422a-9ac1-d462af5db3e0 model=volcengine/deepseek-v4.1-flash[1m] apiKeySource=none
result subtype=success is_error=false
sessionInfo=found messages>=2 (count=3)
Smoke 通过（backend=default）
EXIT_CODE=0
```

The init `session_id` equals the client-preassigned UUID (the script asserts equality before printing the pass line). `apiKeySource=none` is expected for the local proxy + auth-token setup.

## TDD Evidence

### RED (config)

Command: `npm test -- tests/server/config.test.ts`

```
 ❯ tests/server/config.test.ts (0 test)
 FAIL  tests/server/config.test.ts [ tests/server/config.test.ts ]
Error: Cannot find module '../../server/config' imported from .../tests/server/config.test.ts
 Test Files  1 failed (1)
      Tests  no tests
```

Expected: module did not exist yet.

### GREEN (config)

Command: `npm test -- tests/server/config.test.ts`

```
 Test Files  1 passed (1)
      Tests  3 passed (3)
```

### RED (health route)

Command: `npm test -- tests/server/app.test.ts`

```
 ❯ tests/server/app.test.ts (0 test)
 FAIL  tests/server/app.test.ts [ tests/server/app.test.ts ]
Error: Cannot find module '../../server/app' imported from .../tests/server/app.test.ts
 Test Files  1 failed (1)
      Tests  no tests
```

Expected: `server/app.ts` did not exist yet.

### GREEN (health route)

Command: `npm test -- tests/server/app.test.ts`

```
 Test Files  1 passed (1)
      Tests  1 passed (1)
```

### GREEN (full gate)

Command: `npm run lint && npm run typecheck && npm test`

```
eslint . (no findings)
tsc --noEmit (no findings)
 Test Files  2 passed (2)
      Tests  4 passed (4)
GATE_EXIT=0
```

## Files changed (commit e509953)

- package.json
- package-lock.json
- tsconfig.json
- vitest.config.ts
- eslint.config.js
- server/config.ts
- server/app.ts
- server/index.ts
- scripts/smoke-sdk.ts
- tests/server/config.test.ts
- tests/server/app.test.ts

`docs/superpowers/plans/` remains untracked and was not committed; `.superpowers/` is ignored scratch.

## Self-review findings

- The brief's health-test snippet imported `describe` without using it; ESLint flagged it. Removed the unused import only (no behavior change), then re-ran lint/typecheck/tests.
- `buildApp(config)` cannot yet consume config for the health route; used a commented `void config` so lint/typecheck stay green until Task 9's `buildApp(context)` rewrite. No extra routes/decorators were added.
- Added a combined `settings-env + claude-executable` fallback attempt beyond A and B as a last resort; it was not used because the default attempt passed.
- Smoke assertions are exactly those required; no weakening.

## Issues / concerns

- None blocking. Environment Node is v24.21.0 / npm 12.2.0 (plan verified on 22.23.5 / 10.9.9); engines `>=22.12.0` is satisfied and all commands passed.
- The smoke run created a real transcript under `~/.claude/projects/...` (outside the repo), by design.

## Fix round 1 (commit 77374d1)

### What changed

- `scripts/smoke-sdk.ts` now drives the SDK in production-shaped streaming-input mode:
  - `prompt` is an async generator (`createInputStream`) yielding one `SDKUserMessage` with `uuid: clientMessageId` (fresh `randomUUID()`), `message: { role: 'user', content: '只回复 OK，不要调用工具。' }`, `parent_tool_use_id: null`; the input stream stays open after the yield and is released after the result arrives.
  - Options now include `cwd`, `systemPrompt: { type: 'preset', preset: 'claude_code' }`, `includePartialMessages: true`, `allowDangerouslySkipPermissions: true`, `permissionMode: 'dontAsk'`, `maxTurns: 1`, `sessionId`, `abortController`; `settingSources` remains omitted. Message collection stops at the first `result`.
  - New load-bearing assertion: the history user message's `uuid` must equal the client-generated `clientMessageId`. On mismatch the script prints the observed user-message UUIDs and message shapes and stops as a protocol-level BLOCKED condition rather than weakening the check.
  - `getSessionInfo` and `getSessionMessages` are wrapped in the same 90 s `withTimeout` race and abort the query controller on timeout.
  - Prints `preassigned sessionId=...`, `init session_id=...`, and an explicit `session_id match=YES|NO` line, plus the `clientMessageId` and `history user uuid=... uuid match=YES` line.
  - Removed the extra combined `settings-env+claude-executable` fallback; only the spec's A (`settings-env`) and B (`claude-executable`) remain.
- `tests/server/config.test.ts` adds the token-only proxy assertion: `{ env: { ANTHROPIC_AUTH_TOKEN: 'x' } }` yields `{ found: true }` with `baseUrl` undefined.
- One typecheck fix during implementation: `SDKUserMessage.uuid` requires Node's branded `UUID` type, so the input parameter is typed `UUID` from `node:crypto` instead of `string`.

### Covering tests and commands

`npm run smoke` (real SDK, streaming input, default backend; no fallbacks needed):

```
backend=default
preassigned sessionId=658d121b-884e-4734-be96-18081f6cdec3
init session_id=658d121b-884e-4734-be96-18081f6cdec3 model=volcengine/deepseek-v4.1-flash[1m] apiKeySource=none
session_id match=YES
result subtype=success is_error=false
clientMessageId=b415420c-4227-4e86-844b-26a359e36cd4
history user uuid=b415420c-4227-4e86-844b-26a359e36cd4 uuid match=YES
sessionInfo=found messages>=2 (count=2)
Smoke 通过（backend=default）
EXIT_CODE=0
```

`npm test -- tests/server/config.test.ts tests/server/app.test.ts`:

```
 Test Files  2 passed (2)
      Tests  4 passed (4)
```

`npm run lint && npm run typecheck && npm test`:

```
eslint . (no findings)
tsc --noEmit (no findings)
 Test Files  2 passed (2)
      Tests  4 passed (4)
GATE_EXIT=0
```

### Commit

- 77374d1 `test: 冒烟改用 streaming input 并校验用户消息 UUID` (new commit; e509953 not amended)

### Concerns

- None blocking. The deferred minors from the review (package-lock registry mirror and PATHEXT fallback details) were intentionally not changed in this round.

