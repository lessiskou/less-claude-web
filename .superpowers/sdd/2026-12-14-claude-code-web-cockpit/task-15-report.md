# Task 15 Report — 文件树与文件预览

Status: DONE_WITH_CONCERNS (minor, non-blocking; see Concerns)
Commit: `58f20b474528e103a25e7be2f5399d758255a352637456b2fac12b73bbb78c0f` (`58f20b4 feat: 文件树与文件预览`)
Branch: `worktree-claude-code-web-cockpit`
Commit scope: exactly the 6 plan files (1296 insertions, 15 deletions). No package.json / styles.css / MessageList / Composer / SessionHeader changes.

## What was built

### `web/src/components/FileTree.tsx` (new)
- Props exactly as specified: `{ root, loadTree, onOpenFile, showHidden, onToggleHidden, refreshKey }`.
- Root loads on mount and whenever generation changes; generation = `refreshKey + showHidden + root`, so refresh and hidden toggle discard root entries, expanded set, and the children cache.
- Lazy children: expanding a directory calls `loadTree(root, dir.path, showHidden)` once; results are cached in a `Map` keyed by absolute path. Collapse hides children; re-expand uses the cache (test pins one call). Errors are retryable on re-expand; loaded results are not re-fetched.
- Request-token guard: a response from an older generation (refresh/toggle/root change) is ignored, so a late response cannot overwrite a newer tree.
- Inline Chinese states: `加载中…`, `加载失败：<message>`, `加载文件树失败：<message>`, `（空目录）`.
- Directories first by preserving server order; chevrons via lucide `ChevronRight`/`ChevronDown`; `aria-expanded` on directories, `aria-current="true"` on the selected file; dense indented rows using existing theme vars/inline styles only.
- Hidden-files checkbox `显示隐藏文件` lives in the tree and calls `onToggleHidden`.
- Selected-file highlight is tracked internally because the pinned props do not include a selected path (see Ambiguities).

### `web/src/components/FilePanel.tsx` (new)
- Props exactly as specified: `{ cwd, loadTree, loadFile, rawUrl }`.
- `cwd === null` renders `选择一个会话以查看项目文件`.
- With a cwd: `文件树` pane head + refresh icon button (`aria-label="刷新文件树"`), tree body (42%), preview head/empty hint or `FilePreview` (58%).
- Hidden toggle handler flips `showHidden` and increments `refreshKey` in one update path; manual refresh increments `refreshKey`; both invalidate cached children.
- Clicking a file opens it in the preview; the close control clears the selection. `FilePreview` is keyed by selected path so preview state/highlight toggle reset per file. A `useEffect([cwd])` also clears hidden toggle/refresh key/selection as a defensive guard for direct component use; in the app, session switching is handled by the `key={selectedSessionId}` remount, so that effect is not the session-switch mechanism (see Concerns).

### `web/src/components/FilePreview.tsx` (new)
- Props exactly as specified: `{ root, path, loadFile, rawUrl, highlight?, onClose }`.
- Text: line-number gutter (`data-testid="file-line-numbers"`, one `<pre>` text node) + highlighted HTML. `dangerouslySetInnerHTML` appears exactly once in the component and is fed only by `highlight()` output (default Shiki or trusted injected test double). Every other server/user string is a JSX text node.
- Default highlighter: lazy singleton `createHighlighter({ themes: ['github-dark'], langs: [] })`, `loadLanguage(lang)` on demand; creation/language failures fall back to plain monospace and a failed creation clears the singleton so a later preview can retry.
- Highlight skipped for `size > 200 * 1024` bytes, missing language, known plain languages (`text`/`plaintext`/`txt`/`ansi`), and language ids not present in Shiki's `bundledLanguages` (unknown language).
- Markdown: `language === 'markdown'` or `.md/.markdown` path; rendered with already-installed `react-markdown@10.1.0` + `remark-gfm@4.0.1` (no raw-HTML plugin), `看源码` / `看预览` two-segment toggle with `aria-pressed`; source mode reuses the line-numbered source view.
- Image: `<img src={rawUrl(root, path)} alt={basename}>` plus size/mime caption.
- Binary: size + MIME + exact `无法预览`, no image element.
- Truncated text: exact `文件超过 1 MB，仅显示前 1 MB` notice.
- Header shows mono basename (title=full path) and `关闭预览` (X icon) calling `onClose`; Chinese loading/error states (`加载中…`, `读取文件失败：…`).

