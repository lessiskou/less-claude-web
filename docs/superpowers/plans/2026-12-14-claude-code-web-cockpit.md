# Claude Code Local Web Cockpit Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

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

### Task 2: Freeze the shared protocol and implement the app state store

**Files:**
- Create: `shared/types.ts`
- Create: `server/state-store.ts`
- Test: `tests/server/state-store.test.ts`

**Interfaces:**
- Produces the frozen contract below (exact names matter; later tasks consume these):
```ts
export const PERMISSION_MODES = ['default','acceptEdits','plan','auto','dontAsk','bypassPermissions'] as const;
export type PermissionMode = typeof PERMISSION_MODES[number];
export const HISTORY_PAGE_SIZE = 200;
export const WS_PATH = '/ws';

export type ManagedStatus = 'running' | 'waiting_permission' | 'idle' | 'error';
export type SessionStatus = ManagedStatus | 'external';
export type SessionSource = 'web' | 'external' | 'internal';

export interface SessionSummary {
  sessionId: string;
  title: string; summary?: string; firstPrompt?: string;
  cwd?: string; gitBranch?: string;
  lastModified: number; createdAt?: number; archived?: boolean;
  source: SessionSource; status: SessionStatus;
  model?: string; permissionMode?: PermissionMode;
  runtimeActive: boolean; queuedCount: number;
}
export interface ProjectGroup { key: string; name: string; cwd?: string; sessions: SessionSummary[]; }

export type AssistantBlock =
  | { type: 'text'; text: string }
  | { type: 'thinking'; text: string }
  | { type: 'tool_use'; toolUseId: string; name: string; input: Record<string, unknown> };
export interface UserItem { kind: 'user'; id: string; text: string; timestamp?: string }
export interface AssistantItem { kind: 'assistant'; id: string; blocks: AssistantBlock[]; timestamp?: string }
export interface ToolResultItem { kind: 'tool_result'; id: string; toolUseId: string; content: string; isError: boolean; truncated: boolean }
export interface SystemNoteItem { kind: 'system'; id: string; text: string; level: 'info'|'warning'|'error' }
export interface TurnResultItem {
  kind: 'turn_result'; id: string;
  subtype: 'success'|'error_during_execution'|'error_max_turns'|'error_max_budget_usd'|'error_max_structured_output_retries'|'interrupted';
  durationMs: number; costUsd: number; numTurns: number; errors?: string[];
}
export type ChatItem = UserItem | AssistantItem | ToolResultItem | SystemNoteItem | TurnResultItem;
export interface HistoryPage { items: ChatItem[]; offset: number; total: number; hasMore: boolean }

export type ToolCallDetail =
  | { kind: 'bash'; command: string; description?: string }
  | { kind: 'edit'; filePath: string; oldText: string; newText: string }
  | { kind: 'write'; filePath: string; contentPreview: string; truncated: boolean }
  | { kind: 'read'; filePath: string }
  | { kind: 'plan'; plan: string }
  | { kind: 'generic'; summary: string; input: Record<string, unknown> };
export interface PermissionRequest {
  requestId: string; sessionId: string; toolUseId: string; toolName: string;
  title?: string; description?: string; decisionReason?: string; blockedPath?: string;
  canAllowForSession: boolean; detail: ToolCallDetail; createdAt: number;
}
export interface AskQuestionOption { label: string; description: string; preview?: string }
export interface AskQuestion { question: string; header: string; options: AskQuestionOption[]; multiSelect: boolean }
export interface QuestionRequest { requestId: string; sessionId: string; toolUseId: string; questions: AskQuestion[]; createdAt: number }
export type PermissionDecision =
  | { decision: 'allow' } | { decision: 'allow_session' } | { decision: 'deny'; message?: string };
export type PermissionOutcome = 'allow' | 'deny' | 'allow_session' | 'cancelled';

export interface BootstrapPayload {
  sessions: SessionSummary[]; projects: ProjectGroup[]; allowedRoots: string[];
  defaultModel: string | null; defaultPermissionMode: PermissionMode;
  pendingPermissions: PermissionRequest[]; pendingQuestions: QuestionRequest[];
}

export type ClientMessage =
  | { type: 'subscribe'; sessionId: string }
  | { type: 'prompt'; sessionId: string; text: string; clientMessageId: string }
  | { type: 'create_session'; sessionId: string; cwd: string; prompt: string; clientMessageId: string; model?: string; permissionMode?: PermissionMode }
  | { type: 'interrupt'; sessionId: string }
  | { type: 'release_session'; sessionId: string }
  | { type: 'permission_response'; sessionId: string; requestId: string; decision: PermissionDecision }
  | { type: 'question_answer'; sessionId: string; requestId: string; answers: Record<string, string> }
  | { type: 'set_model'; sessionId: string; model: string | null }
  | { type: 'set_permission_mode'; sessionId: string; mode: PermissionMode }
  | { type: 'refresh_sessions'; scope: 'default' | 'all'; includeArchived: boolean };

export type ServerEvent =
  | { type: 'bootstrap'; payload: BootstrapPayload }
  | { type: 'session_state'; sessionId: string; status: SessionStatus; model?: string; permissionMode?: PermissionMode; runtimeActive: boolean; queuedCount: number }
  | { type: 'user_message'; sessionId: string; item: UserItem }
  | { type: 'assistant_message'; sessionId: string; item: AssistantItem }
  | { type: 'stream_delta'; sessionId: string; messageId: string; blockIndex: number; blockType: 'text'|'thinking'; text: string }
  | { type: 'tool_result'; sessionId: string; item: ToolResultItem }
  | { type: 'permission_request'; sessionId: string; request: PermissionRequest }
  | { type: 'question_request'; sessionId: string; request: QuestionRequest }
  | { type: 'permission_resolved'; sessionId: string; requestId: string; outcome: PermissionOutcome }
  | { type: 'result'; sessionId: string; item: TurnResultItem }
  | { type: 'error'; sessionId?: string; message: string; code?: 'handoff_blocked'|'runtime_error'|'unknown_session'|'bad_request' }
  | { type: 'sessions_updated'; sessions: SessionSummary[]; projects: ProjectGroup[] };

export interface DirEntry { name: string; path: string; kind: 'dir'|'file'|'symlink' }
export interface TreeResponse { root: string; path: string; entries: DirEntry[] }
export interface DirsResponse { path: string; parent: string | null; entries: DirEntry[] }
export type FilePreviewResponse =
  | { kind: 'text'; path: string; size: number; content: string; truncated: boolean; language?: string }
  | { kind: 'image'; path: string; size: number; mime: string }
  | { kind: 'binary'; path: string; size: number; mime: string; message: string };
```
- Produces state store:
```ts
export interface SessionPreferences { model?: string; permissionMode?: Exclude<PermissionMode, 'bypassPermissions'> }
export interface SessionPreferencesInput { model?: string | null; permissionMode?: PermissionMode | null }
export class StateStore {
  constructor(filePath: string);
  load(): Promise<void>;                     // missing/corrupt -> empty, never throws
  listWebSessionIds(): string[];
  isWebSession(sessionId: string): boolean;
  getPreferences(sessionId: string): SessionPreferences | undefined;
  addWebSession(sessionId: string): Promise<void>;   // dedupe, atomic save
  setPreferences(sessionId: string, prefs: SessionPreferencesInput): Promise<void>;
}
```
- Persisted file shape: `{ version: 1, webSessionIds: string[], preferences: Record<string, SessionPreferences> }`.

- [ ] **Step 1: Write the failing state-store tests**

```ts
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { StateStore } from '../../server/state-store';

const dirs: string[] = [];
async function tmpStore() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lcw-state-'));
  dirs.push(dir);
  const file = path.join(dir, 'state.json');
  const store = new StateStore(file);
  await store.load();
  return { dir, file, store };
}
afterEach(async () => { await Promise.all(dirs.splice(0).map(d => fs.rm(d, { recursive: true, force: true }))); });

describe('StateStore', () => {
  it('starts empty when missing or corrupt', async () => {
    const { file, store } = await tmpStore();
    expect(store.listWebSessionIds()).toEqual([]);
    await fs.writeFile(file, '{not json');
    const second = new StateStore(file); await second.load();
    expect(second.listWebSessionIds()).toEqual([]);
  });

  it('dedupes web sessions and persists version 1 atomically', async () => {
    const { file, store } = await tmpStore();
    await store.addWebSession('s1'); await store.addWebSession('s1');
    const raw = JSON.parse(await fs.readFile(file, 'utf8'));
    expect(raw.version).toBe(1); expect(raw.webSessionIds).toEqual(['s1']);
    expect((await fs.readdir(path.dirname(file))).some(n => n.endsWith('.tmp'))).toBe(false);
  });

  it('merges preferences, deletes with null, and clears the saved mode on bypassPermissions', async () => {
    const { store } = await tmpStore();
    await store.setPreferences('s1', { model: 'opus', permissionMode: 'plan' });
    await store.setPreferences('s1', { model: null });
    expect(store.getPreferences('s1')).toEqual({ model: undefined, permissionMode: 'plan' });
    await store.setPreferences('s1', { permissionMode: 'bypassPermissions' });
    expect(store.getPreferences('s1')).toBeUndefined();
  });
});
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm test -- tests/server/state-store.test.ts`
Expected: FAIL because `shared/types.ts` / `server/state-store.ts` do not exist.

- [ ] **Step 3: Implement `shared/types.ts` and `server/state-store.ts`**

Create the frozen types exactly as declared above. State store: in-memory state initialized to the empty shape; `load()` parses and validates shape defensively (unknown/invalid fields dropped); all saves serialize through a promise chain, write `<file>.tmp`, then `rename`. Ensure the state directory exists on save. `setPreferences` merges non-null fields, removes `model` on `model: null`, and treats `permissionMode: 'bypassPermissions'` as “delete the stored permissionMode” (it is never written); delete the whole preference entry and return `undefined` when no fields remain.

- [ ] **Step 4: Run the test and verify it passes**

Run: `npm test -- tests/server/state-store.test.ts`
Expected: PASS.

- [ ] **Step 5: Typecheck, lint, commit**

Run: `npm run typecheck && npm run lint`
Expected: pass.
```bash
git add shared/types.ts server/state-store.ts tests/server/state-store.test.ts
git commit -m "feat: 定义共享协议与应用状态存储" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 3: SDK adapter and message normalization

**Files:**
- Create: `server/sdk/adapter.ts`, `server/sdk/mapping.ts`
- Create: `tests/helpers/fake-sdk.ts`
- Test: `tests/server/mapping.test.ts`, `tests/server/adapter.test.ts`

**Interfaces:**
- Produces:
```ts
// adapter.ts
export interface CanUseToolAsk {
  requestId: string; toolUseID: string; signal: AbortSignal;
  suggestions?: PermissionUpdate[]; blockedPath?: string; decisionReason?: string;
  title?: string; displayName?: string; description?: string; defaultToNo?: boolean;
}
export type CanUseToolHandler =
  (toolName: string, input: Record<string, unknown>, ask: CanUseToolAsk) => Promise<PermissionResult | null>;
export interface RuntimeQueryOptions {
  cwd: string; resume?: string; sessionId?: string; model?: string;
  permissionMode: PermissionMode; canUseTool: CanUseToolHandler; abortController: AbortController;
}
export interface RuntimeQueryInput { prompt: AsyncIterable<SDKUserMessage>; options: RuntimeQueryOptions }
export interface RuntimeQueryHandle extends AsyncIterable<SDKMessage> {
  interrupt(): Promise<unknown>;
  setModel(model?: string): Promise<void>;
  setPermissionMode(mode: PermissionMode): Promise<{ mode?: PermissionMode } | undefined>;
}
export interface SdkAdapter {
  startQuery(input: RuntimeQueryInput): RuntimeQueryHandle;
  listSessions(opts?: { includeProgrammatic?: boolean }): Promise<SDKSessionInfo[]>;
  getSessionInfo(sessionId: string): Promise<SDKSessionInfo | undefined>;
  getSessionMessages(sessionId: string, opts?: { limit?: number; offset?: number }): Promise<SessionMessage[]>;
}
export function createSdkAdapter(bindings?: SdkBindings): SdkAdapter;
```
  `SdkBindings` wraps the four SDK functions so tests can inject fakes. Real binding passes `query({ prompt, options })` and maps options: `cwd`, `resume`, `sessionId`, `model`, `permissionMode`, `includePartialMessages: true`, `systemPrompt: { type: 'preset', preset: 'claude_code' }`, `canUseTool`, `abortController`, `allowDangerouslySkipPermissions: true`, `settingSources` omitted. Apply the Task 1 fallback configuration only if the smoke required it.
- Produces mapping functions in `mapping.ts`:
```ts
export function normalizeAssistantMessage(msg: SDKAssistantMessage): AssistantItem;
export function normalizeHistoryMessages(messages: SessionMessage[]): ChatItem[];
export function normalizeToolResults(msg: SDKUserMessage): ToolResultItem[];
export function mapStreamEvent(partial: SDKPartialAssistantMessage, currentMessageId: string | undefined):
  { messageId: string | null; deltas: { blockIndex: number; blockType: 'text'|'thinking'; text: string }[] };
