# Final-review fix wave report — I1–I5

- Date: 2026-12-15
- Implementer: fix-wave agent `a40311275ee55d0ae` (fresh re-dispatch after `a249780b0cc935ee1` died on API 402 with no work landed)
- Base: `f38abe9` (ledger-only chores; code identical to `c72be4e`, the head the final review saw)
- Commit: `11e118f` — `fix: 终审修复波 I1-I5（历史合并顺序、会话草稿隔离、错误运行时释放、runtimeActive 上报、WS 升级校验）`
- Process: TDD — all five regression tests written first, RED captured on the pre-fix code (exact failure reasons match each defect), then fixes in the owning code, then GREEN, then the full merge gate.
- Scope: code + tests only; `.superpowers/` brief modifications left unstaged; package.json/package-lock.json untouched; ruling-mandated WS open sequence in App.tsx untouched (App.test.tsx 3 ruling tests still pass — 4/4 in that file).

## I1 — mergeHistory reordered previously loaded older history

**What changed**

- `web/src/store.ts:33` — new state `loadedHistoryIds: Record<string, ReadonlySet<string>>` (per-session ids covered by loaded history pages), initialized at `store.ts:143`.
- `web/src/store.ts:348-360` — `setHistory` resets the window to the page's ids (fresh window).
- `web/src/store.ts:362-381` — `prependHistory` records the whole page's ids into the window (so live items whose id later appears in an older page are reclassified as history).
- `web/src/store.ts:381-418` — `mergeHistory` rewrite: dedupes the fetched page into `pageItems`; partitions existing items into `olderLoaded` (id in the loaded window, not in the page → placed BEFORE the page) and `liveItems` (never part of a loaded page → stay AFTER the page). Result order: `[...olderLoaded, ...pageItems, ...liveItems]`. History entry offset keeps the loaded floor when older pages were loaded: `offset = min(page.offset, prevEntry.offset)` (else `page.offset`), and `hasMore = offset > 0` (matches server semantics in `history-service.ts:76`), so 加载更早 does not reappear after a reselect/reconnect and cannot corrupt the order. Window updated to `loaded ∪ pageIds`.
- Folded review Minor 1: `mergeHistory` also sets `streaming[sessionId] = null` (stale streaming buffer cleared when the reconnect/reselect history fetch completes).

**Tests** (`web/src/store.test.ts`, +3, beforeEach reset gains `loadedHistoryIds: {}`)

- `重选/重连再次 mergeHistory 时保持已加载更早分页的时间顺序，加载更早按钮不重现` — latest page → prependHistory older → merge latest again; asserts ids `['m0','m1','m2','m3']` and entry `{offset:0, hasMore:false}`.
- `重连 mergeHistory 把直播新消息保持在最新页之后` — same flow plus a live item; asserts `['m0','m1','m2','m3','m4']`.
- `mergeHistory 清空该会话残留的流式缓冲（重连后不显示陈旧流式气泡）`.

**RED** — `npx vitest run --config web/vitest.config.ts web/src/store.test.ts` → `Tests 3 failed | 11 passed (14)`; failures were exactly the defects: order became `[m2,m3,m0,m1]` (and `[m2,m3,m0,m1,m4]` with a live tail) and streaming buffer survived merge.

**GREEN** — same command → 14/14 pass (combined with App.test.tsx: `Test Files 2 passed (2), Tests 18 passed (18)`).

## I2 — Composer draft shared across sessions

**What changed**

- `web/src/App.tsx:425` — `<Composer key={selectedSessionId ?? 'none'} …>` (same key pattern as FilePanel at App.tsx:445). Remount resets the component-local draft `text`, `warningOpen`, and `pendingTextRef` on every session change, so a draft typed in session A can no longer be sent into session B's context.

**Test** (`web/src/App.test.tsx`, +1, plus `webSession` factory and `screen`/`userEvent` imports)

- `切换会话后草稿清空，不会误发到新会话` — seeds two sessions via the mocked bootstrap payload (no cwd, so the partial `./api` mock stays safe), types a draft while session 甲 is selected, clicks 会话乙 in the sidebar, asserts `selectedSessionId === 's2'` and the textarea is empty.

**RED** — `npx vitest run --config web/vitest.config.ts web/src/App.test.tsx` → `Tests 1 failed | 3 passed (4)`; failure: `expected '甲会话的草稿' to be ''`. The 3 pinned ruling tests (WS open sequence) still passed.

**GREEN** — 4/4 pass (pinned ruling tests included).

## I3 — Errored runtimes never released

**What changed**

