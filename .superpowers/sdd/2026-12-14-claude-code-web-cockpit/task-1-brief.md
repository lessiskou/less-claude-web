> **From the plan header.** Its Global Constraints bind this task. The
> rest is context for the whole plan, not work for this task: your
> requirements are the Task 1 section after the line of dashes.

# Claude Code Local Web Cockpit Implementation Plan

**Goal:** Build a local-only web cockpit at `http://127.0.0.1:3000` that lists every local Claude Code session, runs multiple SDK-driven sessions concurrently, streams conversations, answers permission requests as cards, and previews project files read-only.

**Architecture:** One Node 22 TypeScript process runs Fastify (REST + static build) and raw `ws` for structured events. Every web-driven conversation is an Agent SDK `query()` in streaming-input mode; a runtime manager keeps warm sessions, enforces a 6-runtime cap, and releases idle runtimes. React + Vite + Zustand is the client. Session content is read only through SDK helpers (`listSessions`, `getSessionInfo`, `getSessionMessages`); the server persists only web session IDs and per-session model/permission preferences.

**Tech Stack:** TypeScript 5.9.3, Node 22.23.5, Fastify 5.12.9, `ws` 8.23.2, `@anthropic-ai/claude-agent-sdk` 0.3.346, React 19.3.1, Vite 8.4.3, Tailwind CSS 4.3.5, Zustand 5.1.0, react-markdown 10.1.0, Shiki 4.6.1, Vitest 5.1.2.

**Spec:** [`docs/superpowers/specs/2026-12-14-claude-code-web-cockpit-design.md`](../specs/2026-12-14-claude-code-web-cockpit-design.md). Executors must read both this plan and the spec.

## Global Constraints

- Platform: Windows 11, Node >=22.12 (verified 22.23.5), npm 10.9.9. Server binds `127.0.0.1` only; default port `3000`, overridable with `PORT`; no auth.
- Pin exact versions. In particular: SDK `@anthropic-ai/claude-agent-sdk@0.3.346` with peers `@anthropic-ai/sdk@1.20.0`, `@modelcontextprotocol/sdk@1.32.2`, `zod@4.6.7`; TypeScript `5.9.3` (typescript-eslint 8.75.0 requires `<6.1.0`, so never install TS 7); `@fastify/static@8.3.0` (the 8.x line matches Fastify 5; do not use 11.x).
- SDK sessions use `query()` with an `AsyncIterable<SDKUserMessage>` prompt (streaming input), `systemPrompt: { type: 'preset', preset: 'claude_code' }`, `includePartialMessages: true`, `settingSources` omitted (inherit user settings/proxy auth). `allowDangerouslySkipPermissions: true` is passed so the user can later switch to `bypassPermissions`; it does not itself change `permissionMode`.
- Never parse `~/.claude/projects/**/*.jsonl` and never build a session database. Session discovery/history must go through SDK helpers.
- App state lives at `~/.less-claude-web/state.json` and contains only `webSessionIds` and per-session model/permission preferences. Never store transcript content. A corrupt state file starts empty.
- `bypassPermissions` is never persisted. Selecting it clears the session’s persisted permission preference, so after runtime release, restart, or recreation the mode returns to `default`; other non-bypass modes persist normally.
- No auto-approval in `canUseTool`. With zero connected browser clients a permission request stays pending until a client answers.
- Constants: `HISTORY_PAGE_SIZE=200`, `IDLE_RELEASE_MS=15*60_000`, `WARM_RUNTIME_LIMIT=6`, `NO_CLIENT_RELEASE_MS=30_000`, `LIST_REFRESH_MS=10_000`, `SWEEP_INTERVAL_MS=60_000`, `TEXT_PREVIEW_LIMIT_BYTES=1_048_576`, `TOOL_RESULT_PREVIEW_CHARS=20_000`, `WRITE_PREVIEW_CHARS=4_000`.
- UI copy is Chinese; paths/code unchanged. Default dark developer theme. Before writing UI components, the implementer must load the `frontend-design` skill.
- Every commit ends with the trailer `Co-Authored-By: Claude Code <noreply@anthropic.com>`.
- Merge gate: `npm run lint`, `npm run typecheck`, `npm test`, `npm run build` all pass, then the manual checklist in Task 16.

## Review Focus

These are the five failure modes most likely to hurt a real user; each is pinned to a test in the owning task.