export function deriveToolCallDetail(toolName: string, input: Record<string, unknown>): ToolCallDetail;
export function parseAskUserQuestionInput(input: Record<string, unknown>): AskQuestion[] | null;
export function normalizeTurnResult(msg: SDKResultMessage, interrupted: boolean): TurnResultItem;
```
- Test helper produces:
```ts
// tests/helpers/fake-sdk.ts
export class FakeQueryHandle implements RuntimeQueryHandle {
  readonly receivedPrompts: SDKUserMessage[];
  pushMessage(msg: SDKMessage): void;
  finish(): void;
  requestPermission(toolName: string, input: Record<string, unknown>, ask: CanUseToolAsk): Promise<PermissionResult | null>;
  interrupt(): Promise<void>; setModel(model?: string): Promise<void>; setPermissionMode(mode: PermissionMode): Promise<{ mode?: PermissionMode }>;
}
export class FakeSdkAdapter implements SdkAdapter {
  sessions: SDKSessionInfo[]; messages: Record<string, SessionMessage[]>;
  readonly queries: FakeQueryHandle[];
  startQuery(input: RuntimeQueryInput): RuntimeQueryHandle; // stores the input and begins consuming prompt
  listSessions(opts?: { includeProgrammatic?: boolean }): Promise<SDKSessionInfo[]>;
  getSessionInfo(id: string): Promise<SDKSessionInfo | undefined>;
  getSessionMessages(id: string, opts?: { limit?: number; offset?: number }): Promise<SessionMessage[]>;
}
```
  `FakeQueryHandle` auto-ends its message iterator when the input prompt iterable closes and its message queue is empty, so `release()` never waits the full 5s; `finish()` forces the same immediately. It records every prompt message it receives.

- [ ] **Step 1: Write the failing mapping tests**

Cover:
1. `normalizeAssistantMessage` maps text, thinking, and `tool_use` blocks; ignores unknown block types.
2. `normalizeHistoryMessages` flattens a user text message, an assistant text+tool_use message, and a user tool_result message into the right `ChatItem` order and ids (`user`/`assistant` use the `SessionMessage.uuid`; tool results use `tool_result:<toolUseId>`).
3. `normalizeToolResults` joins text tool-result content arrays, labels images as `[图片]`, and sets `isError` from `is_error`.
4. Tool-result content is capped at `TOOL_RESULT_PREVIEW_CHARS` with `truncated: true`.
5. `mapStreamEvent`: `message_start` returns its message id with no deltas; `content_block_delta` returns `text_delta`/`thinking_delta` text and otherwise no deltas.
6. `deriveToolCallDetail` returns bash command, edit old/new, write preview capped at `WRITE_PREVIEW_CHARS`, read path, plan text for `ExitPlanMode` when `input.plan` is a string, and generic otherwise.
7. `parseAskUserQuestionInput` returns normalized questions and clamps to 4; invalid input returns `null`.
8. `normalizeTurnResult` maps SDK error subtypes and `interrupted` to the shared `TurnResultItem`, including duration/cost/turns/errors.

Example for the history fixture:
```ts
const history = [
  { type: 'user', uuid: 'u1', session_id: 's', parent_tool_use_id: null, parent_agent_id: null,
    message: { role: 'user', content: [{ type: 'text', text: 'hi' }] } },
  { type: 'assistant', uuid: 'a1', session_id: 's', parent_tool_use_id: null, parent_agent_id: null,
    message: { id: 'm1', role: 'assistant', content: [
      { type: 'text', text: 'running' },
      { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } },
    ] } },
] as SessionMessage[];
const items = normalizeHistoryMessages(history);
expect(items.map(i => i.kind)).toEqual(['user', 'assistant']);
expect(items[1]).toMatchObject({ kind: 'assistant', id: 'a1' });
```

- [ ] **Step 2: Run the mapping test and verify it fails**

Run: `npm test -- tests/server/mapping.test.ts`
Expected: FAIL because mapping does not exist.

- [ ] **Step 3: Implement `server/sdk/mapping.ts`**

Use defensive runtime guards for `unknown` message content; never throw on unknown block shapes. Follow the ids and caps from Interfaces/Global Constraints. Keep subagent messages out of the main thread (`parent_tool_use_id !== null` is filtered by the runtime, not here unless normalizing live assistant messages — `normalizeAssistantMessage` should return the item and let callers decide).

- [ ] **Step 4: Run the mapping test and verify it passes**

Run: `npm test -- tests/server/mapping.test.ts`
Expected: PASS.

- [ ] **Step 5: Write the failing adapter test**

With an injected fake `query` binding that captures its argument and returns a fake async generator, assert:
- `options.systemPrompt` is `{ type: 'preset', preset: 'claude_code' }`;
- `options.includePartialMessages` is `true`;
- `options.cwd`, `resume`, `sessionId`, `model`, `permissionMode`, and `abortController` pass through;
- `options.allowDangerouslySkipPermissions` is `true`;
- `options.settingSources` is `undefined`;
- the wrapped `canUseTool` forwards `requestId`, `toolUseID`, `signal`, `suggestions`, and the prompt text to the handler and returns its `PermissionResult`.

Also seed a `FakeSdkAdapter` and assert list/info/messages delegates return the seeded values.

- [ ] **Step 6: Run the adapter test and verify it fails**

Run: `npm test -- tests/server/adapter.test.ts`
Expected: FAIL because `server/sdk/adapter.ts` does not exist.

- [ ] **Step 7: Implement `server/sdk/adapter.ts` and `tests/helpers/fake-sdk.ts`**

Implement the adapter options exactly as in Interfaces. Implement the fake with a controllable message queue; `startQuery` consumes `input.prompt` in the background, recording each message in `receivedPrompts`, and exposes `requestPermission()` that invokes `input.options.canUseTool`. `listSessions` returns `sessions`, filtered by `includeProgrammatic` using a `programmatic?: boolean` marker on test fixtures. `getSessionMessages` applies offset/limit when present.

- [ ] **Step 8: Run both tests and verify they pass**

Run: `npm test -- tests/server/mapping.test.ts tests/server/adapter.test.ts`
Expected: PASS.

- [ ] **Step 9: Lint, typecheck, commit**

Run: `npm run lint && npm run typecheck`
Expected: pass.
```bash
git add server/sdk/adapter.ts server/sdk/mapping.ts tests/helpers/fake-sdk.ts tests/server/mapping.test.ts tests/server/adapter.test.ts
git commit -m "feat: 封装 SDK 适配层与消息归一化" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 4: Session catalog and paginated history service

**Files:**
- Create: `server/session-catalog.ts`, `server/history-service.ts`
- Test: `tests/server/session-catalog.test.ts`, `tests/server/history-service.test.ts`

**Interfaces:**
- Produces:
```ts
export interface RuntimeSessionLite {
  sessionId: string; cwd: string; status: ManagedStatus; model?: string;
  permissionMode: PermissionMode; queuedCount: number; lastActivityAt: number; titleHint?: string;
}
export interface SessionCatalogDeps {
  sdk: Pick<SdkAdapter, 'listSessions' | 'getSessionInfo'>;
  state: Pick<StateStore, 'listWebSessionIds' | 'isWebSession' | 'getPreferences'>;
  runtimeSessions: () => RuntimeSessionLite[];
  now?: () => number;
}
export class SessionCatalog {
  constructor(deps: SessionCatalogDeps);
  refresh(): Promise<void>;  // calls listSessions({includeProgrammatic:false}) and listSessions({includeProgrammatic:true}) + getSessionInfo for recorded web ids missing from both
  getSessions(opts: { scope: 'default'|'all'; includeArchived: boolean }): SessionSummary[];
  getProjects(opts: { scope: 'default'|'all'; includeArchived: boolean }): ProjectGroup[];
  findSession(sessionId: string): SessionSummary | undefined; // merged all + archived + runtime
  allowedRoots(): string[]; // deduped cwds across all known sessions and runtime sessions
}

export interface HistoryServiceDeps { sdk: Pick<SdkAdapter, 'getSessionMessages'>; pageSize?: number }
export class HistoryService {
  constructor(deps: HistoryServiceDeps);
  getPage(sessionId: string, opts?: { limit?: number; offset?: number }): Promise<HistoryPage>;
}
```
- Catalog rules: `source = 'web'` when the id is a recorded web session; `'internal'` when it appears only in `includeProgrammatic:true` and is neither interactive nor web-recorded; otherwise `'external'`. `status` = runtime overlay when active; otherwise `'idle'` for web sessions and `'external'` for external/internal. Title = `customTitle ?? summary ?? firstPrompt ?? runtime titleHint ?? '(无标题)'`. Hide `archived === true` unless `includeArchived`. Sort `lastModified` desc; group by `cwd` (undefined group key `unknown`, name `未知目录`), project name = `path.basename(cwd)` or the cwd itself for a drive root. Runtime-only sessions are synthesized with `source='web'` when recorded, else `'external'`, `lastModified=lastActivityAt`, `runtimeActive=true`, and the runtime’s status/model/permission/queuedCount.
- History rules: call `getSessionMessages(sessionId)` with no limit, normalize, then slice. Default `limit=HISTORY_PAGE_SIZE` (clamped 1..500); default `offset=max(0, total-limit)` (latest page); explicit offset clamped to `[0, total]`; `hasMore = offset > 0`; return `offset` as the start index of the returned slice.

- [ ] **Step 1: Write the failing catalog tests**

Seed a `FakeSdkAdapter` with:
- interactive `ext1` (cwd `C:/proj/a`, lastModified 30);
- programmatic `int1` returned only when `includeProgrammatic:true` (cwd `C:/proj/b`);
- archived interactive `arch1` (archived true);
- recorded web session `web1` present only via `getSessionInfo` (programmatic), with state `webSessionIds=['web1']`;
- runtime-only `web2` reported by `runtimeSessions` (cwd `C:/proj/a`, status running, titleHint '新任务').

Assertions:
1. Default scope excludes `int1`; includes `ext1`, `web1`, `web2`; `arch1` hidden by default.
2. `scope:'all'` includes `int1` marked `internal`, and `includeArchived:true` includes `arch1`.
3. `web1` is `source:'web'` and no runtime → status `idle`; `ext1` is `external`; `web2` is synthesized with title `新任务`, status `running`, `runtimeActive:true`.
4. Runtime overlay changes `ext1`’s status to `waiting_permission` when runtimeSessions reports it.
5. Projects group by cwd, sorted sessions, counts, and project name derivation.
6. `findSession` finds `web1`/`int1` even when default scope hides them.
7. `allowedRoots` contains cwds from all sessions + runtime sessions, deduped case-insensitively.

- [ ] **Step 2: Run the catalog test and verify it fails**

Run: `npm test -- tests/server/session-catalog.test.ts`
Expected: FAIL because the catalog does not exist.

- [ ] **Step 3: Implement `server/session-catalog.ts`**

Implement `refresh()` with the two `listSessions` calls and `getSessionInfo` for missing recorded ids (skip undefined results). Cache the merged raw lists; derive summaries on demand so runtime overlay is always live. A web id with no discoverable info and no runtime is omitted. Keep `findSession` independent of the current scope/archive filter.

- [ ] **Step 4: Run the catalog test and verify it passes**

Run: `npm test -- tests/server/session-catalog.test.ts`
Expected: PASS.

- [ ] **Step 5: Write the failing history tests**

With 450 normalized fixture messages, assert: no params returns 200 items starting at offset 250, `hasMore:true`, `total:450`; `offset:50,limit:200` returns 50..249; `offset:0,limit:200` returns 0..199 and `hasMore:false`; limit clamps; unknown/empty session returns an empty page with `total:0`. Also assert the fake received only the session id (no limit/offset passed through, because the service reads all then slices).

