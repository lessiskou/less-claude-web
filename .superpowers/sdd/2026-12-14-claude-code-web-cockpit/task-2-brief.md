> **From the plan header.** Its Global Constraints bind this task. The
> rest is context for the whole plan, not work for this task: your
> requirements are the Task 2 section after the line of dashes.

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