- `server/runtime/manager.ts:306-311` — new predicate `isReleasableStatus(status)`: `idle` or `error` (an error status implies the turn ended; a live turn is always `running`/`waiting_permission`).
- `server/runtime/manager.ts:310-321` — `releaseAllIdle` (no-client 30s release) now releases idle AND errored runtimes, with the same re-check under the session lock.
- `server/runtime/manager.ts:323-341` — `sweep` uses the same predicate + `lastActivityAt` cutoff, re-checked under the lock.
- `server/runtime/manager.ts:496-522` — `enforceWarmLimit` skips only `running`/`waiting_permission`; errored (and idle) runtimes are eviction candidates, so the warm cap can always make room.
- Release of an errored runtime goes through the normal `releaseRuntime` (input queue closed → iterator ends → abort), so no 5s stall; the emitted `session_state` reports `idle`/`external` with `runtimeActive:false` and the runtime entry is removed. Manager test 610-639 semantics (`runtimeActive:false` for inactive errored runtimes) are unaffected — that path (`setPermissionMode` refusal) does not touch release logic.

**Tests** (`tests/server/manager.test.ts`, +3)

- `sweeps an errored runtime after the idle timeout but not before` — sweep at +14 min keeps it, +15 min releases it, abort signal set, final `session_state` `idle/runtimeActive:false`.
- `releases an errored runtime with the no-client release` — `setClientCount(0)` → 29 999 ms keeps it, +1 ms releases.
- `evicts an errored runtime when enforcing the warm cap` — errored runtime (oldest activity) + 5 idle runtimes + a 7th create → the errored entry is evicted, not an idle one.

**RED** — `npx vitest run --config vitest.config.ts tests/server/manager.test.ts` → `Tests 3 failed | 19 passed (22)`: sweep/no-client tests timed out on `getInfo(...) === null` (error entry never released), eviction test `expected [ 'cap-err', 'cap-idle-1', … ] to not include 'cap-err'`.

**GREEN** — 22/22 pass (combined with session-catalog + app: `Test Files 3 passed (3), Tests 41 passed (41)`).

## I4 — SessionCatalog reported runtimeActive:true for inactive errored runtimes

**What changed**

- `server/session-catalog.ts:14-24` — `RuntimeSessionLite` gains required `runtimeActive: boolean` (server-internal type, not a wire DTO; `SessionSummary` untouched).
- `server/session-catalog.ts:262` — `summarizeEntry`: `runtimeActive: runtime !== undefined ? runtime.runtimeActive : false` (was `runtime !== undefined`).
- `server/session-catalog.ts:310` — `summarizeRuntimeOnly`: `runtimeActive: runtime.runtimeActive` (was hard-coded `true`).
- `server/runtime/manager.ts:19-22` — `RuntimeInfo` no longer redeclares `runtimeActive` (inherited from the lite base); `getInfo` returns `buildLite` directly (`manager.ts:107-111`); `buildLite` populates `runtimeActive: runtime.runtimeActive` (`manager.ts:414`). The manager is now the single source of this flag on the lite interface, so catalog summaries agree with `manager.getInfo` — restoring Ruling 49's UI guarantee (bypass option disabled / handoff shows the `claude --resume` command for an errored, query-dead runtime).

**Tests** (`tests/server/session-catalog.test.ts`, +1; all 5 seeded lite literals updated with `runtimeActive: true` for active runtimes)

- `reports runtimeActive:false for errored inactive runtimes in overlay and runtime-only summaries` — covers both paths: `ext1` (has an SDK catalog entry → overlay) and `err-only` (runtime-only), via `getSessions` and `findSession`.

**RED** — `npx vitest run --config vitest.config.ts tests/server/session-catalog.test.ts` → failure: `expected { sessionId: 'ext1', … } to match object { status: 'error', runtimeActive: false }` with `+ "runtimeActive": true`.

**GREEN** — session-catalog 12/12, app.test 5/5, manager 22/22 (41 total).

## I5 — WS upgrade accepted any Origin/Host

**What changed**

