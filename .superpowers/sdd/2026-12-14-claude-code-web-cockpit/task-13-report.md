# Task 13 Report — Conversation UI: header, message stream, tool cards, composer

**Status:** DONE
**Commit:** `cfcf974` — `feat: 对话区、流式消息与输入队列` (8 files, exactly the Step 10 list)

## What was implemented

### `web/src/components/MessageList.tsx` + `web/src/components/ToolCard.tsx`
- Props exactly as the brief specifies (`sessionId/items/streaming/loadingEarlier/hasMore/onLoadEarlier`).
- User bubbles (right-aligned, accent-soft), assistant text via `react-markdown@10.1.0` + `remark-gfm@4.0.1` with per-element inline styles (no `styles.css` change — that file is outside the commit list). Markdown links render `target="_blank"` + `rel="noopener noreferrer"`.
- Thinking blocks in a React-controlled `<details>` with summary `思考过程` (React state + click handler intercepted only on `summary`, so browser and jsdom behave identically; content never depends on native UA details behavior).
- Tool results paired by `toolUseId` into the matching `ToolCard` (two-pass precompute: all `tool_use` ids first, so a result appearing before its call still pairs); unmatched results render as a small `工具结果` card (one per `toolUseId`). Tool cards render in original block order inside each assistant item.
- System notes styled by level (info/muted, warning/amber, error/red left rule); turn result muted footer `耗时 … · 费用 … · 轮次 …` with `已打断` prefix for `interrupted`.
- Auto-scroll only when within 80px of bottom (`NEAR_BOTTOM_PX`, tracked via `onScroll` ref, applied in effect on `items/streaming` change); `加载更早` button at top when `hasMore` (or while `loadingEarlier`, shown as `加载中…` disabled).
- Defensive rendering: every item/block validated by shape guards (`isToolUseLike`, `isToolResultLike`, typeof checks); unknown kinds, `null`, `undefined`, numbers inside `items` render nothing and never throw (pinned by test).
- `ToolCard`: header = mono tool name + one-line summary (Bash→`command`, Edit/Write/Read→`filePath`, else none) + status badge `运行中`(no result)/`完成`/`出错`(`isError`) + expand toggle (`aria-label` 展开详情/收起详情); expanded body = input JSON (`JSON.stringify` guarded) + result `<pre>` colored by `isError` + truncated note `结果已截断，仅显示前段内容。` when `truncated`.

### `web/src/components/Composer.tsx`
- Enter sends trimmed text with `generateId()` (default `crypto.randomUUID()`), Shift+Enter newline, Enter ignored while `event.nativeEvent.isComposing` (IME), whitespace-only ignored, text cleared on send.
- Running/waiting: send button reads `已排队`, hint `当前回合结束后发送` (+ `已排队 N 条` when `queuedCount>0`), Stop (`打断`) visible → `onInterrupt`.
- `session.status==='error'`: red `role="alert"` banner explaining a new message recreates the runtime via `resume`, with `恢复会话` button that focuses the textarea and does **not** auto-send.
- `source==='external'` && !`externalConfirmed`: first send opens dialog `该会话可能仍在终端运行，同时续写可能导致记录丢消息。`; `确认发送` → `onExternalConfirm()` then `onSend`; `取消` → neither, text kept. After confirm, subsequent sends go direct. Enter is swallowed while the dialog is open.
- Auto-grow textarea (34–180px); `disabled` or `session===null` disables typing/sending.

### `web/src/components/SessionHeader.tsx`
- Title, cwd (mono, title attr), source chip (网页/外部/内部), status text (运行中/等待审批/空闲/出错/外部) with status dot, session id (mono) + `复制` (`navigator.clipboard.writeText(sessionId)`).
- Model select `CLI 默认/fable/opus/sonnet/haiku` + free-text custom entry (commits on Enter/blur via `onSetModel`); absent model → select shows `CLI 默认`; a custom `session.model` shows in the custom input.
- Permission select with Chinese descriptions; absent `permissionMode` → placeholder option `未选择（首次发送按默认询问）`.
- Handoff (`在终端恢复`): busy (`running`/`waiting_permission`) → inline blocking text `先打断或处理审批后再交接`, no dialog; idle → modal with the simultaneous-writes warning; if `session.runtimeActive` → only `释放并交接` (`onReleaseForHandoff()`), command `claude --resume <sessionId>` + `复制命令` (clipboard) appears only after a subsequent prop update with `runtimeActive:false`; if not active → command shown immediately.
- Bypass: selecting `bypassPermissions` opens confirmation with checkbox `我明白这会跳过全部权限检查`; confirm button disabled until checked (handler also guards); non-bypass modes sent immediately; while `session.permissionMode==='bypassPermissions'` a persistent red `role="alert"` banner (`…全部权限检查已被跳过…`) shows; while `!session.runtimeActive` the bypass `<option>` is `disabled`, hint `发送一条消息后可在运行时中开启 bypass` shows, and a change event to bypass is ignored (no dialog, no send).

