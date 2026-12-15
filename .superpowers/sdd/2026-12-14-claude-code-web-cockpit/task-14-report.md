# Task 14 Report — Permission cards, question cards, and notifications

**Status:** DONE
**Commit:** `5e1428a` — `feat: 权限卡片、提问卡片与通知` (exactly the 9 files from the brief; tests written first and seen RED per step)

## What was implemented

### `web/src/components/PermissionCard.tsx`
- Props exactly `{ request: PermissionRequest; onRespond(decision: PermissionDecision): void }`.
- Header: amber `待审批` chip + mono tool name + optional `title` (one-line truncation). Body: optional `description`, `decisionReason` (`决策原因：…`), `blockedPath` (`被阻止的路径：…`), then the `ToolCallDetail` renderer:
  - `bash` → optional detail description + `命令` label + command `<pre>`;
  - `edit` → `文件：<path>` + two-column grid, `旧` (red-tinted pre, `rgba(224,108,117,…)`) and `新` (green-tinted pre, `rgba(91,185,140,…)`) side by side;
  - `write` → path + content preview `<pre>` + `内容已截断，仅显示前段。` when `truncated`;
  - `read` → mono path;
  - `plan` → `计划` label + plan `<pre>`;
  - `generic` → summary + `输入` label + guarded `JSON.stringify(input, null, 2)` (`safeJson` catches BigInt/circular/undefined).
- Footer: inline `拒绝原因（可选）` text input, then `允许一次` (`allow`), `本会话允许` (`allow_session`, rendered only when `canAllowForSession`), `拒绝` (`deny`). Denial reason is trimmed; blank ⇒ exactly `{decision:'deny'}` with **no** `message` key; non-blank ⇒ `{decision:'deny', message}`. Buttons never inject tool input: every tool-provided string is a JSX text node; no `dangerouslySetInnerHTML` anywhere (pinned by the `<img src=x onerror=…>` test).

### `web/src/components/QuestionCard.tsx`
- Props exactly `{ request: QuestionRequest; onSubmit(answers: Record<string,string>): void }`.
- Header: blue `待回答` chip, `Claude 需要你的选择`, and a live `answered/total` counter.
- Each question block (`aria-label="问题：<full question text>"`): header chip (`question.header`), question text, `可多选` hint, option rows as radio (single-select) or checkbox (multi-select) inputs with `aria-label=option.label`, description, optional preview (mono box); per-question `其他` free-text row (`aria-label="其他：<question>"`).
- Answers keyed by the **full question text**. Single-select answer = selected label or custom text; multi-select = selected labels joined with `, ` in option order (SDK shape). `其他` text **overrides** that question's selections (typing clears its checks/radio; selecting an option clears its custom text). Empty custom text is ignored.
- Live `回答摘要` block (per question: header + answer or `未回答`). Submit `提交回答` is disabled until every question has a non-empty answer; handler re-guards; a `submitted` state disables the button after the first submit so double-click cannot double-fire; `onSubmit` receives exactly one argument (the answers map).

### `web/src/components/PendingRequests.tsx`
- Props `{ sessionId, permissions, questions, onPermission(request, decision), onQuestion(request, answers) }`.
- Defensive `sessionId` filter, then stacks `PermissionCard`s and `QuestionCard`s (createdAt sorting done in App). Returns `null` when empty. The section is `flex: none`, `maxHeight: 42vh`, `overflow-y: auto`, `padding: 10px 16px`, panel background + top hairline, so many requests never swallow the message list or composer.

### `web/src/components/useNotifications.ts`
- Pure `shouldNotify(documentHidden, permission, notified)` = `documentHidden && permission === 'granted' && !notified`.
- `usePermissionNotifications({permissions, questions, selectedSessionId, titleOf, onSelectSession})`:
  - reads `Notification.permission` / `document.hidden` during render and puts both in the effect deps, so a grant that resolves after requests are already pending triggers a re-evaluation (and `selectedSessionId` is also a dep, honoring the signature);
  - emits one `Notification(title, { body: "<session title> · <tool|header>", tag: requestId })` per requestId when hidden + granted, using `useRef<Set<string>>` to prevent repeats on every render; constructor wrapped in try/catch (silent degrade, id not marked so it can retry), click handler = `window.focus()` (guarded) + `onSelectSession(request.sessionId)` + `close()`;
  - notification titles `等待审批` (permission) / `需要回答` (question); body names the session title and the tool name / question header;
  - title effect: any pending ⇒ `(<count> 待审批) Claude Code 驾驶舱`, count 0 ⇒ restore the title captured once in a `useRef` at mount (even if altered externally while pending);
  - never calls `requestPermission()`.