- `server/app.ts:11` — `LOOPBACK_HOSTNAMES = { '127.0.0.1', 'localhost', '::1' }` (any port allowed, covering app origin `127.0.0.1:3000`, `localhost:3000`, and the Vite dev proxy origin `http://localhost:5173` / `http://127.0.0.1:5173` with preserved Host `127.0.0.1:5173`).
- `server/app.ts:14` — `isLoopbackHostname` (brackets stripped for IPv6, case-insensitive).
- `server/app.ts:28-50` — exported `isAllowedUpgrade({host, origin})`: Host header required and its hostname must be loopback (blocks DNS rebinding); `Origin` absent → allowed (non-browser CLI clients); `Origin` present → must parse as a URL with a loopback hostname (`null` / garbage / foreign origins rejected).
- `server/app.ts:102-113` — the HTTP `upgrade` handler now calls `isAllowedUpgrade` (via `firstHeaderValue` at app.ts:18 for array-typed headers) and destroys the socket otherwise; the `/ws` path check is unchanged. Binding constraint "no auth" untouched — this is loopback-server hardening, not user authentication.

**Tests**

- `tests/server/app.test.ts` (+2, new `WS upgrade Host/Origin 校验` describe): pure-function matrix — allowed: dev origin, app origin, localhost, no Origin; rejected: foreign origin, rebinding Host, `origin: 'null'`, malformed origin, missing Host, empty headers.
- `tests/server/app-integration.test.ts` (+2, new `WS upgrade Host/Origin 校验（真实套接字）` describe with `probeUpgrade` (ws client) and `rawUpgradeAccepted` (hand-built HTTP/1.1 upgrade request) over a real `app.listen({port: 0})`): allowed = `http://localhost:5173` Origin, `http://127.0.0.1:3000` Origin, absent Origin — each completes the handshake and receives the automatic bootstrap; rejected = `http://evil.example.com` Origin and `Host: evil.example.com` upgrade (positive control: `Host: 127.0.0.1` and `Host: localhost:3000` upgrades still complete). This also closes the Task 16 ledgered coverage gap ("actual WS upgrade/serialization path not integration-covered").

**RED** — `npx vitest run --config vitest.config.ts tests/server/app-integration.test.ts` → `Tests 2 failed | 9 passed (11)`: evil origin probe got `{opened: true, bootstrapReceived: true}` (arbitrary page could drive the cockpit) and `rawUpgradeAccepted(port, 'evil.example.com')` returned `true`. `app.test.ts` unit tests failed with `TypeError: isAllowedUpgrade is not a function` (export absent).

**GREEN** — app-integration 11/11 pass.

## Gate (full merge gate, chained, after all fixes)

`npm run lint && npm run typecheck && npm test && npm run build` → **GATE_EXIT=0**

- lint: clean.
- typecheck: clean (one interim failure `TS2304: Cannot find name 'ManagedStatus'` in manager.ts was caught and fixed by importing the type).
- `npm test`: server **16 files / 165 tests** (was 157, +8) + web **16 files / 149 tests** (was 145, +4) = **314 tests, 0 failures** (was 302). Output pristine: 0 matches for unhandled / open handle / FAIL across the whole chained log.
- `npm run build`: exit 0, only the known pre-existing Shiki >500 kB chunk warning (index 617 kB).

## Residual risks / concerns

1. `mergeHistory` keeps the loaded window in client memory per session; entries for sessions that vanish from the list are stale but harmless (map keyed by session id, bounded by history usage).
2. With I3, an errored session is swept to `idle` after 15 min of inactivity (and released 30 s after the last client leaves); the error system note stays in the transcript, but the list status becomes 空闲 rather than 出错 after release — intended per the review directive ("violates the spec's idle/no-client release intent"), noted so it isn't mistaken for a regression.
3. Host/Origin validation rejects loopback aliases beyond `127.0.0.1`/`localhost`/`::1` (e.g. custom hosts-file names pointing at loopback). With `config.host` hard-bound to `127.0.0.1` this only affects unusual local setups; documented in the code comment.
4. I5's rule allows any loopback port for Origin/Host (documented decision per controller note); the browser threat model (cross-origin pages / DNS rebinding) is fully covered since those present non-loopback hostnames.
5. Deferred minors from the final review were not touched (queued-bubble-after-interrupt, handoff modal error hidden, raw MIME inline, runtime_error overwrites status, npmmirror lockfile, duplicated helpers, etc.).

## Committed files (commit `11e118f`, 11 files, +546/−32)

- server/app.ts
- server/runtime/manager.ts
- server/session-catalog.ts
- tests/server/app-integration.test.ts
- tests/server/app.test.ts
- tests/server/manager.test.ts
- tests/server/session-catalog.test.ts
- web/src/App.test.tsx
- web/src/App.tsx
- web/src/store.test.ts
- web/src/store.ts

Not staged (per instructions): `.superpowers/sdd/2026-12-14-claude-code-web-cockpit/task-{11,12,13}-brief.md` (pre-existing modifications), this report file, and the plan copy.