### `web/src/App.tsx` wiring (Step 9)
- **Ruling-mandated open sequence untouched**: on every WS `open` → `refresh_sessions` (current scope) → `fetchBootstrap`/`applyBootstrap` → if selected: `subscribe` → `fetchMessages` → `mergeHistory`. Verified unchanged by reading the final file; existing `App.test.tsx` still passes 3/3.
- Selection: `handleSelect` = `selectSession` + `loadSession`, where `loadSession` sends `subscribe` first, then `fetchMessages` + `mergeHistory` (same pattern as the open handler; live events during the fetch survive). `handleCreate` now also calls `loadSession` after `create_session` so a freshly created session is subscribed with the same ordering.
- Load earlier: `history.offset - HISTORY_PAGE_SIZE` (clamped ≥0) → `fetchMessages(id, { limit: HISTORY_PAGE_SIZE, offset })` → `prependHistory`; local `loadingEarlier` state guards re-entry (store has no action to set `history.loading` and the store is outside the commit list).
- Header/`SessionHeader`, body/`MessageList`, footer/`Composer` wired with `set_model` / `set_permission_mode` / `release_session` / `prompt` / `interrupt` / `confirmExternal` over the WS client; `disabled={connection !== 'open'}`.
- Task 14 slot: comment `{/* Task 14 插入点：权限请求 / 问题卡片（PendingRequests）。 */}` between MessageList and footer. Right file pane untouched.

## frontend-design skill
Invoked before writing/styling any component. Extended the existing blue instrument-panel tokens in `web/src/styles.css` (read-only — not in the commit list): hairline borders (`--line/--line-strong`), quiet surfaces (`--bg/--panel/--raised`), semantic colors only as small accents (badge/border/banner), mono (`--mono`) for ids/paths/commands/JSON, prose at 13.5px/1.7 with an ~84ch measure, user bubbles as the single accent moment. No second palette, no new CSS files, no `styles.css` modification.

## TDD evidence (RED → GREEN)

| Step | Command | Result |
|---|---|---|
| 1–2 MessageList RED | `npm run test:web -- web/src/components/MessageList.test.tsx` | **FAIL** — `Failed to resolve import "./MessageList"… Does the file exist?` (suite 0 tests) |
| 4 MessageList GREEN | same command | **PASS** — `Test Files 1 passed (1) / Tests 10 passed (10)` |
| 5–6 Composer RED | `npm run test:web -- web/src/components/Composer.test.tsx` | **FAIL** — `Failed to resolve import "./Composer"` (suite 0 tests) |
| 7 Composer GREEN | same command | **PASS** — `Tests 10 passed (10)` |
| 8 SessionHeader RED | `npm run test:web -- web/src/components/SessionHeader.test.tsx` | **FAIL** — `Failed to resolve import "./SessionHeader"` (suite 0 tests) |
| 9 SessionHeader GREEN | same command | **PASS** — `Tests 10 passed (10)` |

Test counts cover every brief assertion: markdown bold + link target/rel, thinking collapsed until summary toggle, tool card pairing (command visible → result after expand), orphan result, system error note, turn footer cost/duration, `已打断`, `加载更早` callback, malformed items never throw, streaming blocks; Enter/UUID, Shift+Enter, isComposing, whitespace, queue hint + Stop interrupt, error 恢复会话 focus-without-send, external confirm/cancel/confirmed paths; clipboard copy, busy blocking (both statuses), release-before-command flow, bypass checkbox + banner + immediate non-bypass + disabled-without-runtime, model/permission placeholders.

## Step 10 gates (all after final edit)

- `npm run test:web` → **10 files / 92 tests passed** (baseline was 62; +30 new).
- `npm run build` → typecheck + `vite build` OK (`✓ built in 390ms`, bundle emitted).
- `npm run lint` → clean (one iteration: removed unused `mutedNoteStyle` const).
- `npm run typecheck` → clean (both tsconfig projects).
- `npm test` (full) → **server 15 files/148 tests + web 10 files/92 tests, all passed**.

## Files changed
Created: `web/src/components/SessionHeader.tsx`, `MessageList.tsx`, `ToolCard.tsx`, `Composer.tsx`, `SessionHeader.test.tsx`, `MessageList.test.tsx`, `Composer.test.tsx`.
Modified: `web/src/App.tsx`.
Commit `cfcf974` contains exactly these 8 paths; `.superpowers/` (modified briefs + `progress.md`, not touched by me) left uncommitted.