### `web/src/App.tsx` (modified)
- Right-pane placeholder replaced with:
  `<FilePanel key={selectedSessionId ?? 'none'} cwd={selected?.cwd ?? null} loadTree=… loadFile=… rawUrl=… />`
- Session switching remounts the panel via `key`, resetting tree, hidden toggle, refresh key, selection and preview even when the new session shares the same cwd. No effect-based reset needed for the session case.
- File adapters are accessed through a namespace import (`fileApi.fetchTree/fetchFile/rawFileUrl`) inside inline arrows. Reason: the existing `App.test.tsx` mocks `./api` with only the pre-existing exports; namespace + lazy property access avoids touching missing mock exports when no session is selected. Comment added in App.

### Tests
- `web/src/components/FileTree.test.tsx` (new, 9 tests): root order/dirs-first + initial call args; folder expand loads with absolute path; collapse + cached re-expand (one child request); file click/onOpenFile/aria-current; hidden toggle calls `onToggleHidden`; showHidden change reloads root and reveals hidden entry; refreshKey reloads root, drops cached children, re-expand refetches; child error text; root error text.
- `web/src/components/FilePreview.test.tsx` (new, 11 tests): injected highlight HTML + line numbers 1/2; truncated notice; markdown preview + source toggle (incl. line numbers in source); image src/alt + rawUrl args; binary size/mime + `无法预览` and no img; >200 KB skip; undefined language skip; unrecognized language string skip; highlight rejection fallback; close callback; load error text.

## TDD evidence

### Step 1/2 — FileTree RED
Test written first, then:

```
$ npm run test:web -- web/src/components/FileTree.test.tsx
FAIL  web/src/components/FileTree.test.tsx
Error: Failed to resolve import "./FileTree" from "web/src/components/FileTree.test.tsx". Does the file exist?
 Test Files  1 failed (1)
      Tests  no tests
```
Failure is the missing feature/module, as expected.

### Step 3/4 — FileTree GREEN
Implemented `FileTree.tsx` and `FilePanel.tsx` (frontend-design skill loaded before UI work). First run exposed only a test-harness gap: the project has no `@testing-library/jest-dom`, so `toBeChecked()` was an invalid Chai property (2 failed / 7 passed). Test assertions were changed to plain `(element as HTMLInputElement).checked`; implementation unchanged. Rerun:

```
$ npm run test:web -- web/src/components/FileTree.test.tsx
 Test Files  1 passed (1)
      Tests  9 passed (9)
```

### Step 5/6 — FilePreview RED
Tests written first, then:

```
$ npm run test:web -- web/src/components/FilePreview.test.tsx
FAIL  web/src/components/FilePreview.test.tsx
Error: Failed to resolve import "./FilePreview" from "web/src/components/FilePreview.test.tsx". Does the file exist?
 Test Files  1 failed (1)
      Tests  no tests
```

### Step 7 — FilePreview GREEN
Implemented `FilePreview.tsx`. First run: 9 passed, 1 failed — the highlight-failure test used an exact string containing `\n`, which Testing Library does not normalize on the expected side; changed the assertion to a regex plus a `[data-hl]` absence check. Rerun: `Tests 10 passed (10)`.

Then added one behavior-first test for an unrecognized language string, watched it fail on the implemented code:

```
$ npm run test:web -- web/src/components/FilePreview.test.tsx
 Tests  1 failed | 10 passed (11)
 → expected highlight not to have been called, Number of calls: 1
```
Implemented the `bundledLanguages` membership check, rerun:

```
$ npm run test:web -- web/src/components/FilePreview.test.tsx
 Test Files  1 passed (1)
      Tests  11 passed (11)
```