### `web/src/components/Sidebar.tsx` (modified, additive)
- Added optional `notificationsDenied?: boolean` (default false), kept the existing `notificationsEnabled` + `onEnableNotifications`.
- The old header chip button (`通知`) was replaced by a full-width quiet row under the scope toggles so the longer state labels fit the 260px sidebar without overflowing. Three states exactly as the brief: `开启审批通知` (muted), `通知已开启` (accent/`accent-soft`), `通知被浏览器拒绝` (err, red-tinted border). `aria-pressed={notificationsEnabled}`; `aria-label` mirrors the visible state except the not-enabled state keeps `开启通知` so the unmodified (and out-of-commit-scope) `Sidebar.test.tsx:286` click query still passes.

### `web/src/App.tsx` (modified)
- Selectors for `pendingPermissions` / `pendingQuestions`; `useMemo` list conversion + ascending `createdAt` sort (store record identity only changes on events).
- New WS handlers: `handlePermissionResponse(request, decision)` → `{type:'permission_response', sessionId, requestId, decision}`; `handleQuestionAnswer(request, answers)` → `{type:'question_answer', sessionId, requestId, answers}` (sent through `wsRef.current?.send`, like the other handlers; `sessionId`/`requestId` taken from the request itself).
- `usePermissionNotifications` called at app level with **all** pending requests (so hidden windows get notified for any session), `titleOf` resolving the session list title (fallback sessionId), `onSelectSession = handleSelect` (selects + subscribes + merges history). Placed after `handleSelect` to avoid TDZ; unconditional so hook order is stable.
- Notification permission tracked in React state: initializer `typeof Notification === 'undefined' ? null : Notification.permission`; `handleEnableNotifications` calls `Notification.requestPermission()` **only on the sidebar click** and `setNotificationPermission` after the promise resolves (so the label flips in real browsers; inert in jsdom). `notificationsEnabled`/`notificationsDenied` derived from that state and passed to Sidebar.
- For the selected session only, derived pending lists filtered by `sessionId`; `PendingRequests` mounted at the former Task 14 slot between `MessageList` and the `<footer>` composer. No store fields/actions were added; no files outside the 9 touched (styles.css untouched; styling via existing tokens + inline styles).

### Tests
- `PermissionCard.test.tsx` (12): Bash render (name/title/description/command/three buttons), allow → `allow`, session → `allow_session`, typed denial → `deny` + message, blank denial → `{decision:'deny'}` with no `message` key (hasOwnProperty), `canAllowForSession:false` hides the session button, edit old/new, write truncation, read path, plan text, generic summary+JSON, decisionReason/blockedPath, HTML string stays text (no `<img>` DOM node).
- `QuestionCard.test.tsx` (5): render two questions/chips/radios/checkboxes/descriptions + initially disabled submit + two `未回答`; both answered ⇒ enabled, summary shows `预发` / `测试, 构建`, exact map `{'部署到哪个环境？':'预发','要运行哪些任务？':'测试, 构建'}`, single argument, once only, double-click after submit does not re-fire; multi uncheck removes label; `其他` supplies custom answer; `其他` overrides selections and re-selecting clears custom.
- `useNotifications.test.ts` (10): 4 pure `shouldNotify` cases (hidden+granted+not-notified⇒true, visible⇒false, denied⇒false, already⇒false); hidden+granted emits once per requestId with body containing session title + tool and `tag=requestId`, re-render with a new array does not duplicate; permission + question requests each notify (`需要回答`, header `确认`); visible ⇒ none; denied ⇒ none; click ⇒ focus + `onSelectSession('s1')` + closed; title `(1 待审批) …` → `(2 待审批) …` → restore mount-time title even after an external title change.