- [ ] **Step 6: Run the history test and verify it fails**

Run: `npm test -- tests/server/history-service.test.ts`
Expected: FAIL because the service does not exist.

- [ ] **Step 7: Implement `server/history-service.ts`**

Use `normalizeHistoryMessages` from Task 3. Enforce the offset/limit math above; never throw for an empty transcript.

- [ ] **Step 8: Run both tests and verify they pass**

Run: `npm test -- tests/server/session-catalog.test.ts tests/server/history-service.test.ts`
Expected: PASS.

- [ ] **Step 9: Lint, typecheck, commit**

Run: `npm run lint && npm run typecheck`
Expected: pass.
```bash
git add server/session-catalog.ts server/history-service.ts tests/server/session-catalog.test.ts tests/server/history-service.test.ts
git commit -m "feat: 会话目录与历史分页服务" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 5: Async prompt queue and SessionRuntime state machine

**Files:**
- Create: `server/runtime/prompt-queue.ts`, `server/runtime/runtime.ts`
- Test: `tests/server/prompt-queue.test.ts`, `tests/server/runtime.test.ts`

**Interfaces:**
- Produces:
```ts
// prompt-queue.ts
export class AsyncPromptQueue<T> implements AsyncIterable<T> {
  push(item: T): void;          // throws QueueClosedError after close
  close(): void;
  get size(): number;
}
export class QueueClosedError extends Error {}

// runtime.ts
export interface ToolPermissionParams {
  sessionId: string; toolName: string; input: Record<string, unknown>;
  requestId: string; toolUseId: string; signal: AbortSignal;
  suggestions?: PermissionUpdate[]; blockedPath?: string; decisionReason?: string;
  title?: string; displayName?: string; description?: string; defaultToNo?: boolean;
}
export interface PermissionsPort {
  handleToolPermission(params: ToolPermissionParams): Promise<PermissionResult | null>;
  cancelForSession(sessionId: string): void;
}
export interface RuntimeState {
  status: ManagedStatus; model?: string; permissionMode: PermissionMode;
  queuedCount: number; runtimeActive: boolean;
}
export interface RuntimeCallbacks {
  onState(state: RuntimeState): void;
  onUserMessage(item: UserItem): void;
  onAssistant(item: AssistantItem): void;
  onStreamDelta(delta: { messageId: string; blockIndex: number; blockType: 'text'|'thinking'; text: string }): void;
  onToolResult(item: ToolResultItem): void;
  onResult(item: TurnResultItem): void;
  onError(message: string, retryable: boolean): void;
}
export interface SessionRuntimeOptions {
  sessionId: string; cwd: string; resume?: string; model?: string;
  permissionMode: PermissionMode;
  sdk: Pick<SdkAdapter, 'startQuery'>;
  permissions: PermissionsPort;
  callbacks: RuntimeCallbacks;
  now?: () => number;
}
export class SessionRuntime {
  readonly sessionId: string;
  readonly cwd: string;
  get status(): ManagedStatus;
  get model(): string | undefined;
  get permissionMode(): PermissionMode;
  get queuedCount(): number;
  get runtimeActive(): boolean;
  get lastActivityAt(): number;
  sendPrompt(text: string, clientMessageId: string): Promise<{ queued: boolean }>;
  interrupt(): Promise<void>;
  release(): Promise<void>;
  setModel(model: string | null): Promise<void>;
  setPermissionMode(mode: PermissionMode): Promise<void>;
}
```
- Runtime semantics (all pinned by tests):
  - First prompt starts `query()` exactly once, with prompt iterable = `AsyncPromptQueue<SDKUserMessage>`, options include `cwd`, `resume` when set, `sessionId` only when no `resume`, `model`, `permissionMode`, an `AbortController`, and a `canUseTool` wrapper, plus the Global Constraints SDK options (`systemPrompt` preset, `includePartialMessages: true`, `allowDangerouslySkipPermissions: true`, `settingSources` omitted).
  - The prompt message is `{ type:'user', uuid: clientMessageId, message:{ role:'user', content:text }, parent_tool_use_id:null }`; the runtime emits `onUserMessage` immediately with id `clientMessageId`.
  - Prompt while `running` or `waiting_permission` queues (no input push), emits state with the new `queuedCount`, returns `{queued:true}`.
  - On `result`: emit `onResult`; then status becomes `idle` for success/interrupted or `error` for genuine failures; emit `onState`. If idle and the queue is non-empty, dequeue exactly one prompt, push it into the input stream, set `running`, emit `onState`. On error, clear the queue.
  - Interrupt: clear the outbound queue first, call `permissions.cancelForSession(sessionId)`, then `query.interrupt()`. Mark the next `error_during_execution` result as subtype `interrupted`, status `idle`, not error. If `interrupt()` rejects, set idle, emit one interrupted result immediately, and set a flag that suppresses the next SDK result so it cannot append a duplicate turn result.
  - `canUseTool`: increment pending count, set/emit `waiting_permission`, call `permissions.handleToolPermission` with `{ sessionId, toolName, input, requestId: ask.requestId, toolUseId: ask.toolUseID, signal: ask.signal, suggestions, blockedPath, decisionReason, title, displayName, description, defaultToNo }`, decrement count after resolution; remain `waiting_permission` while another request is pending; go back to `running` only when the turn is still running and no permission is pending.
  - `system/init` captures `model` and `permissionMode` and emits state. If the init session id differs from the preassigned id, mark an error and do not silently re-key.
  - `assistant` messages with `parent_tool_use_id !== null` are ignored for the main thread. `assistant.error` emits `onError(message, true)` but does not by itself set status error.
  - `user` messages are inspected only for tool_result blocks with `parent_tool_use_id === null`; echoed user text and subagent tool results are ignored. `stream_event` maps through `mapStreamEvent`; track `currentMessageId` from `message_start`.
  - Iterator ends without release: mark `error` (`SDK 会话进程意外结束`), call `permissions.cancelForSession(sessionId)`, and emit error. Iterator ends after `release()`: no error.
  - `release()` closes the input queue, waits up to 5s for the iterator to finish, then aborts the controller; idempotent.
  - Start failure: mark error, call `permissions.cancelForSession(sessionId)`, emit error with `无法启动 SDK 会话：${message}。请检查本地代理与 ~/.claude/settings.json，并运行 claude -p "hi" 自检。`, clear queue, never throw out of `sendPrompt` into the WS handler.

- [ ] **Step 1: Write the failing queue tests**

Assert: a pushed item resolves a waiting consumer; `size` reflects pending items; `for await` completes after `close()`; `push` after close throws `QueueClosedError`; `close()` twice is safe.

- [ ] **Step 2: Run the queue test and verify it fails**

Run: `npm test -- tests/server/prompt-queue.test.ts`
Expected: FAIL because the file does not exist.

- [ ] **Step 3: Implement `server/runtime/prompt-queue.ts`**

Single-consumer async queue with an internal waiter resolver. Do not buffer unboundedly in tests; behavior only.

- [ ] **Step 4: Run the queue test and verify it passes**

Run: `npm test -- tests/server/prompt-queue.test.ts`
Expected: PASS.

- [ ] **Step 5: Write the failing runtime tests**

Use `FakeSdkAdapter` + `FakeQueryHandle`, a fake `PermissionsPort` whose resolution is controlled by the test, and a callback collector. Required cases:
1. first prompt starts one query, leaves `resume`/`sessionId` correct, and emits an immediate user item;
2. second prompt while running returns `{queued:true}`, does not enter the SDK input stream, and `queuedCount` is 1;
3. success result after queued prompt delivers exactly the queued prompt and sets `running`; then a second result returns to idle;
4. genuine error result sets `error`, clears the queue, emits `onError`, and does not deliver queued prompts;
5. interrupt while two prompts are queued clears both, calls `cancelForSession` before `interrupt()`, and an `error_during_execution` result becomes `interrupted` + `idle`; no queued prompt is delivered;
6. `interrupt()` rejection produces exactly one interrupted result and idle state, and a later fake result does not append a second turn result;
7. one permission ask sets `waiting_permission`; with two concurrent asks resolving one keeps `waiting_permission`, resolving the second returns to `running`;
8. init captures model/permission; mismatched init session id sets error;
9. assistant, tool result, and stream delta callbacks receive normalized items;
10. `release()` closes input, ends the fake iterator, and a later `release()` is a no-op;
11. iterator ending unexpectedly without release sets error and cancels pending permissions; after release it does not;
12. `startQuery` throwing marks error, emits one error, clears the queue, and `sendPrompt` does not reject.

- [ ] **Step 6: Run the runtime tests and verify they fail**

Run: `npm test -- tests/server/runtime.test.ts`
Expected: FAIL because `server/runtime/runtime.ts` does not exist.

- [ ] **Step 7: Implement `server/runtime/runtime.ts`**

Follow the semantics list. Use a single `startPromise` so concurrent `sendPrompt` calls start only one query. Keep `interruptRequested` until the next result. All callbacks are synchronous and must never throw into the iterator loop; wrap callback invocation defensively only if needed by tests.

- [ ] **Step 8: Run both tests and verify they pass**

Run: `npm test -- tests/server/prompt-queue.test.ts tests/server/runtime.test.ts`
Expected: PASS.

- [ ] **Step 9: Lint, typecheck, commit**

Run: `npm run lint && npm run typecheck`
Expected: pass.
```bash
git add server/runtime/prompt-queue.ts server/runtime/runtime.ts tests/server/prompt-queue.test.ts tests/server/runtime.test.ts
git commit -m "feat: 会话运行时与输入队列" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 6: RuntimeManager — warm cap, idle sweep, preferences, handoff, no-client release

**Files:**
- Create: `server/runtime/manager.ts`
- Test: `tests/server/manager.test.ts`

**Interfaces:**
- Produces:
```ts
export interface RuntimeInfo extends RuntimeSessionLite {
  runtimeActive: boolean;
  model?: string;
  lastReleasedAt?: number;
}
export interface RuntimeManagerDeps {
  sdk: Pick<SdkAdapter, 'startQuery'>;
  state: Pick<StateStore, 'isWebSession' | 'getPreferences' | 'addWebSession' | 'setPreferences'>;
  permissions: PermissionsPort;
  emit: (event: ServerEvent) => void;
  now?: () => number;
}
export class RuntimeManager {
  constructor(deps: RuntimeManagerDeps, options?: {
    idleReleaseMs?: number; warmLimit?: number; noClientReleaseMs?: number; sweepIntervalMs?: number;
  });
  getInfo(sessionId: string): RuntimeInfo | null;
  listRuntimeSessions(): RuntimeSessionLite[];
  getActiveCwds(): string[];
  createSession(input: {
    sessionId: string; cwd: string; prompt: string; clientMessageId: string;
    model?: string; permissionMode?: PermissionMode;
  }): Promise<void>;
  sendPrompt(input: { sessionId: string; cwd: string; text: string; clientMessageId: string }): Promise<void>;
  interrupt(sessionId: string): Promise<void>;
  releaseForHandoff(sessionId: string): Promise<{ ok: boolean; reason?: 'busy' }>;
  setModel(sessionId: string, model: string | null): Promise<void>;
  setPermissionMode(sessionId: string, mode: PermissionMode): Promise<void>;
  setClientCount(count: number): void;
  releaseAllIdle(): Promise<void>;
  sweep(now: number): Promise<void>;
  shutdown(): Promise<void>;
}
```
- Manager rules:
  - `createSession` rejects an id already in runtimes; creates one `SessionRuntime` with no `resume`, registers the id via `state.addWebSession`, persists a provided non-bypass permissionMode and non-empty model preference, stores the first prompt line (max 80 chars) as `titleHint`, and sends the prompt.
  - `sendPrompt` reuses the runtime when present, unless it is in `error` or its iterator ended; then releases it and creates a new runtime with `resume: sessionId` using persisted model/permission (bypass never persisted, default `default`). If no runtime, creates with `resume` and persisted prefs. Before creating a runtime for a session not yet recorded as web, `await state.addWebSession(sessionId)` so an external session becomes web-managed after its first web prompt.
  - Runtime callbacks are wired once per runtime: map to `session_state`, `user_message`, `assistant_message`, `stream_delta`, `tool_result`, `result`, and `error` events with the session id. `lastActivityAt` updates on prompts, results, and state changes.
  - After creating any runtime, enforce `WARM_RUNTIME_LIMIT`: evict the least-recently-active `idle` runtimes until at or under the cap; if every runtime is busy, leave it over cap.
  - `sweep(now)`: release idle runtimes whose `now - lastActivityAt >= idleReleaseMs`. A 60s interval (unref’d) runs it; `shutdown` clears it.
  - `setClientCount(0)` schedules an unref’d 30s timer; if still 0 when it fires, release all idle runtimes. Any count >0 cancels the timer.
  - `releaseForHandoff`: running/waiting → `{ok:false, reason:'busy'}`; idle/error → release and return `{ok:true}`; no runtime → `{ok:true}`. Release emits `session_state` with `runtimeActive:false` and status `idle` for web sessions or `external` for any non-web runtime (defensive; public flows record web ids before creating runtimes).
  - `setModel`/`setPermissionMode`: apply to runtime if present; persist model (null deletes) and permission mode. Selecting `bypassPermissions` deletes the persisted permissionMode instead of storing it, so a recreated runtime uses `default`; emit an updated state. Without an active runtime, `bypassPermissions` is refused with `error` code `runtime_error` and message `请先发送一条消息建立运行时，再选择 bypassPermissions。` because it must never survive as persisted state; the UI disables that option while inactive. Errors from the SDK are emitted as `error` with `code:'runtime_error'` and do not crash.
  - `shutdown` releases every runtime including busy ones and clears timers.