1. **File-browser path escape** — traversal (`..`), a junction/symlink pointing outside the approved root, or a differently-cased Windows root must never read outside the allowed directory. Pinned in Task 10 (`fs-service.test.ts`).
2. **Permission requests with no clients / reconnect** — a pending request must stay pending (never auto-allow), survive client disconnect, and reappear in the reconnect/bootstrap snapshot. Pinned in Task 7 and Task 8.
3. **Interrupt while prompts are queued** — Stop must clear the server-side queue before interrupting, and the resulting `error_during_execution` must become `idle` + “已打断”, not `error`; no queued prompt may execute afterward. Pinned in Task 5.
4. **Session list boundaries** — default list = interactive sessions + this app’s recorded web sessions; programmatic/internal and archived sessions stay hidden until the matching toggle; a web session must remain after a server restart. Pinned in Task 4.
5. **Terminal handoff while busy** — release is refused for `running`/`waiting_permission` sessions and allowed only after an idle runtime is released. Pinned in Task 6.

---

## File Structure

```
package.json                     scripts, pinned deps
tsconfig.json                    server/shared/tests typecheck (noEmit)
vitest.config.ts                 server unit tests (node)
eslint.config.js                 flat ESLint config
scripts/smoke-sdk.ts             real-SDK auth/list/history smoke check
shared/
  types.ts                       frozen DTOs: sessions, chat items, permissions, WS protocol, fs
server/
  config.ts                      env/port/paths/constants/settings self-check
  state-store.ts                 ~/.less-claude-web/state.json load + atomic save
  sdk/
    adapter.ts                   SdkAdapter interface + real SDK binding
    mapping.ts                   SDK messages/history → shared DTOs; tool-card detail
  session-catalog.ts             listSessions + web records + runtime overlay → projects
  history-service.ts             getSessionMessages → normalized HistoryPage
  permissions.ts                 PermissionBroker: pending cards/questions, first answer wins
  runtime/
    prompt-queue.ts              async input queue with push/close/size
    runtime.ts                   SessionRuntime: start query, queue, interrupt, release, states
    manager.ts                   RuntimeManager: warm cap, idle sweep, prefs, handoff, no-client release
  ws-hub.ts                      per-client scopes, subscribe replay, WS actions, broadcasts
  bootstrap.ts                   buildBootstrap shared by REST and WS
  fs-service.ts                  read-only dirs/tree/file/raw with root containment
  context.ts                     createContext(): wire services, late-bound hub emitter
  app.ts                         buildApp(): Fastify routes, static build, WS upgrade
  index.ts                       startup, initial catalog refresh, 10s refresh loop, shutdown
  routes/
    session-routes.ts            /api/health, /api/bootstrap, /api/sessions/:id/messages
    fs-routes.ts                 /api/fs/dirs, /tree, /file (JSON + raw)
web/
  index.html
  vite.config.ts                 root=web, React+Tailwind, /api + /ws proxy
  tsconfig.json                  DOM/JSX typecheck
  vitest.config.ts               jsdom component tests
  src/
    main.tsx, App.tsx, styles.css
    api.ts                       typed REST client
    ws.ts                        reconnecting WebSocket client
    store.ts                     Zustand store + event reducer
    format.ts                    relative time, bytes, cost, duration
    components/
      Sidebar.tsx, NewSessionDialog.tsx, EmptyState.tsx
      SessionHeader.tsx, MessageList.tsx, ToolCard.tsx, Composer.tsx
      PermissionCard.tsx, QuestionCard.tsx, PendingRequests.tsx
      FilePanel.tsx, FileTree.tsx, FilePreview.tsx
      useNotifications.ts        browser notification + title count
tests/
  helpers/fake-sdk.ts            FakeSdkAdapter + FakeQueryHandle (no network)
  server/
    config.test.ts, app.test.ts, state-store.test.ts
    mapping.test.ts, adapter.test.ts
    session-catalog.test.ts, history-service.test.ts
    prompt-queue.test.ts, runtime.test.ts, manager.test.ts
    permissions.test.ts, ws-hub.test.ts, bootstrap.test.ts
    fs-service.test.ts, fs-routes.test.ts
    app-integration.test.ts
web/src/
  store.test.ts, format.test.ts, ws.test.ts
  components/*.test.tsx
```

Milestones map to the spec as: M1 scaffold/list/history = Tasks 1–4, 9, 11–12; M2 runtime/permissions = Tasks 5–8, 13–14; M3 files = Tasks 10, 15; M4 hardening = Task 16.

---

### Task 1: Scaffold, config, health endpoint, and real-SDK smoke check

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `eslint.config.js`
- Create: `server/config.ts`, `server/app.ts`, `server/index.ts`
- Create: `scripts/smoke-sdk.ts`
- Test: `tests/server/config.test.ts`, `tests/server/app.test.ts`