## frontend-design skill
Invoked before writing component UI (brief Step 3). The existing blue instrument-panel tokens were treated as the fixed client theme: amber (`--warn`) is the action-required signal (3px left rule + `待审批` chip) for permissions; accent blue (left rule + `待回答` chip) for questions; red only on the deny action / blocked path / old diff side; green only on the new diff side. Mono for instrument readouts (tool names, commands, paths, JSON), sans for prose; hairline separators instead of nested rounded SaaS boxes; labels above content for scannability; two-column red/green diff; footer action row with an inline reason field; cards stacked in a height-capped scroll band above the composer. No new fonts, palette, CSS file, motion, or shadows kit; no `styles.css` change (outside the commit list).

## TDD evidence (RED → GREEN)

| Step | Command | Result |
|---|---|---|
| 1–2 PermissionCard RED | `npm run test:web -- web/src/components/PermissionCard.test.tsx` | **FAIL** — `Error: Failed to resolve import "./PermissionCard" from "web/src/components/PermissionCard.test.tsx". Does the file exist?`; `Test Files 1 failed (1)` / `Tests no tests` |
| 4 PermissionCard GREEN | same command | **PASS** — `Test Files 1 passed (1)` / `Tests 12 passed (12)` |
| 5–6 QuestionCard RED | `npm run test:web -- web/src/components/QuestionCard.test.tsx` | **FAIL** — `Error: Failed to resolve import "./QuestionCard" from "web/src/components/QuestionCard.test.tsx". Does the file exist?`; `Test Files 1 failed (1)` / `Tests no tests` |
| 8 QuestionCard GREEN | same command | **PASS** — `Test Files 1 passed (1)` / `Tests 5 passed (5)` |
| 9 useNotifications RED | `npm run test:web -- web/src/components/useNotifications.test.ts` | **FAIL** — `Error: Failed to resolve import "./useNotifications" from "web/src/components/useNotifications.test.ts". Does the file exist?`; `Test Files 1 failed (1)` / `Tests no tests` |
| 9 useNotifications GREEN | same command | **PASS** — `Test Files 1 passed (1)` / `Tests 10 passed (10)` |

Baseline before this task: web suite 10 files / 94 tests (92 at Task 13 commit + 2 added by the `5d77540` fix). After: 13 files / 121 tests (+3 files / +27 tests, exactly the three new files).

## Step 10 gates (all after the final edit)

- `npm run test:web` → **13 files / 121 tests passed**.
- `npm run build` → typecheck clean, vite `✓ 2483 modules transformed`, `✓ built in 399ms` in the gate re-run (first standalone run `✓ built in 7.32s`), dist emitted (`index-B0uqpPl8.js` 455.86 kB).
- `npm run lint` → clean (no output).
- `npm run typecheck` → clean (both tsconfig projects).
- Chained gate `npm run test:web && npm run build && npm run lint && npm run typecheck` → **EXIT=0**.
- Full `npm test` → **server 15 files / 148 tests + web 13 files / 121 tests, all passed (28 files / 269 tests)**.
- Existing `web/src/App.test.tsx` (3/3) and `web/src/components/Sidebar.test.tsx` (11/11) untouched and still pass.
- `git status` after commit: only the pre-existing `.superpowers/` (briefs + progress.md) edits remain uncommitted; no source files outside the 9 changed.

## Files changed (commit `5e1428a`, exactly 9)
Created: `web/src/components/PermissionCard.tsx`, `QuestionCard.tsx`, `PendingRequests.tsx`, `useNotifications.ts`, `PermissionCard.test.tsx`, `QuestionCard.test.tsx`, `useNotifications.test.ts`.
Modified: `web/src/components/Sidebar.tsx`, `web/src/App.tsx`.