- [ ] **Step 1: Write the failing manager tests**

Required cases:
1. create session: runtime created, web id recorded, first prompt reaches the fake query, `session_state` broadcast, title hint exposed via `listRuntimeSessions`.
2. reuse: two `sendPrompt` calls use one runtime; after releasing for handoff, the next prompt creates a new runtime with `resume` set and persisted model/permission.
3. warm cap: six idle runtimes; creating the seventh releases the least recently active idle one; six busy runtimes are not evicted when a seventh is added.
4. idle sweep: at 15 minutes releases, at 14 minutes does not.
5. no-client release: `setClientCount(0)` + 30s releases idle only; a reconnect before 30s cancels the timer; running sessions survive.
6. preferences: `setModel('opus')` and `setPermissionMode('plan')` persist; `setPermissionMode('bypassPermissions')` does not persist and clears the saved permission mode; recreating uses model `opus` and permission `default`; with no runtime, `bypassPermissions` emits `runtime_error` and changes neither the runtime nor the stored preference.
7. handoff: running/waiting refused; idle released with `runtimeActive:false`; prompting a previously external session records it as web, so its later release reports `idle`, not `external`.
8. error runtime: next prompt recreates with `resume`; no duplicate runtime for the same session.
9. shutdown releases all and clears timers.

Use `vi.useFakeTimers()` for 4/5 and avoid real timers. Assert emitted event types/payloads via a collector.

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm test -- tests/server/manager.test.ts`
Expected: FAIL because the manager does not exist.

- [ ] **Step 3: Implement `server/runtime/manager.ts`**

Follow the rules list. Keep runtime construction in one private method that builds the `RuntimeCallbacks` mapping and registers `RuntimeSessionLite` data (`titleHint`, `lastActivityAt`). On `release`, delete the runtime map entry after emitting the final state; retain `titleHint` only while the runtime exists. When the manager emits a released state for a non-web session, use status `external`.

- [ ] **Step 4: Run the test and verify it passes**

Run: `npm test -- tests/server/manager.test.ts`
Expected: PASS.

- [ ] **Step 5: Lint, typecheck, commit**

Run: `npm run lint && npm run typecheck`
Expected: pass.
```bash
git add server/runtime/manager.ts tests/server/manager.test.ts
git commit -m "feat: 运行时管理与温热回收" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 7: PermissionBroker — permission cards, questions, no-client persistence

**Files:**
- Create: `server/permissions.ts`
- Test: `tests/server/permissions.test.ts`

**Interfaces:**
- Produces:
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
- Behavior:
  - Non-question tool: derive detail, create `PermissionRequest` with `canAllowForSession = (suggestions?.length ?? 0) > 0`, emit `permission_request`, and return a promise resolved by the first matching response.
  - `AskUserQuestion`: parse questions; on invalid input return `{ behavior:'deny', message:'无法解析问题请求。' }` and emit no card. Valid input emits `question_request` and resolves with `{ behavior:'allow', updatedInput: { questions: originalQuestions, answers } }`; the resolution broadcasts `permission_resolved` outcome `allow` so other clients close the card.
  - Answers: `allow` → `{behavior:'allow'}`; `allow_session` → `{behavior:'allow', updatedPermissions:suggestions}` (falls back to allow if no suggestions); `deny` → `{behavior:'deny', message: decision.message?.trim() || '用户拒绝了此操作。'}`.
  - First resolution wins; a second `resolvePermission` returns `false` and emits nothing. Duplicate `requestId` handling is idempotent (return the existing promise instead of creating a second card).
  - `signal.aborted` while pending: remove the entry, emit `permission_resolved` outcome `cancelled`, resolve the promise with `null`.
  - `cancelForSession`: cancel every pending permission/question of that session, broadcast `permission_resolved` for each, resolve questions with `null` (runtime treats turn as interrupted).
  - `permission_resolved` carries `outcome` from `PermissionOutcome`.

- [ ] **Step 1: Write the failing broker tests**

Required cases:
1. Bash request emits `permission_request` with `detail.kind='bash'`, `command`, `canAllowForSession:false`; `resolvePermission allow` resolves `{behavior:'allow'}` and broadcasts `permission_resolved` outcome `allow`.
2. Deny with reason and blank reason (`用户拒绝了此操作。`).
3. `allow_session` with suggestions returns `updatedPermissions`; without suggestions returns plain allow.
4. Two calls to resolve the same request: second returns false, only one resolved event.
5. AskUserQuestion: valid 2-question input emits `question_request` with normalized options; answering resolves `updatedInput.questions` + `answers` and broadcasts `permission_resolved` outcome `allow`; multi-select answer string comma-separated passes through unchanged.
6. Invalid question input denies with the message and emits no card.
7. No client involvement: call has no client parameter at all; pending remains in `getPendingPermissions()` and the promise is unsettled until resolve (use a `Promise.race` tick check).
8. AbortSignal cancels a pending permission: resolved null, removed from pending, `cancelled` broadcast.
9. `cancelForSession` cancels multiple permissions and questions for one session only.
10. Duplicate `requestId`: two simultaneous `handleToolPermission` calls create one pending entry and one card; one resolve settles both promises.

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm test -- tests/server/permissions.test.ts`
Expected: FAIL because `server/permissions.ts` does not exist.

- [ ] **Step 3: Implement `server/permissions.ts`**

Store pending entries in a map keyed `${sessionId}:${requestId}` with `{kind:'permission'|'question', dto, resolve, suggestions, signalCleanup}`. Callback listeners must be removed on resolution/cancel to avoid leaks. Never auto-resolve when no client is connected.

- [ ] **Step 4: Run the test and verify it passes**

Run: `npm test -- tests/server/permissions.test.ts`
Expected: PASS.

- [ ] **Step 5: Lint, typecheck, commit**

Run: `npm run lint && npm run typecheck`
Expected: pass.
```bash
git add server/permissions.ts tests/server/permissions.test.ts
git commit -m "feat: 权限与提问代理" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 8: WebSocket hub, per-client session scope, and bootstrap snapshots

**Files:**
- Create: `server/bootstrap.ts`, `server/ws-hub.ts`
- Test: `tests/server/bootstrap.test.ts`, `tests/server/ws-hub.test.ts`

**Interfaces:**
- Produces:
```ts
// bootstrap.ts
export interface BootstrapDeps {
  catalog: SessionCatalog; manager: RuntimeManager; permissions: PermissionBroker;
}
export function buildBootstrap(deps: BootstrapDeps, params: { scope: 'default'|'all'; includeArchived: boolean }): Promise<BootstrapPayload>;

// ws-hub.ts
export interface WsHubDeps {
  catalog: SessionCatalog; manager: RuntimeManager; permissions: PermissionBroker;
  buildBootstrap: (params: { scope: 'default'|'all'; includeArchived: boolean }) => Promise<BootstrapPayload>;
}
export class WsHub {
  constructor(deps: WsHubDeps);
  addClient(send: (event: ServerEvent) => void): Promise<string>; // registers immediately, sends bootstrap, returns id
  removeClient(clientId: string): void;
  sendTo(clientId: string, event: ServerEvent): void;
  handleMessage(clientId: string, message: ClientMessage): Promise<void>;
  broadcast(event: ServerEvent): void;
  broadcastSessions(): void; // personalized sessions_updated per client scope
  getClientCount(): number;
}
```
- Behavior:
  - Client record: `{ id, send, scope:'default'|'all' (default 'default'), includeArchived:false, subscribedSessionId:null }`. `addClient` calls `manager.setClientCount(n)` and sends a bootstrap built with default scope.
  - `refresh_sessions`: update the requesting client's `scope`/`includeArchived`, `await catalog.refresh()`, then send only that client a personalized `sessions_updated`.
  - `broadcastSessions`: for every client, build `catalog.getSessions/getProjects` with that client's scope/archive and send `sessions_updated`.
  - `subscribe`: store the session id; send that client a targeted current `session_state` (if runtime info exists) and its pending `permission_request`/`question_request` entries. No history is sent over WS.
  - `create_session`: validate UUID string, non-empty prompt, and a cwd that is absolute and an existing directory (`fs.stat`); reject active/known ids; call `manager.createSession`; then `await catalog.refresh()` + `broadcastSessions()`. On validation failure send targeted `error` code `bad_request`.
  - `prompt`: look up `catalog.findSession(sessionId) ?? manager.getInfo`; require a cwd; unknown → `error` code `unknown_session`; call `manager.sendPrompt`; then refresh catalog + `broadcastSessions`.
  - `interrupt` / `release_session`: no runtime → no-op. Release busy → targeted `error` code `handoff_blocked` with message `会话正在运行或等待审批，先在网页处理后再交接。`; successful release handled by manager’s state event.
  - `permission_response` / `question_answer`: call the broker; unknown/late responses are ignored silently (another client may have won).
  - `set_model`: `model` must be string or null; `set_permission_mode`: mode must be in `PERMISSION_MODES`; otherwise `bad_request`.
  - `removeClient`: delete, update manager client count, no broadcast.
  - `broadcast` catches a throw or missing client send and continues.

- [ ] **Step 1: Write the failing bootstrap test**

Assert `buildBootstrap` returns: sessions/projects from the catalog scope, `allowedRoots` = catalog roots + active runtime cwds deduped case-insensitively, `defaultModel:null`, `defaultPermissionMode:'default'`, pending permissions/questions from the broker, and the same data used by REST later.

- [ ] **Step 2: Run the bootstrap test and verify it fails**

Run: `npm test -- tests/server/bootstrap.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `server/bootstrap.ts`**

- [ ] **Step 4: Run the bootstrap test and verify it passes**

Run: `npm test -- tests/server/bootstrap.test.ts`
Expected: PASS.

- [ ] **Step 5: Write the failing hub tests**

Use a real `SessionCatalog`, `RuntimeManager`, and `PermissionBroker` over `FakeSdkAdapter` (or minimal fakes satisfying the deps) and a helper `client()` that records events. Required cases:
1. `addClient` sends one `bootstrap`, manager client count increments; removing decrements.
2. Two clients with different scopes receive personalized `sessions_updated`: one default hides internal, one `all` sees internal; `includeArchived` filters per client.
3. `create_session` with a generated UUID starts a runtime, broadcasts a `session_state`, and sends `sessions_updated` containing the synthesized session (title hint).
4. Duplicate/occupied session id → targeted `error` `bad_request`; invalid mode/scope/UUID likewise.
5. `prompt` for a known session calls the fake runtime input with its cwd; unknown id → `error unknown_session`.
6. `subscribe` while a permission is pending sends the `permission_request` again to that client only.
7. `permission_response` resolves the broker and broadcasts `permission_resolved` to both clients; second client’s response is ignored.
8. `release_session` on running runtime → targeted `error handoff_blocked`; on idle runtime → `session_state` with `runtimeActive:false`.
9. `refresh_sessions` updates only the requester’s personalized list.
10. Throwing client send does not break broadcasts to others.

- [ ] **Step 6: Run the hub test and verify it fails**

Run: `npm test -- tests/server/ws-hub.test.ts`
Expected: FAIL because the hub does not exist.

- [ ] **Step 7: Implement `server/ws-hub.ts`**

Follow the behavior list. Parse/validate messages structurally; unknown `type` → targeted `error bad_request`. Do not close sockets on app-level errors. Scope/archived preferences live per client and survive `sessions_updated`.

- [ ] **Step 8: Run both tests and verify they pass**

Run: `npm test -- tests/server/bootstrap.test.ts tests/server/ws-hub.test.ts`
Expected: PASS.

- [ ] **Step 9: Lint, typecheck, commit**

Run: `npm run lint && npm run typecheck`
Expected: pass.
```bash
git add server/bootstrap.ts server/ws-hub.ts tests/server/bootstrap.test.ts tests/server/ws-hub.test.ts
git commit -m "feat: WebSocket 中枢与会话快照" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 9: Fastify assembly, session REST routes, WS upgrade, startup/shutdown