### Step 8 — App wiring + full gate
`FilePanel` wired into `App.tsx` as above (`key={selectedSessionId ?? 'none'}`). Gate command and final result:

```
$ npm run test:web && npm run build && npm run lint && npm run typecheck
 Test Files  15 passed (15)
      Tests  141 passed (141)
vite build ✓ built (typecheck ran before build)
eslint . (exit 0)
tsc --noEmit -p tsconfig.json && tsc --noEmit -p web/tsconfig.json (exit 0)
GATE EXIT: 0
```
Build warning (non-fatal): `Some chunks are larger than 500 kB after minification` — Shiki full bundle emits many dynamic language/theme chunks (index 615 kB; cpp/emacs-lisp ~790 kB). No package or config change was made.

### Full suite
Re-run on the committed tree (commit `58f20b4`, report/untracked files do not affect tests):

```
$ npm test
server: Test Files 15 passed (15), Tests 148 passed (148)
web:    Test Files 15 passed (15), Tests 141 passed (141)
TEST EXIT: 0
```
Total: 30 test files, 289 tests passed.

## Ambiguities resolved
1. **No-session copy.** The dispatcher note listed `选择一个会话以查看文件`; the brief (and the "use verbatim" list) says `选择一个会话以查看项目文件`. Used the brief string.
2. **FileTree selected highlight vs props.** The pinned `FileTree` props have no selected path, yet the interface requires selected-file highlight. FileTree tracks the last clicked file internally. Consequence: closing the preview in FilePanel clears the preview but the tree keeps the last-clicked file highlighted. No extra prop was added.
3. **Initial root load path.** `FileTree` calls `loadTree(root, root, showHidden)` for the root listing (the API requires an explicit path; the server resolves `path = root` to the root directory). Folder calls use the server-provided absolute entry paths. Tests pin both.
4. **`FilePanel` “collapsible panel”.** Interpreted as directory expand/collapse inside the tree; no collapse control was added for the whole fixed-width right pane, which the three-pane layout assumes.
5. **Binary message.** Server sends `无法预览二进制文件`; display uses the brief's exact `无法预览` plus size/MIME, ignoring the server message field.
6. **Unknown language.** “Skip highlighting” is enforced up front via Shiki's `bundledLanguages` membership test, not only by catching the async load error.