**Interfaces:**
- Produces:
```ts
export interface Config {
  host: '127.0.0.1';
  port: number;              // PORT env, default 3000, integer 1..65535
  dev: boolean;              // --dev CLI flag
  homeDir: string;
  repoRoot: string;
  stateFilePath: string;     // <homeDir>/.less-claude-web/state.json
  settingsPath: string;      // <homeDir>/.claude/settings.json
  webDistDir: string;        // <repoRoot>/web/dist
}
export function loadConfig(
  env: NodeJS.ProcessEnv,
  opts?: { homeDir?: string; repoRoot?: string; dev?: boolean },
): Config;

export interface ProxySettingsCheck { found: boolean; baseUrl?: string }
export function checkProxySettings(settingsPath: string): Promise<ProxySettingsCheck>;

export function buildApp(config: Config): FastifyInstance; // GET /api/health -> { ok: true }
```

- [ ] **Step 1: Create the project manifest and tool configs, then install**

`package.json` is `"private": true`, `"type": "module"`, engines `>=22.12.0`. Pin the versions from Global Constraints. Dependencies: `@anthropic-ai/claude-agent-sdk@0.3.346`, `@anthropic-ai/sdk@1.20.0`, `@modelcontextprotocol/sdk@1.32.2`, `zod@4.6.7`, `fastify@5.12.9`, `@fastify/static@8.3.0`, `ws@8.23.2`, `react@19.3.1`, `react-dom@19.3.1`, `react-markdown@10.1.0`, `remark-gfm@4.0.1`, `zustand@5.1.0`, `lucide-react@1.91.0`, `shiki@4.6.1`. Dev dependencies: `typescript@5.9.3`, `tsx@4.23.16`, `vitest@5.1.2`, `vite@8.4.3`, `@vitejs/plugin-react@6.3.1`, `tailwindcss@4.3.5`, `@tailwindcss/vite@4.3.5`, `jsdom@31.3.0`, `@testing-library/react@16.3.3`, `@testing-library/dom@10.4.2`, `@testing-library/user-event@14.6.15`, `@types/react@19.3.3`, `@types/react-dom@19.3.0`, `@types/node@22.20.8`, `@types/ws@8.18.2`, `eslint@10.17.0`, `typescript-eslint@8.75.0`, `@eslint/js@10.0.1`, `globals@17.15.0`, `concurrently@10.1.0`.

Scripts for this task: `"dev:server": "tsx watch server/index.ts --dev"`, `"start": "tsx server/index.ts"`, `"test": "vitest run --config vitest.config.ts"`, `"typecheck": "tsc --noEmit -p tsconfig.json"`, `"lint": "eslint ."`, `"smoke": "tsx scripts/smoke-sdk.ts"`.

`tsconfig.json`: `target ES2022`, `module ESNext`, `moduleResolution Bundler`, `strict`, `noUncheckedIndexedAccess`, `esModuleInterop`, `skipLibCheck`, `noEmit`, `types: ["node"]`; include `server`, `shared`, `tests`, `scripts`, `vitest.config.ts`.

`vitest.config.ts`: node environment, include `tests/server/**/*.test.ts`, `testTimeout: 15000`.

`eslint.config.js`: flat config; ignore `node_modules`, `web/dist`, `coverage`; JS recommended for config files; `typescript-eslint` recommended for `.ts/.tsx`; Node globals for server/tests/scripts; browser globals for `web/src`.

Run `npm install`.

- [ ] **Step 2: Write the failing config test**

```ts
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkProxySettings, loadConfig } from '../../server/config';

describe('loadConfig', () => {
  it('defaults to 127.0.0.1:3000 and derives paths', () => {
    const c = loadConfig({}, { homeDir: 'C:/tmp/home', repoRoot: 'C:/repo' });
    expect(c.host).toBe('127.0.0.1');
    expect(c.port).toBe(3000);
    expect(c.dev).toBe(false);
    expect(c.stateFilePath).toBe(path.join('C:/tmp/home', '.less-claude-web', 'state.json'));
    expect(c.settingsPath).toBe(path.join('C:/tmp/home', '.claude', 'settings.json'));
    expect(c.webDistDir).toBe(path.join('C:/repo', 'web', 'dist'));
  });

  it('honors PORT and rejects invalid values', () => {
    expect(loadConfig({ PORT: '4100' }).port).toBe(4100);
    expect(() => loadConfig({ PORT: 'abc' })).toThrow(/PORT/);
    expect(() => loadConfig({ PORT: '0' })).toThrow(/PORT/);
  });

  it('checks proxy settings without throwing on missing/corrupt files', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lcw-cfg-'));
    const file = path.join(dir, 'settings.json');
    try {
      await fs.writeFile(file, JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:3425', ANTHROPIC_AUTH_TOKEN: 'x' } }));
      expect(await checkProxySettings(file)).toEqual({ found: true, baseUrl: 'http://127.0.0.1:3425' });
      expect((await checkProxySettings(path.join(dir, 'missing.json'))).found).toBe(false);
      await fs.writeFile(file, '{bad');
      expect((await checkProxySettings(file)).found).toBe(false);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
```