**Files:**
- Create: `server/context.ts`, `server/routes/session-routes.ts`
- Modify: `server/app.ts`, `server/index.ts`
- Modify: `tests/server/app.test.ts`
- Test: `tests/server/app.test.ts` (extended)

**Interfaces:**
- Produces:
```ts
export interface AppContext {
  config: Config; state: StateStore; sdk: SdkAdapter;
  permissions: PermissionBroker; manager: RuntimeManager; catalog: SessionCatalog;
  history: HistoryService; hub: WsHub;
  buildBootstrap: (params: { scope: 'default'|'all'; includeArchived: boolean }) => Promise<BootstrapPayload>;
}
export async function createContext(opts: { config: Config; sdk?: SdkAdapter; now?: () => number }): Promise<AppContext>;
export function buildApp(context: AppContext): FastifyInstance;
```
- REST routes:
  - `GET /api/health` → `{ ok: true }`.
  - `GET /api/bootstrap?scope=default|all&includeArchived=0|1` → `BootstrapPayload`; invalid → 400 `{ error: 'bad_request' }`.
  - `GET /api/sessions/:id/messages?limit=&offset=` → `HistoryPage`; missing/unknown catalog session → 404 `{ error: 'unknown_session' }`; invalid numeric params → 400.
- `buildApp` registers the three routes, static `web/dist` when `!config.dev`, and the `/ws` upgrade.
- WS upgrade: path must be `/ws`; use `ws.WebSocketServer({ noServer:true })`. On connection create the client through `hub.addClient(event => ws.send(JSON.stringify(event)))`, parse message strings to `ClientMessage`, call `hub.handleMessage`, send a `bad_request` event on JSON/parse failure, and `hub.removeClient` on close.
- `createContext`: `await state.load()`, construct the SDK adapter, broker, manager, catalog (with `runtimeSessions: () => manager.listRuntimeSessions()`), history, and hub. Manager/broker emit into a late-bound closure that forwards to the hub. `buildBootstrap` closes over catalog/manager/permissions.
- `index.ts`: load config, check proxy settings, `createContext`, `await catalog.refresh()`, `buildApp`, listen on 127.0.0.1, start an unref’d `setInterval(LIST_REFRESH_MS)` that refreshes the catalog and calls `hub.broadcastSessions()` (guard overlapping refreshes with a boolean). If `!dev` and `web/dist` is missing, print `未找到 web/dist，请先运行 npm run build。` and exit 1. On SIGINT/SIGTERM clear the interval, `await manager.shutdown()`, `await app.close()`, exit 0.
- Static fallback: non-`/api` GET requests accepting HTML receive `index.html`; `/api/*` stays 404 JSON.

- [ ] **Step 1: Update the failing app route tests**

Extend `tests/server/app.test.ts` to build a context with `FakeSdkAdapter` (seeded session + web id), refresh the catalog, and:
1. `GET /api/bootstrap?scope=default&includeArchived=0` returns the boot payload; invalid scope → 400.
2. `GET /api/sessions/<known>/messages` returns 200 `HistoryPage`; unknown → 404; invalid limit → 400.
3. health still 200.
4. WS upgrade is not unit-tested here; the hub is covered in Task 8 and the integration test in Task 16.

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm test -- tests/server/app.test.ts`
Expected: FAIL because routes/context are not wired.

- [ ] **Step 3: Implement `server/context.ts`, `server/routes/session-routes.ts`, and rewrite `server/app.ts`**

Keep route handlers thin: validate query params, call services, map errors to JSON. `buildApp` should accept an optional `{ logger?: boolean }`? Use `config.dev` for logger. In tests, `buildApp(context)` must not bind a port.

- [ ] **Step 4: Implement startup/shutdown wiring in `server/index.ts`**

Use the exact startup checks and log messages above. Keep the interval unref’d so the process exits cleanly.

- [ ] **Step 5: Run the app test and verify it passes**

Run: `npm test -- tests/server/app.test.ts`
Expected: PASS.

- [ ] **Step 6: Manually verify the real server boot**

Run: `npm run dev:server`
Expected: logs the settings warning only if the proxy config is absent; prints `http://127.0.0.1:3000`; `curl http://127.0.0.1:3000/api/health` returns `{"ok":true}`; stop with Ctrl+C and no error. (Use a separate terminal; do not leave it running.)

- [ ] **Step 7: Lint, typecheck, commit**

Run: `npm run lint && npm run typecheck && npm test`
Expected: pass.
```bash
git add server/context.ts server/app.ts server/index.ts server/routes/session-routes.ts tests/server/app.test.ts
git commit -m "feat: 装配 Fastify 应用与会话 REST 接口" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 10: Read-only filesystem service and routes (path safety first)

**Files:**
- Create: `server/fs-service.ts`, `server/routes/fs-routes.ts`
- Modify: `server/context.ts`, `server/app.ts`
- Test: `tests/server/fs-service.test.ts`, `tests/server/fs-routes.test.ts`

**Interfaces:**
- Produces:
```ts
export class FsError extends Error { constructor(statusCode: number, message: string); statusCode: number }
export interface FsServiceDeps {
  allowedRoots: () => string[];   // recomputed per request
  homeDir: string;
}
export class FsService {
  constructor(deps: FsServiceDeps);
  listDirs(input?: { path?: string }): Promise<DirsResponse>; // arbitrary existing directory, dirs only
  listTree(input: { root: string; path?: string; showHidden?: boolean }): Promise<TreeResponse>;
  readFile(input: { root: string; path: string }): Promise<FilePreviewResponse>;
  getRawFile(input: { root: string; path: string }): Promise<{ absolutePath: string; mime: string; size: number }>;
}
```
- Safety algorithm (must be tested):
  1. Reject a `root` not in the allowed set after resolving and comparing case-insensitively on Windows; compare realpaths too.
  2. Resolve the requested path (absolute or relative to root) with `path.resolve`; reject anything whose normalized path is outside the root.
  3. `realpath` the root and target; reject targets whose real path is outside the real root (this blocks junctions/symlinks).
  4. Missing targets → 404; non-directory tree target → 400; invalid input → 400; outside root → 403.
- `listTree`: immediate children only, sorted directories first then names; `kind` from `Dirent` (`dir`/`file`/`symlink`); hide entries starting with `.` and heavy dirs `node_modules`, `dist`, `build`, `coverage` unless `showHidden`.
- `readFile`: cap text at `TEXT_PREVIEW_LIMIT_BYTES` (read up to limit+1; `truncated = stat.size > limit`); detect binary by NUL byte in the first 8192 bytes; images by extension (png/jpg/jpeg/gif/webp/svg) return `{kind:'image'}`; other binaries return `{kind:'binary', message:'无法预览二进制文件'}`; text returns `language` from an extension map (`ts/tsx/js/jsx/json/md/css/html/py/go/rs/java/sh` etc.).
- Routes:
  - `GET /api/fs/tree?root=<absolute>&path=<rel-or-abs>&showHidden=0|1` → `TreeResponse`.
  - `GET /api/fs/file?root=&path=` → `FilePreviewResponse`; `raw=1` streams the file with `Content-Type` from extension, `Content-Length`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`.
  - `GET /api/fs/dirs?path=` → `DirsResponse`; no path uses `homeDir`; parent is `null` at a filesystem root.
  - `FsError` maps to its status code with `{error: message}`; unknown errors → 500 `{error:'fs_error'}`.

- [ ] **Step 1: Write the failing filesystem safety tests**

Create temp roots with `vitest` lifecycle cleanup. Required cases:
1. `listTree` hides dotfiles and `node_modules` by default; `showHidden:true` reveals them; directories sort first.
2. `../outside`, an absolute outside path, and a sibling prefix (`root2` sharing `root` as a string prefix) are rejected 403.
3. A Windows directory junction inside the root pointing outside is rejected 403 (create with `fs.symlink(outside, path.join(root,'escape'), 'junction')`; `it.skip` only if the OS returns `EPERM`).
4. A root supplied with different Windows casing is accepted (skip the casing assertion on non-win32).
5. Text read returns content/language; a file just over 1 MB returns `truncated:true` with content length at most the limit; NUL bytes return `binary`; a `.png` returns `image`; `getRawFile` returns the right mime/size.
6. `listDirs` returns parent and child dirs only, with `parent:null` at a drive root.
7. `raw` route streams bytes and sets `Content-Type`; `tree`/`file` reject unapproved roots and traversal; invalid query → 400; unknown root → 403.

- [ ] **Step 2: Run the tests and verify they fail**

Run: `npm test -- tests/server/fs-service.test.ts tests/server/fs-routes.test.ts`
Expected: FAIL because the service/routes do not exist.

- [ ] **Step 3: Implement `server/fs-service.ts`**

Implement the safety algorithm in one exported helper `resolveWithinRoot(root, requested)` so tests can pin it directly. Use `fs/promises` (`realpath`, `stat`, `readdir`, `open/read`). On Windows, compare with `.toLowerCase()`. Never trust `path.relative` alone; combine lexical containment, realpath containment, and the root allowlist.

- [ ] **Step 4: Run the service tests and verify they pass**

Run: `npm test -- tests/server/fs-service.test.ts`
Expected: PASS.

- [ ] **Step 5: Implement `server/routes/fs-routes.ts` and wire it into context/app**

Add `fs: FsService` to `AppContext`; `FsServiceDeps.allowedRoots` returns `catalog.allowedRoots()` + `manager.getActiveCwds()` deduped. Register the routes in `buildApp`.

- [ ] **Step 6: Run both tests and verify they pass**

Run: `npm test -- tests/server/fs-service.test.ts tests/server/fs-routes.test.ts`
Expected: PASS.

- [ ] **Step 7: Lint, typecheck, commit**

Run: `npm run lint && npm run typecheck && npm test`
Expected: pass.
```bash
git add server/fs-service.ts server/routes/fs-routes.ts server/context.ts server/app.ts tests/server/fs-service.test.ts tests/server/fs-routes.test.ts
git commit -m "feat: 只读文件浏览服务与接口" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 11: Web scaffold, API/WS clients, store, and formatting utilities

**Files:**
- Create: `web/index.html`, `web/vite.config.ts`, `web/tsconfig.json`, `web/vitest.config.ts`, `web/src/test-setup.ts`
- Create: `web/src/main.tsx`, `web/src/App.tsx` (layout placeholder), `web/src/styles.css`
- Create: `web/src/api.ts`, `web/src/ws.ts`, `web/src/store.ts`, `web/src/format.ts`
- Modify: `package.json` (dev/build/typecheck/test scripts)
- Test: `web/src/store.test.ts`, `web/src/format.test.ts`, `web/src/ws.test.ts`

**Interfaces:**
- `vite.config.ts`: `root` = directory of this config (use `fileURLToPath(new URL('.', import.meta.url))`), plugins `react()` and `tailwindcss()`, dev server port 5173, proxy `/api` → `http://127.0.0.1:3000` and `/ws` → `ws://127.0.0.1:3000` with `ws:true`, `build.outDir:'dist'`.
- `web/tsconfig.json`: extends `../tsconfig.json`, overrides `lib:['ES2022','DOM','DOM.Iterable']`, `jsx:'react-jsx'`, `types:['vite/client','node']`; includes `src`, `vite.config.ts`, and `../shared` so shared DTOs typecheck from the web side.
- `web/vitest.config.ts`: `react()` plugin; jsdom environment; set `root` to the repo root (`fileURLToPath(new URL('..', import.meta.url))`), `include: ['web/src/**/*.test.ts(x)']`, `setupFiles: ['web/src/test-setup.ts']` (RTL `cleanup` after each test), so the `web/src/...` filter arguments used throughout this plan resolve correctly when run from the repo root.
- `api.ts`:
```ts
export async function fetchBootstrap(scope: 'default'|'all', includeArchived: boolean): Promise<BootstrapPayload>;
export async function fetchMessages(sessionId: string, opts?: { limit?: number; offset?: number }): Promise<HistoryPage>;
export async function fetchTree(root: string, path: string, showHidden: boolean): Promise<TreeResponse>;
export async function fetchFile(root: string, path: string): Promise<FilePreviewResponse>;
export async function fetchDirs(path?: string): Promise<DirsResponse>;
export function rawFileUrl(root: string, path: string): string;
```
  All REST helpers throw `ApiError` with `status` and a readable Chinese message on non-2xx.