## Concerns
- **Session-switch reset has no App-level test.** The reset is implemented by `key={selectedSessionId ?? 'none'}` on `FilePanel`, which remounts on every session change including the same-cwd case. `App.test.tsx` is outside this task's 6-file commit scope, so no suite test pins that same-cwd remount. The FileTree test pins refresh/showHidden cache invalidation, and the key mechanism is standard React behavior, but it is not directly asserted.
- **Shiki bundle size.** Using `createHighlighter` from the full `shiki` entry (as the brief mandates) emits hundreds of dynamic language/theme chunks and a 615 kB main JS chunk; build prints the >500 kB warning. Functionally fine, but if bundle budget matters, migrating to `shiki/core` with explicit dynamic imports would be a later optimization (outside this task's commit scope).
- **Gutter alignment assumption.** The line-number gutter offsets itself by 12 px (the default `pre` 1em top margin at 12 px font) when highlighted HTML is present, so it aligns with Shiki's `<pre>`. This was reasoned mechanically, not visually verified in a real browser; the Task 16 manual checklist should eyeball a highlighted file. Plain fallback uses `margin: 0` and no offset.
- **Tree highlight persistence.** As noted in Ambiguity 2, the last-clicked file stays highlighted after the preview is closed; if the intended semantics are “close clears both”, this would need an extra selectedPath prop/wiring.
- **App test compatibility.** File adapters are reached through namespace access inside inline arrows so the existing `App.test.tsx` mock (which lacks `fetchTree/fetchFile/rawFileUrl`) keeps passing without modifying that test (out of commit scope). The comment in App documents the lazy access.
- **Report file is untracked.** `task-15-report.md` is ignored by `.superpowers/sdd/.gitignore` (`*`) and was deliberately left out of commit `58f20b4` (scope = 6 code/test files); the pre-existing modified tracked briefs/progress were also not staged.
- No real-browser verification was performed; Task 16 owns the manual checklist.

## Fix round 1 — 面板级折叠

Review finding: the panel itself was not collapsible (only directories were); brief line 117 ("Collapsible panel") and spec line 168 ("右侧：文件树 + 预览，可折叠") require panel-level collapse. Ambiguity 4 from the first round was resolved against it.

### What changed
- `web/src/components/FilePanel.tsx`:
  - Added local state `collapsed` (line 40) and optional prop `onCollapsedChange?: (collapsed: boolean) => void` (lines 12-13), notified via effect (lines 50-52). Props remain backward-compatible.
  - Header now has a collapse button with `aria-label="折叠文件面板"` / `title="折叠文件面板"` (`PanelRightClose`, lines 140-149).
  - When collapsed, renders a 44 px-style narrow rail with an expand button `aria-label="展开文件面板"` / `title="展开文件面板"` (`PanelRightOpen`) plus a vertical `文件` hint (lines 80-117).
  - Tree + preview subtree stays mounted and is hidden with `display: none` + `aria-hidden` (lines 118-125), so the open `FilePreview`, `selectedPath`, hidden toggle, refresh key, and `FileTree` children cache survive collapse/expand (test pins one `loadTree` and one `loadFile` call).
  - Session switching resets to expanded: `FilePanel` initializes `collapsed = false`, and `App` remounts it via `key={selectedSessionId ?? 'none'}`; the mount effect notifies the parent `false`, which also restores the grid column.
- `web/src/App.tsx`:
  - New `filesCollapsed` state (line 87), passed to `FilePanel` as `onCollapsedChange={setFilesCollapsed}` (line 448).
  - `.app-shell` inline `gridTemplateColumns: '260px minmax(0, 1fr) 44px'` when collapsed (lines 345-349), reclaiming width from the fixed 320 px track; `<aside className="pane pane-files">` also gets `width: 44, minWidth: 0` when collapsed (line 440). Expanded state uses `undefined` so CSS defaults are untouched.
- `web/src/components/FilePanel.test.tsx` (new, 4 tests, controller-sanctioned scope extension): no-session exact copy + no collapse controls; collapse hides tree/preview and swaps to expand control; collapse/expand preserves open preview and tree cache (single load call each); `onCollapsedChange` notifications.

### TDD evidence (RED → GREEN)
RED (test written first against the unchanged component):

```
$ npm run test:web -- web/src/components/FilePanel.test.tsx
FAIL web/src/components/FilePanel.test.tsx
TestingLibraryElementError: Unable to find an accessible element with the role "button" and name "折叠文件面板"
AssertionError: expected last "vi.fn()" call to have been called with [ false ]
 Test Files  1 failed (1)
      Tests  3 failed | 1 passed (4)
```

The 3 intended tests failed on the missing collapse control / missing callback; the no-session test passed. No import-resolution failure.

GREEN (after implementation):

```
$ npm run test:web -- web/src/components/FilePanel.test.tsx
 Test Files  1 passed (1)
      Tests  4 passed (4)
```

### Gates
```
$ npm run lint && npm run typecheck && npm run test
eslint .                                       exit 0
tsc --noEmit -p tsconfig.json && tsc ...       exit 0
server: Test Files 15 passed (15), Tests 148 passed (148)
web:    Test Files 16 passed (16), Tests 145 passed (145)
total:  31 test files, 293 tests passed
```
Also ran `npm run build` → exit 0 (same pre-existing >500 kB Shiki chunk warning, no config change).

### Concerns
- No App-level test pins the grid column / aside width shrink or the session-switch reset; only `FilePanel`'s collapse UI and `onCollapsedChange` contract are tested. `App.test.tsx` remains outside the allowed 3-file fix commit.
- Collapse hides via `display: none` (not unmount) intentionally to preserve preview/tree cache; hidden content is marked `aria-hidden` and Testing Library role queries exclude it.
- Pre-existing first-round concerns (Shiki chunk size, gutter alignment not visually checked, tree highlight persistence, report file untracked) are unchanged; none were touching this fix.
