# Task 11 报告：Web 脚手架、API/WS 客户端、Store 与格式化工具

**Status: DONE_WITH_CONCERNS** — one deliberate deviation from the brief's literal Interfaces (vitest `include` glob, see Deviations); all gates green.

**Commit:** `0d99336 feat: Web 前端脚手架与全局状态` (16 files, +1608/−2; `git add package.json web` only)

## What was implemented

### Step 1 — scaffold + scripts
- `web/index.html` — title `Claude Code 驾驶舱`, `/src/main.tsx` entry.
- `web/vite.config.ts` — `root` = `fileURLToPath(new URL('.', import.meta.url))`, plugins `react()` + `tailwindcss()`, dev port 5173, proxy `/api` → `http://127.0.0.1:3000`, `/ws` → `ws://127.0.0.1:3000` with `ws: true`, `build.outDir: 'dist'` (→ `web/dist`, matching `server/config.ts` `webDistDir`).
- `web/tsconfig.json` — extends `../tsconfig.json`; `lib: ['ES2022','DOM','DOM.Iterable']`, `jsx: 'react-jsx'`, `types: ['vite/client','node']`; includes `src`, `vite.config.ts`, `../shared`.
- `web/vitest.config.ts` — `react()` plugin, jsdom, `root` = repo root (`new URL('..', ...)`), `setupFiles: ['web/src/test-setup.ts']` (RTL `cleanup` in `afterEach`). Include glob: see Deviations.
- `web/src/test-setup.ts` — `afterEach(cleanup)` from RTL.
- `web/src/styles.css` — `@import "tailwindcss";` + dark tokens on `:root` (frontend-design pass, below).
- `web/src/main.tsx`, `web/src/App.tsx` — three-pane skeleton placeholder (static, Chinese copy per spec 6.6: 侧栏搜索/新建、中间会话头/空状态/输入区、右侧文件树/预览). No store wiring yet (Tasks 12–15).
- `package.json` scripts — exactly the six brief entries (`dev`, `dev:web`, `build`, `typecheck`, `test`, `test:web`) added/modified; `dev:server`, `start`, `lint`, `smoke` untouched. No dependency changes; `npm install` never run.

### Step 7 — clients + store
- `web/src/api.ts` — all six brief signatures. `ApiError` (exported) carries `status` + Chinese message; maps server error codes (`bad_request`→请求参数无效, `unknown_session`→会话不存在…, `fs_error`…) with fallback `请求失败（${status}）：…`; fetch failure → status 0 + 连接失败文案. Query flags sent as `0`/`1` matching server `parseFlag`; params URL-encoded. `rawFileUrl(root, path)` → `/api/fs/file?root=…&path=…&raw=1`.
- `web/src/ws.ts` — `WsStatus`/`WsClientOptions`/`WsClient` exactly per brief. Reconnect delays `[1000,2000,4000,8000,10000]` (clamped at last), `attempt` reset to 0 on every successful `open`; every open (first and reopen) sets status `open` → `onStatus('open')`; `send` drops unless status is `open`; `createSocket` injection; default URL derived at connect time from `location` as `ws(s)://location.host/ws` (uses `WS_PATH` from shared). User `close()` detaches handlers, clears timer, never reconnects; stale-socket guards (`this.socket !== socket`) on all handlers; non-object/invalid JSON frames ignored; store/ws modules have no import-time side effects.
- `web/src/store.ts` — `AppStoreState` + `useAppStore` (zustand 5) exactly per brief; `applyEvent` is a pure switch, `default:` silently ignores unknown types (no throws), immutable updates, id-based dedupe. Literal brief rules: bootstrap replaces lists + pending maps (informational fields ignored); `session_state` merges only into known sessions (flat list **and** project groups) and ignores unknown ids; user/assistant/tool_result append-if-absent; `assistant_message` always clears streaming; `stream_delta` resets on `messageId` change, appends per `blockIndex`/kind (pads skipped indices); permission/question add by `requestId`, `permission_resolved` deletes; `result` appends turn_result, clears streaming, status idle for `success`/`interrupted` else `error`; `error` appends `system` note (`level:'error'`) when `sessionId` exists and sets status `error` only for `runtime_error`; `sessions_updated` replaces lists without touching `selectedSessionId`. `setHistory` replaces; `prependHistory` prepends only not-yet-present page items and updates offset/total/hasMore; `mergeHistory` = deduped page items first, then existing live items absent from the page, each exactly once.

### format.ts
`relativeTime` (<60s 刚刚 / 分钟 / 小时 / 天, future clamped), `formatBytes` (B integer, KB+ one decimal), `formatCost` (`$` + `toFixed(4)`), `formatDuration` (seconds one decimal). All pinned values verified.

## TDD evidence (RED → GREEN)