- `ws.ts`:
```ts
export type WsStatus = 'connecting' | 'open' | 'closed';
export interface WsClientOptions {
  url?: string; // default ws(s)://location.host/ws
  onEvent(event: ServerEvent): void;
  onStatus(status: WsStatus): void;
  createSocket?: (url: string) => WebSocket; // test injection
}
export class WsClient {
  constructor(opts: WsClientOptions);
  connect(): void;
  send(message: ClientMessage): void;   // drop when not open
  close(): void;
  get status(): WsStatus;
}
```
  Reconnect delays `[1000,2000,4000,8000,10000]`, reset after a successful open; on every reopen call `onStatus('open')` so the app can refetch.
- Store (`zustand`):
```ts
export interface AppStoreState {
  connection: WsStatus;
  sessions: SessionSummary[]; projects: ProjectGroup[];
  selectedSessionId: string | null;
  filter: { query: string; kind: 'all'|'running'|'waiting' };
  showInternal: boolean; showArchived: boolean;
  messages: Record<string, ChatItem[]>;
  history: Record<string, { offset: number; total: number; hasMore: boolean; loading: boolean }>;
  streaming: Record<string, { messageId: string; blocks: AssistantBlock[] } | null>;
  pendingPermissions: Record<string, PermissionRequest>;
  pendingQuestions: Record<string, QuestionRequest>;
  externalConfirmed: Record<string, boolean>;
  setConnection(status: WsStatus): void;
  applyBootstrap(payload: BootstrapPayload): void;
  applySessions(sessions: SessionSummary[], projects: ProjectGroup[]): void;
  applyEvent(event: ServerEvent): void;
  selectSession(id: string | null): void;
  setFilter(patch: Partial<AppStoreState['filter']>): void;
  setScope(showInternal: boolean, showArchived: boolean): void;
  setHistory(sessionId: string, page: HistoryPage): void;
  prependHistory(sessionId: string, page: HistoryPage): void;
  mergeHistory(sessionId: string, page: HistoryPage): void; // history + live items not present by id
  confirmExternal(sessionId: string): void;
}
export const useAppStore: ...; // zustand hook
```
  `applyEvent` rules:
  - `bootstrap`: replace lists + pending maps, `defaultModel/defaultPermissionMode` are informational.
  - `session_state`: upsert only known sessions (or merge when present); update status/model/permission/runtimeActive/queuedCount.
  - `user_message`/`assistant_message`/`tool_result`: append item if its `id` is not present; assistant item clears the streaming buffer for that session.
  - `stream_delta`: if buffer messageId differs, reset; append text to blockIndex/kind (blockType text/thinking).
  - `permission_request`/`question_request`: add by requestId; `permission_resolved`: delete.
  - `result`: append `TurnResultItem`, clear streaming, set the session status idle (success/interrupted) or error (others).
  - `error`: append a system note (`level:'error'`) when a sessionId exists; if code `runtime_error`, set status error.
  - `sessions_updated`: replace lists, preserve selected id.
  - `setHistory`: replace items; `prependHistory`: prepend page items and update offset/total/hasMore; `mergeHistory`: append history items, then any existing live items whose `id` is absent from both history and the existing list exactly once (used on reconnect/history refresh).
- `format.ts`: `relativeTime(timestampMs, now = Date.now())` (compares `now - timestampMs`), `formatBytes(bytes)`, `formatCost(usd)`, `formatDuration(ms)` with Chinese output (`刚刚`, `X 分钟前`, `X 小时前`, `X 天前`; `$0.0123`; `12.3s`).
- Scripts added: `"dev":"concurrently -k -n server,web -c blue,green \"npm:dev:server\" \"npm:dev:web\""`, `"dev:web":"vite --config web/vite.config.ts"`, `"build":"npm run typecheck && vite build --config web/vite.config.ts"`, `"typecheck":"tsc --noEmit -p tsconfig.json && tsc --noEmit -p web/tsconfig.json"`, `"test":"vitest run --config vitest.config.ts && vitest run --config web/vitest.config.ts"`, `"test:web":"vitest run --config web/vitest.config.ts"`.
- `web/tsconfig.json` `types` must include both `"vite/client"` and `"node"`, because `vite.config.ts` imports `node:url`.

- [ ] **Step 1: Create the web scaffold and scripts**

Add `web/index.html` (title `Claude Code 驾驶舱`), `vite.config.ts`, `web/tsconfig.json`, `web/vitest.config.ts`, `web/src/test-setup.ts`, `styles.css` with `@import "tailwindcss";` and dark tokens on `:root`, a placeholder `main.tsx`/`App.tsx` showing the three-pane skeleton, and the package scripts listed in Interfaces. Do not implement `format.ts`, `store.ts`, or `ws.ts` yet.

- [ ] **Step 2: Write the failing format tests**

With `const now = 1_000_000`, assert `relativeTime(now - 59_000, now)='刚刚'`, `relativeTime(now - 5*60_000, now)='5 分钟前'`, `relativeTime(now - 3*3600_000, now)='3 小时前'`, `formatBytes(1_048_576)='1.0 MB'`, `formatCost(0.01234)='$0.0123'`, `formatDuration(12_345)='12.3s'`.

- [ ] **Step 3: Run the test and verify it fails**

Run: `npm run test:web -- web/src/format.test.ts`
Expected: FAIL because `web/src/format.ts` does not exist.

- [ ] **Step 4: Implement `format.ts` and run the test to green**

Run: `npm run test:web -- web/src/format.test.ts`
Expected: PASS.

- [ ] **Step 5: Write the failing store and WS tests**

Store tests:
1. bootstrap fills sessions/projects/pending and connection unchanged.
2. `user_message` twice with the same id appends once.
3. `stream_delta` builds a buffer; two deltas for the same message/kind append; a different messageId resets.
4. `assistant_message` clears streaming and appends one assistant item.
5. `permission_request` then `permission_resolved` adds/removes.
6. `result` success→idle, error→error, both append `turn_result`.
7. `sessions_updated` replaces lists while preserving selected id; unknown `session_state` is ignored.
8. `prependHistory` prepends and updates hasMore/offset.
9. `mergeHistory` keeps a live-only item and does not duplicate ids present in both history and live items.

WS tests with `vi.useFakeTimers()` and an injected fake socket: connect raises `open`; close schedules a reconnect after 1s; a second close waits 2s; open resets delay; `send` before open is dropped; reopen triggers `onStatus('open')`.

- [ ] **Step 6: Run the web tests and verify they fail**

Run: `npm run test:web -- web/src/store.test.ts web/src/ws.test.ts`
Expected: FAIL because store/ws do not exist.

- [ ] **Step 7: Implement `api.ts`, `ws.ts`, and `store.ts`**

Implement per Interfaces. Keep the store free of side effects (no network/socket creation at import). `applyEvent` must be a pure switch over event type with no throws on unknown payloads. Use immutable updates and stable ids for dedupe.

- [ ] **Step 8: Run all web tests and verify they pass**

Run: `npm run test:web`
Expected: PASS.

- [ ] **Step 9: Build, lint, typecheck, commit**

Run: `npm run build && npm run lint && npm run typecheck`
Expected: pass; `web/dist/index.html` exists.
```bash
git add package.json web
git commit -m "feat: Web 前端脚手架与全局状态" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 12: Sidebar, new-session dialog, empty state

**Files:**
- Create: `web/src/components/Sidebar.tsx`, `web/src/components/NewSessionDialog.tsx`, `web/src/components/EmptyState.tsx`
- Modify: `web/src/App.tsx`
- Test: `web/src/components/Sidebar.test.tsx`, `web/src/components/NewSessionDialog.test.tsx`, `web/src/components/EmptyState.test.tsx`

**Interfaces:**
- `Sidebar` props:
```ts
export interface SidebarProps {
  sessions: SessionSummary[]; projects: ProjectGroup[];
  selectedSessionId: string | null;
  filter: AppStoreState['filter'];
  showInternal: boolean; showArchived: boolean;
  waitingCount: number;
  notificationsEnabled: boolean;
  onSelect(sessionId: string): void;
  onNewSession(): void;
  onRefreshSessions(): void; // sends refresh_sessions with the current scope
  onFilterChange(patch: Partial<AppStoreState['filter']>): void;
  onScopeChange(showInternal: boolean, showArchived: boolean): void;
  onEnableNotifications(): void;
}
```
  Layout: search field, “新建会话” button, a 刷新 button, filter chips `全部 / 运行中 / 等待审批`, scope toggles `显示内部会话` and `显示已归档`, project groups with a chevron (collapse) and count; clicking a project name selects its most recent session. Rows show status dot (绿=running, 琥珀=waiting_permission, 灰=idle, 红=error, 空心=external), source chip (`网页`/`外部`/`内部`), title, branch, relative time, queued badge. Empty list message `没有匹配的会话`.
- `NewSessionDialog` props:
```ts
export interface CreateSessionInput {
  sessionId: string; clientMessageId: string; cwd: string; prompt: string;
  model?: string; permissionMode?: PermissionMode;
}
export interface NewSessionDialogProps {
  open: boolean;
  browseDirs: (path?: string) => Promise<DirsResponse>; // injected for tests
  generateId?: () => string;                            // defaults crypto.randomUUID
  onCreate(input: CreateSessionInput): void;
  onClose(): void;
}
```
  Contains: path text field + 前往 button, parent (`..`) button, directory list, current path display; prompt textarea; model select with `CLI 默认 / fable / opus / sonnet / haiku` and a free-text “其他模型” input; permission mode select with the six Chinese descriptions; selecting `bypassPermissions` reveals a red warning and a required checkbox `我明白风险，仅本会话生效` before creation. Disable create until cwd + prompt + bypass confirmation are satisfied. Generate a UUID session id and a separate UUID clientMessageId.
- `EmptyState` props: `sessions`, `onSelect`, `onNewSession`; shows running/waiting counts, up to 5 recent sessions, and a quick new button.

- [ ] **Step 1: Write the failing Sidebar and EmptyState tests**

Seed sessions in two projects with different statuses/sources. Assert: search filters by title/cwd/branch; `运行中` shows only running; `等待审批` shows only waiting; clicking a row calls `onSelect`; source chips render; scope toggles call `onScopeChange`; the 刷新 button calls `onRefreshSessions`; waiting count visible. EmptyState: running/waiting counts, up to five recent rows, row click calls `onSelect`, quick new calls `onNewSession`. Use RTL `render`, `screen`, `userEvent`.

- [ ] **Step 2: Run the tests and verify they fail**

Run: `npm run test:web -- web/src/components/Sidebar.test.tsx web/src/components/EmptyState.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement `Sidebar.tsx` and `EmptyState.tsx`**

Invoke the `frontend-design` skill before styling. Keep filtering and grouping pure and exported (`filterSessions`, `groupProjects`) so the tests pin them without brittle DOM details where possible.

- [ ] **Step 4: Run the Sidebar and EmptyState tests and verify they pass**

Run: `npm run test:web -- web/src/components/Sidebar.test.tsx web/src/components/EmptyState.test.tsx`
Expected: PASS.

- [ ] **Step 5: Write the failing NewSessionDialog tests**

With a fake `browseDirs` returning two dirs, assert: clicking a directory then typing a prompt produces `onCreate` with that cwd, trimmed prompt, a UUID sessionId, a distinct clientMessageId, and no model by default; selecting a model includes it; selecting `bypassPermissions` keeps Create disabled until the checkbox is checked; `onClose` fires on cancel. Use an injected deterministic `generateId` sequence.