## Self-review findings
- Open sequence verified byte-identical in final `App.tsx` (lines 87–119); `loadSession` mirrors it (subscribe → fetch → merge) and the pre-existing `App.test.tsx` ordering test still passes.
- `handleCreate` sends `subscribe` possibly before the server has processed `create_session`; verified `ws-hub.handleSubscribe` tolerates unknown sessions (only sets `subscribedSessionId`, replays nothing) — safe.
- Server `broadcast()` sends to all clients (subscribedSessionId currently only drives the subscribe replay), so no event loss either way; subscribe still required by the ruling for the session_state/pending-permission replay.
- MessageList tool-result pairing is order-independent (two-pass), orphan results deduped per `toolUseId`.
- Handoff copy asserts exact string `claude --resume s1`; clipboard stubbed per test (jsdom has no clipboard).

## Concerns (minor, non-blocking)
1. `Composer` disables sending while WS is not `open` (`disabled={connection !== 'open'}`) — brief didn't pin this; typed-but-unsent text stays in the box until reconnect.
2. `loadingEarlier` lives in App local state (store's `history.loading` has no setter and the store is outside the commit list); switching sessions mid-load clears it only when the request settles.
3. No new App-level wiring test (brief's Step 10 requires only the three component test files); existing `App.test.tsx` 3/3 covers the ruling sequence.
4. Auto-scroll's 80px logic is implemented but not unit-tested (jsdom has no layout metrics).

## Fix round 1 (review findings)

**Status:** FIXED — commit `5d77540` — `fix: 会话切换回底与畸形工具输入防崩` (3 files: `web/src/components/MessageList.tsx`, `web/src/components/ToolCard.tsx`, `web/src/components/MessageList.test.tsx`). `App.tsx` untouched; no `key` remount was used.

### Important #1 — session switch inherited the previous session's near-bottom state
- Added a `sessionId`-keyed effect in `MessageList.tsx:324-336`: it resets `nearBottomRef.current = true` and scrolls the container to `scrollHeight` (wrapped in try/catch for non-scrolling environments). The existing `[items, streaming]` scroll effect is unchanged, so updates while pinned still auto-scroll and user scroll-ups in the same session are still respected. Because the same `MessageList` instance persists across selection changes, the reset now happens before any subsequent `items` effect can return early.
- The regression test is `MessageList.test.tsx:186-212` (kept exactly as the fixer wrote it; it drives the in-component effect).

### Important #2 — malformed tool_use input crashed ToolCard's summary
- `ToolCard.tsx:26-43`: `oneLineSummary` now reads `block.input` as `unknown` and returns `''` when `input === null || typeof input !== 'object'` (covers null, undefined, and other non-objects) before touching `command`/`filePath`, which are read from a `Record<string, unknown>` cast.
- Expanded JSON view needed no change: `safeJson` already survives null (`"null"`) and undefined (`JSON.stringify(undefined) === undefined` → `?? String(value)` → `"undefined"`); the test's expansion assertion covers that path.
- `isToolUseLike` was intentionally left untouched: the test premise keeps malformed-input tool_use cards visible (both `Bash` and `Read` must render), only the summary is skipped.
- The regression test is `MessageList.test.tsx:168-184` (kept exactly as written).

### RED/GREEN evidence
- RED before fixes — `npm run test:web -- web/src/components/MessageList.test.tsx`: `Test Files 1 failed (1) / Tests 2 failed | 10 passed (12)`.
  - `畸形 tool_use…` — `AssertionError: expected [Function] to not throw an error but 'TypeError: Cannot read properties of null (reading 'command')' was thrown` at `MessageList.test.tsx:177:76`.
  - `切换 sessionId…` — `AssertionError: expected 100 to be 1000` at `MessageList.test.tsx:210:32`.
- GREEN after fixes — same command: `Test Files 1 passed (1) / Tests 12 passed (12)`.

### Gates (run after the final edits)
- `npm run lint` — exit 0, clean.
- `npm run typecheck` — exit 0 (both `tsconfig.json` projects).
- `npm run test` — exit 0: server `15 files / 148 tests` passed; web `10 files / 94 tests` passed (92 pre-existing + the 2 regression tests).

### Concerns
- None blocking. The session-switch effect also scrolls on initial mount, which is harmless and matches the "open at bottom" intent. `.superpowers/` report/brief/progress edits remain uncommitted by design; the fix commit contains only the three web paths.