| Step | Command | Result |
|---|---|---|
| 3 RED (format) | `npm run test:web -- web/src/format.test.ts` | **FAIL** `Failed to resolve import "./format" from "web/src/format.test.ts"` … `Test Files 1 failed (1)` exit 1 |
| 4 GREEN (format) | same | `Test Files 1 passed (1)` / `Tests 10 passed (10)` exit 0 |
| 6 RED (store/ws) | `npm run test:web -- web/src/store.test.ts web/src/ws.test.ts` | **FAIL** `Test Files 2 failed (2)` / `Tests no tests` (import resolution) exit 1 |
| 8 GREEN (all web) | `npm run test:web` | `Test Files 3 passed (3)` / `Tests 30 passed (30)` exit 0 |

**First include-glob attempt (before RED):** the brief's literal `include: ['web/src/**/*.test.ts(x)']` printed `include: web/src/**/*.test.ts(x)` then `No test files found, exiting with code 1` — picomatch treats `(x)` as a literal group, so it only matches `.tsx`, never `.ts`. See Deviations.

## Final gates (Step 9)

- `npm run build` → exit 0 (runs `typecheck` first, then `vite build`): `web/dist/index.html 0.40 kB`, assets emitted, `✓ built in 1.23s`.
- `npm run lint` → exit 0 (no output).
- `npm run typecheck` → exit 0 (both `tsc -p tsconfig.json` and `tsc -p web/tsconfig.json`).
- `npm test` → exit 0: server **15 files / 148 tests** + web **3 files / 30 tests** (baseline before work was 15/148, unchanged).
- Baseline sanity before starting: `npm test` → 15/148, exit 0.

## Files changed

Created (all under `D:\Documents\GitHub\less-claude-web\web\`): `index.html`, `vite.config.ts`, `tsconfig.json`, `vitest.config.ts`, `src/test-setup.ts`, `src/main.tsx`, `src/App.tsx`, `src/styles.css`, `src/format.ts`, `src/format.test.ts`, `src/api.ts`, `src/ws.ts`, `src/ws.test.ts`, `src/store.ts`, `src/store.test.ts`.
Modified: `D:\Documents\GitHub\less-claude-web\package.json` (scripts only).
Not touched: `shared/`, `server/`, root configs, `.superpowers/` (its pre-existing modifications left unstaged).

## frontend-design skill

Loaded via Skill tool **before** writing `styles.css`/`main.tsx`/`App.tsx` (as mandated). What it changed in the output:
- Rejected the clichéd defaults (near-black + acid green, cream + serif + terracotta, identical rounded cards, tracked-out caps labels): chose a **blue-tinted instrument-panel** dark theme — `--bg #0f141b`, surfaces `#151b24`/`#1a212c`, hairline `#242d3a`, text `#d8dee9`, single accent `#6c9bff` reserved for focus/selection, with saturated color spent only on semantic status dots (`--ok/--warn/--err`).
- Type: system sans + CJK stack for UI, monospace stack for paths/ids; no decorative eyebrows or all-caps labels.
- Layout: CSS grid `260px / 1fr / 320px`, panes scroll independently; structure carried by hairline borders, not shadows/radius. Skeleton copy is plain Chinese user-facing language (选择一个会话…, 搜索会话…, Enter 发送), placeholder bars only where real content will land.

## Self-review findings (fixed during implementation)

1. `WS_PATH` was initially imported as `import type` while used as a value → would have been erased and thrown at runtime; fixed to a value import before commit.
2. `ws.ts`/`api.ts` initially imported `../shared/types` (resolves to `web/shared`) instead of `../../shared/types`; caught by the WS suite in Step 8, fixed.
3. Unused `session` params in store patch closures → removed (kept lint clean).
4. Verified `(0.01234).toFixed(4) === '0.0123'` and `(12.345).toFixed(1) === '12.3'` in Node before relying on rounding.

## Deviations from the brief (1)

- **`web/vitest.config.ts` include:** brief says `include: ['web/src/**/*.test.ts(x)']`; that literal matches only `*.test.tsx` (picomatch `(x)` = literal `x`), so `format.test.ts`/`store.test.ts` were invisible ("No test files found"). Changed to `include: ['web/src/**/*.test.{ts,tsx}']` — same intent (all `web/src` tests, filters resolve from repo root), correct for both extensions. Everything else in the brief's Interfaces section is literal.

## Concerns

- The include-glob deviation above is the only spec deviation; flag it in review in favor/against restoring a literal (a literal that runs `.ts` tests does not exist in this glob dialect — `ts?(x)` would be the other option).
- `App.tsx` is intentionally a static placeholder (no store/WS wiring) per Step 1; Tasks 12–15 replace it.
- Store ambiguity resolutions (documented above, none pinned by tests): `session_state` also merges into project groups; `permission_resolved` clears the id from both pending maps; `prependHistory` preserves existing item order when a page id already exists.
- Not exercised manually in a browser (Task 16's manual checklist covers that); build artifact and dev proxy configs verified by build/typecheck only.