- [ ] **Step 6: Run the test and verify it fails**

Run: `npm run test:web -- web/src/components/NewSessionDialog.test.tsx`
Expected: FAIL.

- [ ] **Step 7: Implement `NewSessionDialog.tsx`**

Do not call network directly; use the injected `browseDirs`. Handle directory load errors with inline Chinese text, not a throw. `crypto.randomUUID()` default may be unavailable in tests without a secure context, which is why the prop exists.

- [ ] **Step 8: Run the NewSessionDialog and EmptyState tests and verify they pass**

Run: `npm run test:web -- web/src/components/NewSessionDialog.test.tsx web/src/components/EmptyState.test.tsx`
Expected: PASS.

- [ ] **Step 9: Wire `App.tsx` to the sidebar/dialog/empty state and build**

`App.tsx` wires the store, WS client, API, sidebar, dialog, and empty state; creating a session optimistically inserts a `SessionSummary` (title = first 40 chars of prompt, source web, status running, runtimeActive true), selects it, sends `create_session`, and closes the dialog. Scope changes update the store, persist to `localStorage` (`lcw.scope`), and send `refresh_sessions`. The sidebar’s 刷新 button sends `refresh_sessions` with the current scope. On every WS open (including reconnect), re-fetch bootstrap/messages for the selected session and send `subscribe` for it; a new socket is a server-side client with no subscription yet. Run `npm run build && npm run lint && npm run typecheck`.
Expected: pass.

- [ ] **Step 10: Commit**

```bash
git add web/src/components/Sidebar.tsx web/src/components/NewSessionDialog.tsx web/src/components/EmptyState.tsx web/src/components/Sidebar.test.tsx web/src/components/NewSessionDialog.test.tsx web/src/components/EmptyState.test.tsx web/src/App.tsx
git commit -m "feat: 侧栏、新建会话与空状态" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 13: Conversation UI — header, message stream, tool cards, composer

**Files:**
- Create: `web/src/components/SessionHeader.tsx`, `web/src/components/MessageList.tsx`, `web/src/components/ToolCard.tsx`, `web/src/components/Composer.tsx`
- Modify: `web/src/App.tsx`
- Test: `web/src/components/SessionHeader.test.tsx`, `web/src/components/MessageList.test.tsx`, `web/src/components/Composer.test.tsx`

**Interfaces:**
- `SessionHeader` props:
```ts
export interface SessionHeaderProps {
  session: SessionSummary;
  onSetModel(model: string | null): void;
  onSetPermissionMode(mode: PermissionMode): void;
  onReleaseForHandoff(): void; // sends release_session when a runtime is active
}
```
  Shows title, cwd, source chip, status text, session id with a copy button, model select (`CLI 默认/fable/opus/sonnet/haiku` + a free-text custom entry), permission mode select with Chinese descriptions, and “在终端恢复”.
  Handoff rules: if `status==='running'||'waiting_permission'`, show blocking text (`先打断或处理审批后再交接`); otherwise show a confirmation dialog warning that simultaneous web/terminal writes can lose messages, with the command `claude --resume <sessionId>` and a copy button. If `runtimeActive`, send release first and only show the command once a subsequent `session_state` has `runtimeActive:false` (prop `onReleaseForHandoff`; the header watches its `session.runtimeActive` prop).
  Model/permission display: when `session.model` is absent show `CLI 默认`; when `session.permissionMode` is absent (external session not yet managed) show `未选择（首次发送按默认询问）`.
  Permission mode `bypassPermissions`: require a confirmation checkbox `我明白这会跳过全部权限检查` before sending; the header shows a persistent red banner while the session mode is bypass. Disable the bypass option while `!session.runtimeActive` and show `发送一条消息后可在运行时中开启 bypass`; starting a new session directly in bypass remains available in the new-session dialog.
- `MessageList` props:
```ts
export interface MessageListProps {
  sessionId: string; items: ChatItem[];
  streaming: { messageId: string; blocks: AssistantBlock[] } | null;
  loadingEarlier: boolean; hasMore: boolean;
  onLoadEarlier(): void;
}
```
  Renders user bubbles; assistant text via `react-markdown` + `remark-gfm`; thinking blocks in a collapsed `<details>`; tool_use blocks as `ToolCard`s; tool results are paired by `toolUseId` into the matching card (unmatched results render as a small “工具结果” card); system notes styled by level; turn results as a muted footer (`耗时 / 费用 / 轮次`), with “已打断” for interrupted. Auto-scroll to bottom only when the user is within 80px of the bottom. “加载更早” button at the top when `hasMore`.
- `ToolCard` props: `block: Extract<AssistantBlock,{type:'tool_use'}>`, `result?: ToolResultItem`; header shows tool name + a one-line summary (Bash command, Edit/Write/Read path, generic name), status badge (运行中/完成/出错), expandable input JSON and result text; result content truncated note when `truncated`.
- `Composer` props:
```ts
export interface ComposerProps {
  session: SessionSummary | null;
  disabled: boolean;
  queuedCount: number;
  externalConfirmed: boolean;
  generateId?: () => string; // defaults crypto.randomUUID; injected in tests
  onSend(text: string, clientMessageId: string): void;
  onInterrupt(): void;
  onExternalConfirm(): void; // marks the external session warning as accepted
}
```
  Textarea auto-grow; Enter sends, Shift+Enter newlines; ignore Enter while an IME is composing (`event.nativeEvent.isComposing`, important for Chinese input); while running/waiting, send shows `已排队` styling and the hint `当前回合结束后发送`; Stop button visible during running/waiting; empty/whitespace sends ignored. When `session.status==='error'`, show an error banner with a `恢复会话` button that focuses the textarea and explains that a new message will recreate the runtime with `resume` (it must not auto-send). For `source:'external'` and not `externalConfirmed`, the first send opens a warning dialog: “该会话可能仍在终端运行，同时续写可能导致记录丢消息。” Confirm calls `onExternalConfirm()` and then sends; cancel sends nothing.
- App wiring: selected session header kicker, message list, pending cards (Task 14 slot), composer; selecting loads messages; scroll/queue state from store; `set_model`/`set_permission_mode`/`interrupt`/`prompt` sent over WS.

- [ ] **Step 1: Write the failing MessageList tests**

Assert: renders assistant markdown (bold text), hidden thinking content not visible until the summary is toggled, a tool card pairs with its result (command visible, result appears after expanding), unmatched tool result renders, system error note visible, turn result footer shows cost/duration, “加载更早” invokes callback when `hasMore`.

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm run test:web -- web/src/components/MessageList.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement `MessageList.tsx` and `ToolCard.tsx`**

Invoke `frontend-design` skill first. Keep the renderer defensive: unknown/malformed item payloads render nothing rather than throwing. Markdown links open in a new tab with `rel="noopener noreferrer"`.

- [ ] **Step 4: Run the MessageList tests and verify they pass**

Run: `npm run test:web -- web/src/components/MessageList.test.tsx`
Expected: PASS.

- [ ] **Step 5: Write the failing Composer tests**

Assert: Enter sends trimmed text with a UUID clientMessageId; Shift+Enter does not send; an Enter with `isComposing:true` does not send; whitespace does not send; running state shows the queue hint and Stop sends interrupt; error status shows the 恢复会话 banner and clicking it focuses the textarea without sending; external first send shows the warning and only confirm calls `onExternalConfirm` plus `onSend`, while cancel calls neither.

- [ ] **Step 6: Run the test and verify it fails**

Run: `npm run test:web -- web/src/components/Composer.test.tsx`
Expected: FAIL.

- [ ] **Step 7: Implement `Composer.tsx`**

Use `crypto.randomUUID()` via the optional `generateId` prop (default `crypto.randomUUID`) so tests can assert a deterministic id. Keep text state local; clear on send. Do not auto-send queued text.

- [ ] **Step 8: Write the failing SessionHeader tests**

Assert: copy session id uses `navigator.clipboard.writeText`; running/waiting blocks handoff with the warning; idle shows the terminal command and requires the release flow when `runtimeActive`; bypass mode requires checkbox confirmation and shows a red banner afterward; selecting a non-bypass mode sends it immediately; with `runtimeActive:false`, the bypass option is disabled and no bypass mode is sent.

- [ ] **Step 9: Implement `SessionHeader.tsx` and wire the conversation in `App.tsx`**

Use a small modal component for handoff/bypass confirmations. On selecting a session, `App` calls `fetchMessages` and `mergeHistory` (so live events that arrived during the fetch survive); on reconnect, refetch history for the selected session, call `mergeHistory` again, and re-send `subscribe` because the new socket has no server-side subscription. Send `subscribe` after selection. Load earlier uses the current `history.offset - HISTORY_PAGE_SIZE` and calls `prependHistory`.

- [ ] **Step 10: Run all component tests, build, lint, typecheck, commit**

Run: `npm run test:web && npm run build && npm run lint && npm run typecheck`
Expected: pass.
```bash
git add web/src/components/SessionHeader.tsx web/src/components/MessageList.tsx web/src/components/ToolCard.tsx web/src/components/Composer.tsx web/src/components/SessionHeader.test.tsx web/src/components/MessageList.test.tsx web/src/components/Composer.test.tsx web/src/App.tsx
git commit -m "feat: 对话区、流式消息与输入队列" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 14: Permission cards, question cards, and notifications

**Files:**
- Create: `web/src/components/PermissionCard.tsx`, `web/src/components/QuestionCard.tsx`, `web/src/components/PendingRequests.tsx`, `web/src/components/useNotifications.ts`
- Modify: `web/src/App.tsx`, `web/src/components/Sidebar.tsx` (notification toggle)
- Test: `web/src/components/PermissionCard.test.tsx`, `web/src/components/QuestionCard.test.tsx`, `web/src/components/useNotifications.test.ts`

**Interfaces:**
- `PermissionCard` props: `{ request: PermissionRequest; onRespond(decision: PermissionDecision): void }`. Shows tool name/title, detail (Bash command, edit old/new side by side, write preview with truncation note, read path, plan text, generic JSON), decision reason/blocked path if present, and buttons `允许一次`, `本会话允许` (only when `canAllowForSession`), `拒绝` with an optional reason input. Never render tool input as HTML.
- `QuestionCard` props: `{ request: QuestionRequest; onSubmit(answers: Record<string,string>): void }`. Renders each question with header chip, single-select radio or multi-select checkboxes, an “其他” free-text row per question (its text becomes the answer value for that question), and an answer summary. Enforce an answer for every question before submit; multi-select answers join with `, ` exactly as the SDK expects. No separate freeform response field is sent; the SDK’s auto-provided “其他” choice is represented by the per-question text row.
- `PendingRequests` props: `{ sessionId: string; permissions: PermissionRequest[]; questions: QuestionRequest[]; onPermission(...); onQuestion(...) }`. Stacks cards above the composer for the selected session.
- `useNotifications`:
```ts
export function shouldNotify(documentHidden: boolean, permission: NotificationPermission, notified: boolean): boolean;
export function usePermissionNotifications(input: {
  permissions: PermissionRequest[]; questions: QuestionRequest[];
  selectedSessionId: string | null;
  titleOf(sessionId: string): string;
  onSelectSession(sessionId: string): void;
}): void;
```
  When any request is pending and the document is hidden, show one browser `Notification` per requestId if permission is granted (body names the session/tool); clicking focuses the window and selects that session. Update `document.title` to `(<count> 待审批) Claude Code 驾驶舱` while any pending request exists. No auto request for permission: the sidebar exposes `开启审批通知`; clicking calls `Notification.requestPermission()` and updates the button label.
- App wiring: gather pending requests for the selected session, render `PendingRequests` after the message list before the composer; send `permission_response` / `question_answer`; call the notifications hook at app level; Sidebar gets `notificationsEnabled` + `onEnableNotifications`.

- [ ] **Step 1: Write the failing PermissionCard tests**

Render a bash request with `canAllowForSession:true`. Assert the command text; `允许一次` calls `onRespond({decision:'allow'})`; `本会话允许` calls `allow_session`; typing a denial reason and clicking `拒绝` passes it, while blank denial passes no message; a request with `canAllowForSession:false` hides the session button; an edit request shows old/new text.

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm run test:web -- web/src/components/PermissionCard.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement `PermissionCard.tsx` and `PendingRequests.tsx`**

Invoke `frontend-design` skill first. Use text nodes for all tool-provided strings; no `dangerouslySetInnerHTML`. Denial reason input can be revealed inline; submit button remains enabled with an empty reason (default server message applies).