- [ ] **Step 3: Run the config test and verify it fails**

Run: `npm test -- tests/server/config.test.ts`
Expected: FAIL because `../../server/config` does not exist.

- [ ] **Step 4: Implement `server/config.ts`**

Resolve `homeDir` (`os.homedir()`), `repoRoot` (the directory containing `package.json`, found from `import.meta.url`), `port` (parse `env.PORT` only when set, integer 1..65535), `dev` from the option. Implement `checkProxySettings`: read and `JSON.parse` the file; return `{found:true, baseUrl}` when `env.ANTHROPIC_BASE_URL` or `env.ANTHROPIC_AUTH_TOKEN` is a non-empty string, `{found:false}` for missing/corrupt/absent keys (never throw). Export the server-only constants from Global Constraints: `IDLE_RELEASE_MS`, `WARM_RUNTIME_LIMIT`, `NO_CLIENT_RELEASE_MS`, `LIST_REFRESH_MS`, `SWEEP_INTERVAL_MS`, `TEXT_PREVIEW_LIMIT_BYTES`, `TOOL_RESULT_PREVIEW_CHARS`, `WRITE_PREVIEW_CHARS`. `HISTORY_PAGE_SIZE` and `WS_PATH` are exported from `shared/types.ts` in Task 2 instead, so there is one source of truth.

- [ ] **Step 5: Run the config test and verify it passes**

Run: `npm test -- tests/server/config.test.ts`
Expected: PASS.

- [ ] **Step 6: Write the failing health-route test**

```ts
import { describe, expect, it } from 'vitest';
import { buildApp } from '../../server/app';
import { loadConfig } from '../../server/config';

it('serves GET /api/health', async () => {
  const app = buildApp(loadConfig({}, { dev: true }));
  const res = await app.inject({ method: 'GET', url: '/api/health' });
  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({ ok: true });
  await app.close();
});
```

- [ ] **Step 7: Run the health test and verify it fails**

Run: `npm test -- tests/server/app.test.ts`
Expected: FAIL because `server/app.ts` does not exist.

- [ ] **Step 8: Implement `server/app.ts` and `server/index.ts`**

`buildApp` returns a Fastify instance with `GET /api/health`. `index.ts` parses `process.argv.includes('--dev')`, loads config, awaits `checkProxySettings` and logs one warning when not found, builds the app, and calls `listen({ host: config.host, port: config.port })`. Catch `EADDRINUSE` and print `端口 <port> 已被占用，请关闭占用进程或设置 PORT 后重试。` then `process.exit(1)`. Log the URL on success.

- [ ] **Step 9: Run the health test and verify it passes**

Run: `npm test -- tests/server/app.test.ts`
Expected: PASS.

- [ ] **Step 10: Write and run the real-SDK smoke check**

`scripts/smoke-sdk.ts` calls `query()` with:
```ts
const sessionId = crypto.randomUUID();
const q = query({
  prompt: '只回复 OK，不要调用工具。',
  options: {
    cwd: process.cwd(),
    systemPrompt: { type: 'preset', preset: 'claude_code' },
    permissionMode: 'dontAsk',
    maxTurns: 1,
    sessionId,
  },
});
```
Iterate the messages, capture the `system/init` (`session_id`, `model`, `apiKeySource`) and the `result` (`subtype`, `is_error`). Then call `getSessionInfo(sessionId)` and `getSessionMessages(sessionId)` and print whether both are found. Exit `1` unless the result has `is_error === false`, the init `session_id` equals the preassigned UUID, the info is found, and history has at least 2 messages.

Run: `npm run smoke`
Expected: prints `init session_id=<uuid> model=<model> apiKeySource=<…>`, `result subtype=success is_error=false`, `sessionInfo=found messages>=2`; exit 0.

If it fails with proxy/authentication errors, apply the spec’s fallbacks and record which one worked in the commit message: (A) pass `options.env = { ...process.env, ...settingsEnv }` built from `~/.claude/settings.json`; (B) pass `pathToClaudeCodeExecutable` pointing at `where claude`. Do not proceed to Task 3 until a minimal SDK session succeeds; the adapter in Task 3 must use the same working configuration.

- [ ] **Step 11: Lint, typecheck, commit**

Run: `npm run lint && npm run typecheck && npm test`
Expected: all pass.
```bash
git add package.json package-lock.json tsconfig.json vitest.config.ts eslint.config.js server/config.ts server/app.ts server/index.ts scripts/smoke-sdk.ts tests/server/config.test.ts tests/server/app.test.ts
git commit -m "chore: 搭建脚手架并验证 SDK 鉴权" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

