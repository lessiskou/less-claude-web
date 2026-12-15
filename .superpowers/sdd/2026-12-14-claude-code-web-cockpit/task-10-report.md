# Task 10 report — Read-only filesystem service and routes (path safety first)

## Provenance (read first)

The dispatched implementer (agent `a23875942747af0ef`, sonnet) was **terminated by an
API 429** (5-hour usage quota exhausted, resets 14:01:52 +0800) while running its
Step 7 gate, **before writing this report or committing anything**. It left all six
task files in the working tree.

The controller then:
1. performed a security scan of the leftover code (prompt-injection / exfiltration
   check per the harness warning) — findings below;
2. verified the code against `task-10-brief.md` and the Task 8/9 rulings;
3. ran the Step 7 gate itself;
4. reproduced the brief's Step 2 RED and Step 4/6 GREEN (evidence below).

Nothing in this report is attributed to the dead implementer beyond the files it
left in the tree; its own test/RED evidence was never captured and is not claimed.

## Security scan (controller, before acting on unreviewed work)

- `server/fs-service.ts`, `server/routes/fs-routes.ts`, both test files: no `eval`,
  no `Function`, no `child_process`, no network calls (`fetch`/`http`), no base64
  decoding, no reads of `process.env` secrets. Filesystem access is limited to
  `node:fs/promises` reads and `createReadStream` for the raw route.
- Grep hits for `http://`/`spawn`/`base64` in `tests/server/` are all pre-existing
  fixtures (config proxy URL, spawn-ENOENT error mapping, mapping.test image
  fixtures) — untouched by this task.
- The app/context diffs only add the `FsService` import, `fs: FsService` context
  field, `mergeAllowedRoots`, and `registerFsRoutes`. No instructions embedded in
  code or tests. **Verdict: clean; safe to act on.**

## What is implemented

- `server/fs-service.ts` (new, 402 lines)
  - `FsError(statusCode, message)` exported.
  - `resolveWithinRoot(root, requested)` exported: asserts path strings (rejects
    NUL/empty), `path.resolve` containment with a boundary-safe `isWithinRoot`
    (prefix + separator — sibling-prefix `root2` cannot pass), then `realpath`
    containment on both root and target (junctions/symlinks blocked). Unresolvable
    root → 403; missing target → 404.
  - `assertAllowedRoot`: root realpath must match a member of the per-request
    `allowedRoots()` callback (case-insensitive on win32), comparing realpaths of
    both sides.
  - `listTree`: immediate children, dirs first then name, hides `.`-prefixed and
    `node_modules`/`dist`/`build`/`coverage` unless `showHidden`; `kind` from
    `Dirent`.
  - `readFile`: reads `TEXT_PREVIEW_LIMIT_BYTES+1`, `truncated = size > limit`,
    NUL sniff in first 8192 bytes → binary (`无法预览二进制文件`), png/jpg/jpeg/
    gif/webp/svg → image, text gets `language` from the extension map.
  - `getRawFile` → `{absolutePath, mime, size}`; `listDirs` → dirs only,
    `parent:null` at filesystem root, defaults to `homeDir`.
- `server/routes/fs-routes.ts` (new, 121 lines)
  - `GET /api/fs/tree?root=&path=&showHidden=0|1`, `GET /api/fs/file?root=&path=`
    (+`raw=1` streaming with `Content-Type`/`Content-Length`/`Cache-Control:
    no-store`/`X-Content-Type-Options: nosniff`, stream error → `raw.destroy()`),
    `GET /api/fs/dirs?path=`.
  - Strict query parsing (string/flag/null tri-state); `FsError` → status +
    `{error: message}`; unknown → 500 `{error:'fs_error'}`.
- `server/context.ts`: `fs: FsService` added to `AppContext`; `mergeAllowedRoots`
  = `catalog.allowedRoots()` ∪ `manager.getActiveCwds()` deduped case-insensitively
  with catalog casing (same ruling as Task 8), wired as a per-request callback.
- `server/app.ts`: `registerFsRoutes(app, context)` after session routes.
- Tests: `tests/server/fs-service.test.ts` (20 cases) + `tests/server/fs-routes.test.ts`
  (8 cases) — all 7 brief-required cases present, including the Windows junction
  test (skip-on-EPERM guard) and the `itWindows` casing test at
  `fs-service.test.ts:158`.

## TDD evidence

The implementer's original RED run was never captured (agent died first). The
controller reproduced both sides of the brief's gate:

- **RED** (brief Step 2): moved `server/fs-service.ts` and `server/routes/fs-routes.ts`
  aside, ran `npm test -- tests/server/fs-service.test.ts tests/server/fs-routes.test.ts`
  → exit 1: `Cannot find module '../../server/fs-service'` and
  `Cannot find module './routes/fs-routes'`, `Test Files 2 failed`, `no tests`.
  (log: `task-10-red.log`)
- **GREEN** (brief Steps 4/6): files restored, same command → exit 0,
  `Test Files 2 passed`, `Tests 28 passed`. (log: `task-10-green.log`)

## Gate results (Step 7, controller-run, on the final tree)

- `npm run lint` → exit 0 (log `task-10-lint.log`)
- `npm run typecheck` → exit 0 (log `task-10-typecheck.log`)
- `npm test` (full suite) → exit 0, **15 files / 148 tests passed** (was 13/120
  before this task) (log `task-10-test.log`)

## Files to be committed (controller commits; implementer died first)

`server/fs-service.ts server/routes/fs-routes.ts server/context.ts server/app.ts
tests/server/fs-service.test.ts tests/server/fs-routes.test.ts` with the brief's
exact message `feat: 只读文件浏览服务与接口` + Co-Authored-By trailer.

## Self-review findings / concerns

- Controller-authored verification, not an implementer self-review: the independent
  task review still follows this report.
- `mapAccessError` maps every non-ENOENT/ENOTDIR error to 403 (`ACCESS_MESSAGE`);
  a transient EACCES on an allowed path is reported as 403 rather than 500 —
  acceptable for a local read-only panel, but worth the reviewer's eye.
- Raw route sets `Content-Length` from `stat` before streaming; a file changing
  mid-stream could truncate — acceptable for MVP, no watcher per spec.
- No RED evidence exists from the original implementer; only the controller
  reproduction above.