- [ ] **Step 4: Run the PermissionCard tests and verify they pass**

Run: `npm run test:web -- web/src/components/PermissionCard.test.tsx`
Expected: PASS.

- [ ] **Step 5: Write the failing QuestionCard tests**

Two questions, one single-select and one multi-select. Assert submit is disabled until both answered; selecting labels updates the answers map; multi-select joins with `, `; the “其他” text input can supply a custom answer value for a question; onSubmit receives only the answers map and fires once.

- [ ] **Step 6: Run the test and verify it fails**

Run: `npm run test:web -- web/src/components/QuestionCard.test.tsx`
Expected: FAIL.

- [ ] **Step 7: Implement `QuestionCard.tsx`**

Follow the SDK shape: `answers` keyed by the full question text; multi-select comma-separated. Keep question/option text as plain strings. Do not add a freeform response to the answer payload.

- [ ] **Step 8: Run the QuestionCard tests and verify they pass**

Run: `npm run test:web -- web/src/components/QuestionCard.test.tsx`
Expected: PASS.

- [ ] **Step 9: Implement notifications and wire into App/Sidebar**

Add the pure `shouldNotify` test: hidden + granted + not notified → true; visible → false; denied → false; already notified → false. Use one notification per requestId via a `useRef` set; do not spam on every render. Sidebar notification button states: `开启审批通知` → `通知已开启` / `通知被浏览器拒绝`.

- [ ] **Step 10: Run all web tests, build, lint, typecheck, commit**

Run: `npm run test:web && npm run build && npm run lint && npm run typecheck`
Expected: pass.
```bash
git add web/src/components/PermissionCard.tsx web/src/components/QuestionCard.tsx web/src/components/PendingRequests.tsx web/src/components/useNotifications.ts web/src/components/PermissionCard.test.tsx web/src/components/QuestionCard.test.tsx web/src/components/useNotifications.test.ts web/src/components/Sidebar.tsx web/src/App.tsx
git commit -m "feat: 权限卡片、提问卡片与通知" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 15: File panel — lazy tree and preview

**Files:**
- Create: `web/src/components/FilePanel.tsx`, `web/src/components/FileTree.tsx`, `web/src/components/FilePreview.tsx`
- Modify: `web/src/App.tsx`
- Test: `web/src/components/FileTree.test.tsx`, `web/src/components/FilePreview.test.tsx`

**Interfaces:**
- `FilePanel` props: `{ cwd: string | null; loadTree(root,path,showHidden): Promise<TreeResponse>; loadFile(root,path): Promise<FilePreviewResponse>; rawUrl(root,path): string }`. Collapsible panel; refresh button; hidden-files toggle (`显示隐藏文件`); renders `FileTree` + `FilePreview`.
- `FileTree` props: `{ root: string; loadTree; onOpenFile(path: string): void; showHidden: boolean; onToggleHidden(): void; refreshKey: number }`. Lazy: initial root entries; expanding a dir loads its children once (cached per `path + showHidden + refreshKey`); collapse; selected file highlight; directories first from the server. No watcher. The FilePanel increments `refreshKey` when hidden-files toggles or the user refreshes, so cached children are discarded.
- `FilePreview` props: `{ root: string; path: string; loadFile; rawUrl; highlight?: (code:string, language?:string) => Promise<string>; onClose(): void }`. Text: line numbers + highlighted HTML (injected `highlight`; default Shiki with `github-dark`, skip highlighting for >200 KB or unknown language and show plain monospace). Markdown: rendered preview with a `看源码` / `看预览` toggle. Image: `<img src={rawUrl}>` with alt = filename. Binary: size/mime + `无法预览`. Truncated: notice `文件超过 1 MB，仅显示前 1 MB`.
- App wiring: right panel follows the selected session’s cwd; if no session selected, show `选择一个会话以查看项目文件`. Switching sessions resets tree/preview. Pass `fetchTree`/`fetchFile`/`rawFileUrl` adapters. Manual refresh increments `refreshKey`.

- [ ] **Step 1: Write the failing FileTree tests**

With a fake `loadTree`, assert root entries render; clicking a folder calls `loadTree(root, folderPath, showHidden)` and renders children; clicking a file calls `onOpenFile`; toggling hidden calls `onToggleHidden`; refreshKey reloads the root (and clears cached children).

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm run test:web -- web/src/components/FileTree.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement `FileTree.tsx` and `FilePanel.tsx`**

Invoke `frontend-design` skill first. Keep tree state local; cache children in a `Map` keyed by absolute path. Render loading/error text inline in Chinese.

- [ ] **Step 4: Run the FileTree tests and verify they pass**

Run: `npm run test:web -- web/src/components/FileTree.test.tsx`
Expected: PASS.

- [ ] **Step 5: Write the failing FilePreview tests**

With injected `loadFile`/`highlight`: text file renders injected highlighted HTML plus line numbers; truncated text shows the notice; markdown shows rendered preview and toggles to source; image renders `<img>` with the injected raw URL; binary shows size/mime and no image.

- [ ] **Step 6: Run the test and verify it fails**

Run: `npm run test:web -- web/src/components/FilePreview.test.tsx`
Expected: FAIL.

- [ ] **Step 7: Implement `FilePreview.tsx`**

Default highlighter: lazy singleton `createHighlighter({ themes:['github-dark'], langs:[] })` and load a language with `loadLanguage` on demand; catch failures and fall back to plain text. Escape/avoid untrusted HTML: Shiki output is generated from code; for the injected fallback ensure it is also sanitized text or explicitly trusted in tests.

- [ ] **Step 8: Wire `FilePanel` into `App.tsx`, run all web tests/build/lint/typecheck**

Run: `npm run test:web && npm run build && npm run lint && npm run typecheck`
Expected: pass.

- [ ] **Step 9: Commit**

```bash
git add web/src/components/FilePanel.tsx web/src/components/FileTree.tsx web/src/components/FilePreview.tsx web/src/components/FileTree.test.tsx web/src/components/FilePreview.test.tsx web/src/App.tsx
git commit -m "feat: 文件树与文件预览" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 16: Full integration tests, README, manual checklist, final hardening

**Files:**
- Create: `tests/server/app-integration.test.ts`
- Create: `README.md`
- Modify: any files required by integration failures
- Test: `tests/server/app-integration.test.ts`

**Interfaces:**
- Uses existing `createContext({ config, sdk: FakeSdkAdapter, now })`, `buildApp(context)`, `hub.addClient`, and a temp workspace directory. No test may touch the real SDK/network.
- Integration scenarios:
  1. **Bootstrap + list**: seed one interactive session in a temp cwd; boot context; two clients (`A` default, `B` all + archived) receive the correct lists; file API sees the cwd as an allowed root.
  2. **Create/prompt/stream**: `A` sends `create_session` with a client-generated UUID; fake query receives the prompt; fake emits an assistant text + result success; both clients receive `user_message`/`assistant_message`/`result`; session appears in `sessions_updated`; history endpoint returns the normalized transcript once the fake writes `messages`.
  3. **Permission round trip**: fake invokes the runtime `canUseTool` for Bash; both clients receive `permission_request`; `A` answers allow; both receive `permission_resolved`; the fake promise resolves allow; `B`’s later answer produces no second event.
  4. **Reconnect while pending**: remove `A`, add `C`; C’s bootstrap contains the pending permission; `subscribe` replays it; C can answer.
  5. **Interrupt with queue**: start a query, queue a second prompt, send `interrupt`; assert fake input received exactly one prompt, the fake interrupt was called, `permission.cancelForSession` happened, and the fake’s `error_during_execution` result yields `interrupted`+idle and no second prompt.
  6. **Handoff**: while running, `release_session` yields targeted `handoff_blocked`; after faking a success result (idle), release succeeds and `runtimeActive:false`.
  7. **File API**: tree hides `node_modules`; preview text; traversal outside cwd → 403; raw image response has `image/png`.
  8. **Refresh scope**: `refresh_sessions` from B updates only B’s personalized list.
  9. **History pagination**: with >200 normalized messages, default returns the latest 200 and `hasMore:true`.

- [ ] **Step 1: Write the failing integration test**

Follow the scenario list. Build a fake runtime that can be driven from the test: the fake `query` handle must let the test push assistant/user/system/result messages and request permissions. Reuse `tests/helpers/fake-sdk.ts`; extend it if needed before writing the test (that extension is part of this task).

- [ ] **Step 2: Run the integration test and verify it fails**

Run: `npm test -- tests/server/app-integration.test.ts`
Expected: FAIL for wiring gaps (not because the SDK/network is touched).

- [ ] **Step 3: Fix the wiring gaps the integration test exposes**

Common expected gaps: websocket event broadcasts on queued prompts, release state events, session list refresh after create, per-client scope, pending snapshot on reconnect, and history route unknown-session handling. Fix in the owning service, not by weakening assertions. Re-run the focused test after each fix.

- [ ] **Step 4: Run the integration test and verify it passes**

Run: `npm test -- tests/server/app-integration.test.ts`
Expected: PASS.

- [ ] **Step 5: Write `README.md`**

Include: purpose; requirements (Windows 11, Node >=22.12, local proxy auth in `~/.claude/settings.json`); install; `npm run dev` (open `http://127.0.0.1:5173`); `npm run build && npm start` (open `http://127.0.0.1:3000`, `PORT` override); scripts table; architecture in 5 bullets; security model (loopback only, no auth); known limitations (SDK sessions are not in the terminal `/resume` picker and must be resumed with `claude --resume <id>`; simultaneous web/terminal writes can lose transcript messages; terminal→web resume is undetectable; no file edits/watchers; server restart loses in-flight turns); manual checklist below; pointer to spec and plan.

- [ ] **Step 6: Run the automated merge gate**

Run: `npm run lint && npm run typecheck && npm test && npm run build`
Expected: all pass, no unhandled rejections or open handles warnings.

- [ ] **Step 7: Run the manual end-to-end checklist**

Start the local proxy if needed, then `npm run dev` and open `http://127.0.0.1:5173` (or `npm run build && npm start` and `http://127.0.0.1:3000`). Check, in order:
1. New session in `less-claude-web`: prompt “列出当前目录文件”；tool card appears; permission card can 允许一次; streaming text continues.
2. Deny a Bash request with a reason; Claude’s next response reflects the denial.
3. Send a second prompt while the first turn runs; it shows 已排队 and runs after the result.
4. Click Stop with a queued prompt; the turn shows 已打断, status idle, queue cleared, no queued prompt executes.
5. Open a second session in another project; both statuses are visible; switching streams correctly.
6. Reload the page mid-run: history loads, live updates resume, a pending permission card reappears.
7. Close the page >30s while a session is idle: reopening shows it idle; a running session keeps running.
8. Terminal handoff: idle session → copy `claude --resume <id>` and run it in a terminal; the conversation continues. A running session refuses handoff.
9. External session: create one in a terminal, open it in the web, send a message after the one-time warning; the session continues.
10. File panel: expand folders, preview Ts/Markdown/image files, toggle hidden files, verify the refresh button.
11. Stop the local proxy (port 3425) and send a message: an error card appears with the self-check hint; restart the proxy and retry.
12. Notifications: unfocus the window, trigger a permission in another session; a browser notification and `(n) 待审批` title appear (after enabling notifications).
13. Port conflict: run a second server on the same port; it prints the friendly port-in-use message and exits.

Record any failure in the plan’s final commit message and fix it before claiming completion.

- [ ] **Step 8: Final commit**

```bash
git add -A README.md tests server web shared package.json package-lock.json
git commit -m "test: 补齐全链路集成测试与使用文档" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## Self-Review Notes

- Spec coverage: discovery/history (Task 4), runtime/queue/interrupt (Task 5), warm cap/idle/preferences/handoff/no-client release (Task 6), permissions/questions/no-client persistence (Task 7), list scope/reconnect snapshot (Task 8), REST/WS/static/startup (Task 9), file safety/preview (Task 10), UI store/API/WS (Task 11), list/new/empty (Task 12), conversation/stream/composer (Task 13), permission/question/notifications (Task 14), files UI (Task 15), integration/manual gate (Task 16).
- Deliberate implementation decisions left to the builder: exact visual language (frontend-design skill), code-highlight library details beyond Shiki fallback, notification sound (not implemented), and whether to add session rename later (out of MVP).