## Brief ambiguities resolved
1. **Sidebar three-state label with only a boolean prop.** The scaffold already had `notificationsEnabled`/`onEnableNotifications`; the brief also demands a `通知被浏览器拒绝` state, which a boolean cannot express. Added optional `notificationsDenied?: boolean` (App passes `Notification.permission === 'denied'`). Held the default `aria-label` at `开启通知` (visible text `开启审批通知`) so the existing, out-of-scope `Sidebar.test.tsx` click query keeps passing; the other two states use their exact brief strings for both visible text and aria-label. Moved the control from the header to a full-width row under the scope toggles so `通知被浏览器拒绝` (8 CJK glyphs) fits 260px without overflow.
2. **Denial reason input “can be revealed inline”.** Implemented as an always-visible inline input next to the buttons rather than a disclosure step: it directly supports both pinned interactions (typed reason ⇒ message, blank ⇒ no message) without extra clicks, and the deny button stays enabled when empty (server default message applies).
3. **“其他” answer semantics.** Per “its text becomes the answer value for that question”, custom text **overrides** that question's selections (typing clears checks/radio; selecting an option clears the custom text). Multi-select with no custom text joins checked labels with `, ` in option order (deterministic; not click order). Only the answers map is sent; no separate freeform field.
4. **PendingRequests callback shape** (brief elides with `onPermission(...); onQuestion(...)`). Chose `onPermission(request, decision)` and `onQuestion(request, answers)`; App derives `sessionId`/`requestId` from the request, so the handlers cannot mismatch a card to another request.
5. **Hook re-evaluation after a late grant.** `usePermissionNotifications` reads `Notification.permission`/`document.hidden` in render and includes them in effect deps, so requests already pending when the user grants permission are considered without waiting for a new request event. `selectedSessionId` is also a dep (the only use of the signature's otherwise unused field).
6. **App permission state.** Tracked in `useState` (initialized from the global, guarded) and updated after `requestPermission()` resolves; this is what makes the label flip in a real browser and keeps jsdom (no `Notification`) inert.
7. **Double submit.** Added a `submitted` flag so the pinned “fires once” holds even for a rapid second click; the card normally unmounts on `permission_resolved`.
8. **Denial reason whitespace.** Trimmed; whitespace-only behaves as blank (no `message`).

## Self-review
- No `dangerouslySetInnerHTML`, no HTML parsing of tool strings; generic JSON goes through `safeJson` and a text node; malformed/unknown detail kinds fall through to `null` instead of throwing.
- Store untouched: pending records are read-only inputs; `permission_resolved` already removes the requestId from both records, so cards disappear on resolution with no extra cleanup.
- `Object.values(...).sort(...)` sorts a fresh array (mutation-safe); request lists are memoized on the store record identity, so the notification effect is not retriggered every render.
- `PendingRequests` double-filters by `sessionId` (App already filters) — harmless defense; returns `null` for empty sessions, so the composer layout is unchanged when idle.
- Notification click selects via the existing `handleSelect` path (subscribe → fetch → merge), matching the app's established session-switch sequence.
- All strings rendered into the UI are plain Chinese/JSX text; the title format is exactly `(<count> 待审批) Claude Code 驾驶舱`.

## Concerns (minor, non-blocking)
1. `notificationsDenied` is an additive optional prop beyond the two names in the brief; it is required to render the brief's third button state (boolean alone cannot distinguish “not yet asked” from “denied”). No existing caller changes; `Sidebar.test.tsx` needs no edit.
2. Browser permission changed externally (system settings) while the app is open will not update the sidebar state until the next click or reload, because state is seeded at mount and updated only after our own `requestPermission()` resolution. Requirements only cover the button-driven flow.
3. The `notifiedRef` set is never pruned when a request resolves; request IDs are server UUIDs, so re-notification cannot occur and the memory cost is negligible.
4. There is no dedicated `PendingRequests.test.tsx` (not in the brief's test list or the 9-file commit scope); it is covered by both component suites, typecheck, and the App wiring.
5. Notification display/OS behavior is stubbed in tests (`FakeNotification`); real browser delivery was not exercised here (manual checklist is Task 16).
6. If an external actor rewrites `document.title` while requests are pending, the hook keeps the pending title until the count reaches 0 and then restores the mount-time title (per “capture it once”), not the external value.
