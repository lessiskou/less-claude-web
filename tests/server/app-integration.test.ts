import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import type { SDKMessage, SDKSessionInfo, SessionMessage } from '@anthropic-ai/claude-agent-sdk';
import { buildApp } from '../../server/app';
import { loadConfig } from '../../server/config';
import { createContext, type AppContext } from '../../server/context';
import type {
  RuntimeQueryHandle,
  RuntimeQueryInput,
} from '../../server/sdk/adapter';
import {
  HISTORY_PAGE_SIZE,
  type ClientMessage,
  type FilePreviewResponse,
  type HistoryPage,
  type ServerEvent,
  type TreeResponse,
} from '../../shared/types';
import { FakeSdkAdapter, type FakeQueryHandle } from '../helpers/fake-sdk';

const ZERO_STATS = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  totalInputTokens: 0,
  cacheHitRate: 0,
  toolCalls: 0,
};

type SeedSession = SDKSessionInfo & { programmatic?: boolean };
type BootstrapEvent = Extract<ServerEvent, { type: 'bootstrap' }>;
type SessionStateEvent = Extract<ServerEvent, { type: 'session_state' }>;
type SessionsUpdatedEvent = Extract<ServerEvent, { type: 'sessions_updated' }>;
type UserMessageEvent = Extract<ServerEvent, { type: 'user_message' }>;
type AssistantMessageEvent = Extract<ServerEvent, { type: 'assistant_message' }>;
type ResultEvent = Extract<ServerEvent, { type: 'result' }>;
type PermissionRequestEvent = Extract<ServerEvent, { type: 'permission_request' }>;
type PermissionResolvedEvent = Extract<ServerEvent, { type: 'permission_resolved' }>;
type ErrorEvent = Extract<ServerEvent, { type: 'error' }>;

const HANDOFF_BLOCKED_MESSAGE = '会话正在运行或等待审批，先在网页处理后再交接。';
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

class IntegrationSdk extends FakeSdkAdapter {
  readonly inputs: RuntimeQueryInput[] = [];

  override startQuery(input: RuntimeQueryInput): RuntimeQueryHandle {
    this.inputs.push(input);
    return super.startQuery(input);
  }
}

interface HarnessOptions {
  setupWorkspace?: (workspace: string, parentDir: string) => Promise<void>;
  seed?: (workspace: string) => SeedSession[];
}

interface IntegrationHarness {
  app: FastifyInstance;
  context: AppContext;
  sdk: IntegrationSdk;
  homeDir: string;
  workspace: string;
  parentDir: string;
}

const apps: FastifyInstance[] = [];
const contexts: AppContext[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  for (const app of apps.splice(0)) {
    await app.close().catch(() => undefined);
  }
  for (const context of contexts.splice(0)) {
    await context.manager.shutdown().catch(() => undefined);
  }
  vi.restoreAllMocks();
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

async function createHarness(options: HarnessOptions = {}): Promise<IntegrationHarness> {
  const parentDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lcw-integration-'));
  tempDirs.push(parentDir);
  const homeDir = path.join(parentDir, 'home');
  const workspace = path.join(parentDir, 'workspace');
  await fs.mkdir(homeDir);
  await fs.mkdir(workspace);
  if (options.setupWorkspace !== undefined) {
    await options.setupWorkspace(workspace, parentDir);
  }

  // Temporary homeDir keeps the real ~/.less-claude-web state out of tests and
  // dev:true keeps buildApp away from the static web/dist plugin.
  const config = loadConfig({}, { dev: true, homeDir });
  const sdk = new IntegrationSdk();
  sdk.sessions = options.seed !== undefined ? options.seed(workspace) : [];
  const context = await createContext({ config, sdk, cliVersion: async () => null });
  await context.catalog.refresh();
  const app = buildApp(context, { logger: false });
  apps.push(app);
  contexts.push(context);
  return { app, context, sdk, homeDir, workspace, parentDir };
}

interface TestClient {
  id: string;
  events: ServerEvent[];
}

async function connect(context: AppContext): Promise<TestClient> {
  const events: ServerEvent[] = [];
  const id = await context.hub.addClient((event) => {
    events.push(event);
  });
  return { id, events };
}

function eventsOf<T extends ServerEvent>(events: ServerEvent[], type: T['type']): T[] {
  return events.filter((event): event is T => event.type === type);
}

async function send(
  context: AppContext,
  client: TestClient,
  message: ClientMessage,
): Promise<void> {
  await context.hub.handleMessage(client.id, message);
}

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error('waitFor timed out');
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 1));
  }
}

async function waitForQuery(
  harness: IntegrationHarness,
  index = 0,
  promptCount = 1,
): Promise<FakeQueryHandle> {
  await waitFor(() => harness.sdk.queries.length > index);
  const handle = harness.sdk.queries[index];
  if (handle === undefined) {
    throw new Error(`query ${index} was not started`);
  }
  await waitFor(() => handle.receivedPrompts.length >= promptCount);
  return handle;
}

async function createSessionVia(
  context: AppContext,
  client: TestClient,
  cwd: string,
  prompt = 'hello',
): Promise<{ sessionId: string; clientMessageId: string }> {
  const sessionId = randomUUID();
  const clientMessageId = randomUUID();
  await send(context, client, {
    type: 'create_session',
    sessionId,
    cwd,
    prompt,
    clientMessageId,
  });
  return { sessionId, clientMessageId };
}

function assistantMessage(sessionId: string, uuid: string, text: string): SDKMessage {
  return {
    type: 'assistant',
    uuid,
    session_id: sessionId,
    parent_tool_use_id: null,
    timestamp: '2026-12-14T10:00:00.000Z',
    message: { id: `msg-${uuid}`, role: 'assistant', content: [{ type: 'text', text }] },
  } as unknown as SDKMessage;
}

function successResult(sessionId: string, uuid: string): SDKMessage {
  return {
    type: 'result',
    subtype: 'success',
    duration_ms: 1200,
    total_cost_usd: 0.05,
    num_turns: 1,
    is_error: false,
    result: 'ok',
    uuid,
    session_id: sessionId,
  } as unknown as SDKMessage;
}

function errorResult(
  sessionId: string,
  subtype: 'error_during_execution',
  errors: string[],
  uuid: string,
): SDKMessage {
  return {
    type: 'result',
    subtype,
    duration_ms: 100,
    total_cost_usd: 0.01,
    num_turns: 1,
    is_error: true,
    errors,
    uuid,
    session_id: sessionId,
  } as unknown as SDKMessage;
}

function historyMessage(sessionId: string, uuid: string, content: string): SessionMessage {
  return {
    type: 'user',
    uuid,
    session_id: sessionId,
    parent_tool_use_id: null,
    message: { role: 'user', content },
  } as unknown as SessionMessage;
}

function historyAssistantMessage(sessionId: string, uuid: string, text: string): SessionMessage {
  return {
    type: 'assistant',
    uuid,
    session_id: sessionId,
    parent_tool_use_id: null,
    message: { id: `msg-${uuid}`, role: 'assistant', content: [{ type: 'text', text }] },
  } as unknown as SessionMessage;
}

function queryUrl(route: string, params: Record<string, string | undefined> = {}): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) {
      search.set(key, value);
    }
  }
  const query = search.toString();
  return query.length === 0 ? route : `${route}?${query}`;
}

describe('app integration', () => {
  it('scenario 1: serves scoped bootstrap lists to default and all+archived clients and allows the cwd root', async () => {
    const interactiveId = randomUUID();
    const internalId = randomUUID();
    const archivedId = randomUUID();
    const h = await createHarness({
      seed: (workspace) => [
        { sessionId: interactiveId, summary: 'Interactive', cwd: workspace, lastModified: 30 },
        {
          sessionId: internalId,
          summary: 'Internal',
          cwd: workspace,
          lastModified: 20,
          programmatic: true,
        },
        {
          sessionId: archivedId,
          summary: 'Archived',
          cwd: workspace,
          lastModified: 10,
          archived: true,
        },
      ] as SeedSession[],
    });

    const a = await connect(h.context);
    const b = await connect(h.context);

    const aBootstrap = eventsOf<BootstrapEvent>(a.events, 'bootstrap');
    expect(aBootstrap).toHaveLength(1);
    expect(aBootstrap[0]!.payload.sessions.map((session) => session.sessionId)).toEqual([
      interactiveId,
    ]);
    expect(aBootstrap[0]!.payload.allowedRoots).toContain(h.workspace);

    const bBootstrap = eventsOf<BootstrapEvent>(b.events, 'bootstrap');
    expect(bBootstrap).toHaveLength(1);
    expect(bBootstrap[0]!.payload.sessions.map((session) => session.sessionId)).toEqual([
      interactiveId,
    ]);

    const aEventsBefore = a.events.length;
    await send(h.context, b, {
      type: 'refresh_sessions',
      scope: 'all',
      includeArchived: true,
    });
    expect(a.events).toHaveLength(aEventsBefore);

    const bUpdates = eventsOf<SessionsUpdatedEvent>(b.events, 'sessions_updated');
    expect(bUpdates).toHaveLength(1);
    expect(bUpdates[0]!.sessions.map((session) => session.sessionId).sort()).toEqual(
      [interactiveId, internalId, archivedId].sort(),
    );

    const tree = await h.app.inject({
      method: 'GET',
      url: queryUrl('/api/fs/tree', { root: h.workspace }),
    });
    expect(tree.statusCode).toBe(200);
    const payload = tree.json() as TreeResponse;
    expect(payload.entries).toEqual([]);
  });

  it('scenario 2: create_session streams user/assistant/result to both clients, refreshes lists, and serves history', async () => {
    const h = await createHarness();
    const a = await connect(h.context);
    const b = await connect(h.context);
    const prompt = '你好，世界';

    const { sessionId, clientMessageId } = await createSessionVia(
      h.context,
      a,
      h.workspace,
      prompt,
    );
    const handle = await waitForQuery(h, 0, 1);

    expect(handle.receivedPrompts[0]).toEqual({
      type: 'user',
      uuid: clientMessageId,
      message: { role: 'user', content: prompt },
      parent_tool_use_id: null,
    });
    expect(h.sdk.inputs).toHaveLength(1);
    expect(h.sdk.inputs[0]!.options.cwd).toBe(h.workspace);
    expect(h.sdk.inputs[0]!.options.sessionId).toBe(sessionId);
    expect(h.sdk.inputs[0]!.options.resume).toBeUndefined();

    for (const client of [a, b]) {
      await waitFor(() =>
        eventsOf<UserMessageEvent>(client.events, 'user_message').some(
          (event) => event.sessionId === sessionId && event.item.id === clientMessageId,
        ),
      );
    }
    for (const client of [a, b]) {
      const users = eventsOf<UserMessageEvent>(client.events, 'user_message').filter(
        (event) => event.sessionId === sessionId,
      );
      expect(users).toHaveLength(1);
      expect(users[0]!.item).toEqual({ kind: 'user', id: clientMessageId, text: prompt });
    }

    handle.pushMessage(assistantMessage(sessionId, 'a-1', '回复内容'));
    handle.pushMessage(successResult(sessionId, 'r-1'));

    for (const client of [a, b]) {
      await waitFor(() =>
        eventsOf<ResultEvent>(client.events, 'result').some(
          (event) => event.sessionId === sessionId && event.item.subtype === 'success',
        ),
      );
      const assistants = eventsOf<AssistantMessageEvent>(client.events, 'assistant_message').filter(
        (event) => event.sessionId === sessionId,
      );
      expect(assistants).toHaveLength(1);
      expect(assistants[0]!.item).toMatchObject({
        kind: 'assistant',
        id: 'a-1',
        blocks: [{ type: 'text', text: '回复内容' }],
      });

      const results = eventsOf<ResultEvent>(client.events, 'result').filter(
        (event) => event.sessionId === sessionId,
      );
      expect(results).toHaveLength(1);
      expect(results[0]!.item).toMatchObject({
        kind: 'turn_result',
        id: 'r-1',
        subtype: 'success',
      });
    }

    for (const client of [a, b]) {
      const updates = eventsOf<SessionsUpdatedEvent>(client.events, 'sessions_updated').filter(
        (event) => event.sessions.some((session) => session.sessionId === sessionId),
      );
      expect(updates.length).toBeGreaterThan(0);
      const summary = updates.at(-1)!.sessions.find((session) => session.sessionId === sessionId);
      expect(summary).toMatchObject({
        sessionId,
        title: prompt,
        cwd: h.workspace,
        source: 'web',
      });
    }

    const emptyHistory = await h.app.inject({
      method: 'GET',
      url: `/api/sessions/${sessionId}/messages`,
    });
    expect(emptyHistory.statusCode).toBe(200);
    expect(emptyHistory.json()).toEqual({
      items: [],
      offset: 0,
      total: 0,
      hasMore: false,
      stats: ZERO_STATS,
    });

    h.sdk.messages[sessionId] = [
      historyMessage(sessionId, clientMessageId, prompt),
      historyAssistantMessage(sessionId, 'a-hist', '回复内容'),
    ];

    const history = await h.app.inject({
      method: 'GET',
      url: `/api/sessions/${sessionId}/messages`,
    });
    expect(history.statusCode).toBe(200);
    expect(history.json()).toEqual({
      items: [
        { kind: 'user', id: clientMessageId, text: prompt },
        {
          kind: 'assistant',
          id: 'a-hist',
          blocks: [{ type: 'text', text: '回复内容' }],
        },
      ],
      offset: 0,
      total: 2,
      hasMore: false,
      stats: ZERO_STATS,
    });

    const unknown = await h.app.inject({
      method: 'GET',
      url: `/api/sessions/${randomUUID()}/messages`,
    });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json()).toEqual({ error: 'unknown_session' });
  });

  it('scenario 3: permission requests broadcast, first answer wins, and a late answer is ignored', async () => {
    const h = await createHarness();
    const a = await connect(h.context);
    const b = await connect(h.context);
    const { sessionId } = await createSessionVia(h.context, a, h.workspace, 'run tests');
    const handle = await waitForQuery(h, 0, 1);

    const pending = handle.requestPermission(
      'Bash',
      { command: 'npm test' },
      { requestId: 'req-1', toolUseID: 'tu-1', signal: new AbortController().signal },
    );

    await waitFor(
      () =>
        eventsOf<PermissionRequestEvent>(a.events, 'permission_request').length === 1 &&
        eventsOf<PermissionRequestEvent>(b.events, 'permission_request').length === 1,
    );
    for (const client of [a, b]) {
      const requests = eventsOf<PermissionRequestEvent>(client.events, 'permission_request');
      expect(requests).toHaveLength(1);
      expect(requests[0]).toMatchObject({
        type: 'permission_request',
        sessionId,
        request: {
          requestId: 'req-1',
          sessionId,
          toolUseId: 'tu-1',
          toolName: 'Bash',
          canAllowForSession: false,
          detail: { kind: 'bash', command: 'npm test' },
        },
      });
    }

    await send(h.context, a, {
      type: 'permission_response',
      sessionId,
      requestId: 'req-1',
      decision: { decision: 'allow' },
    });
    await expect(pending).resolves.toEqual({ behavior: 'allow' });

    await waitFor(
      () =>
        eventsOf<PermissionResolvedEvent>(a.events, 'permission_resolved').length === 1 &&
        eventsOf<PermissionResolvedEvent>(b.events, 'permission_resolved').length === 1,
    );
    const expectedResolved: PermissionResolvedEvent = {
      type: 'permission_resolved',
      sessionId,
      requestId: 'req-1',
      outcome: 'allow',
    };
    expect(eventsOf<PermissionResolvedEvent>(a.events, 'permission_resolved')).toEqual([
      expectedResolved,
    ]);
    expect(eventsOf<PermissionResolvedEvent>(b.events, 'permission_resolved')).toEqual([
      expectedResolved,
    ]);

    await waitFor(() => {
      const states = eventsOf<SessionStateEvent>(a.events, 'session_state').filter(
        (event) => event.sessionId === sessionId,
      );
      return (
        states.some((event) => event.status === 'waiting_permission') &&
        states.at(-1)?.status === 'running'
      );
    });

    await send(h.context, b, {
      type: 'permission_response',
      sessionId,
      requestId: 'req-1',
      decision: { decision: 'deny', message: 'late' },
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 20));

    expect(eventsOf<PermissionResolvedEvent>(a.events, 'permission_resolved')).toHaveLength(1);
    expect(eventsOf<PermissionResolvedEvent>(b.events, 'permission_resolved')).toHaveLength(1);
    expect(eventsOf<ErrorEvent>(b.events, 'error')).toHaveLength(0);
    expect(h.context.permissions.getPendingPermissions()).toEqual([]);
  });

  it('scenario 4: reconnect bootstrap and subscribe replay a pending permission for a new client', async () => {
    const h = await createHarness();
    const a = await connect(h.context);
    const { sessionId } = await createSessionVia(h.context, a, h.workspace, 'work');
    const handle = await waitForQuery(h, 0, 1);

    const pending = handle.requestPermission(
      'Bash',
      { command: 'pwd' },
      { requestId: 'req-1', toolUseID: 'tu-1', signal: new AbortController().signal },
    );
    await waitFor(
      () => eventsOf<PermissionRequestEvent>(a.events, 'permission_request').length === 1,
    );

    h.context.hub.removeClient(a.id);

    const c = await connect(h.context);
    const bootstrap = eventsOf<BootstrapEvent>(c.events, 'bootstrap');
    expect(bootstrap).toHaveLength(1);
    expect(bootstrap[0]!.payload.pendingPermissions).toHaveLength(1);
    expect(bootstrap[0]!.payload.pendingPermissions[0]).toMatchObject({
      requestId: 'req-1',
      sessionId,
      toolName: 'Bash',
    });

    await send(h.context, c, { type: 'subscribe', sessionId });
    await waitFor(
      () => eventsOf<PermissionRequestEvent>(c.events, 'permission_request').length === 1,
    );
    const replayed = eventsOf<PermissionRequestEvent>(c.events, 'permission_request')[0]!;
    expect(replayed.request.requestId).toBe('req-1');
    expect(replayed.request.sessionId).toBe(sessionId);

    const stateEvents = eventsOf<SessionStateEvent>(c.events, 'session_state').filter(
      (event) => event.sessionId === sessionId,
    );
    expect(stateEvents).toHaveLength(1);
    expect(stateEvents[0]).toMatchObject({
      status: 'waiting_permission',
      runtimeActive: true,
    });

    await send(h.context, c, {
      type: 'permission_response',
      sessionId,
      requestId: 'req-1',
      decision: { decision: 'allow' },
    });
    await expect(pending).resolves.toEqual({ behavior: 'allow' });
    await waitFor(
      () => eventsOf<PermissionResolvedEvent>(c.events, 'permission_resolved').length === 1,
    );
    expect(eventsOf<PermissionResolvedEvent>(c.events, 'permission_resolved')[0]).toEqual({
      type: 'permission_resolved',
      sessionId,
      requestId: 'req-1',
      outcome: 'allow',
    });
    expect(eventsOf<ErrorEvent>(c.events, 'error')).toHaveLength(0);
  });

  it('scenario 5: interrupt clears queued prompts, cancels permissions, and yields interrupted+idle', async () => {
    const h = await createHarness();
    const a = await connect(h.context);
    const b = await connect(h.context);
    const { sessionId } = await createSessionVia(h.context, a, h.workspace, 'first prompt');
    const handle = await waitForQuery(h, 0, 1);

    const permissionPending = handle.requestPermission(
      'Bash',
      { command: 'sleep 10' },
      { requestId: 'req-int', toolUseID: 'tu-int', signal: new AbortController().signal },
    );
    await waitFor(
      () => eventsOf<PermissionRequestEvent>(a.events, 'permission_request').length === 1,
    );

    const secondClientMessageId = randomUUID();
    await send(h.context, b, {
      type: 'prompt',
      sessionId,
      text: 'second prompt',
      clientMessageId: secondClientMessageId,
    });
    await waitFor(
      () =>
        eventsOf<UserMessageEvent>(a.events, 'user_message').some(
          (event) => event.item.id === secondClientMessageId,
        ) &&
        eventsOf<UserMessageEvent>(b.events, 'user_message').some(
          (event) => event.item.id === secondClientMessageId,
        ),
    );
    await waitFor(() =>
      eventsOf<SessionStateEvent>(a.events, 'session_state').some(
        (event) => event.sessionId === sessionId && event.queuedCount === 1,
      ),
    );
    expect(handle.receivedPrompts).toHaveLength(1);

    const cancelSpy = vi.spyOn(h.context.permissions, 'cancelForSession');
    await send(h.context, a, { type: 'interrupt', sessionId });
    expect(cancelSpy).toHaveBeenCalledWith(sessionId);
    expect(handle.interruptCalls).toBe(1);
    await expect(permissionPending).resolves.toBeNull();

    handle.pushMessage(errorResult(sessionId, 'error_during_execution', ['interrupted'], 'res-int'));
    await waitFor(() =>
      eventsOf<ResultEvent>(a.events, 'result').some(
        (event) => event.sessionId === sessionId && event.item.subtype === 'interrupted',
      ),
    );
    await waitFor(() => {
      const states = eventsOf<SessionStateEvent>(a.events, 'session_state').filter(
        (event) => event.sessionId === sessionId,
      );
      return states.at(-1)?.status === 'idle' && states.at(-1)?.queuedCount === 0;
    });

    const resultEvents = eventsOf<ResultEvent>(a.events, 'result').filter(
      (event) => event.sessionId === sessionId,
    );
    expect(resultEvents).toHaveLength(1);
    expect(resultEvents[0]!.item).toMatchObject({
      kind: 'turn_result',
      id: 'res-int',
      subtype: 'interrupted',
    });

    const bResolved = eventsOf<PermissionResolvedEvent>(b.events, 'permission_resolved');
    expect(bResolved).toEqual([
      {
        type: 'permission_resolved',
        sessionId,
        requestId: 'req-int',
        outcome: 'cancelled',
      },
    ]);

    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    expect(handle.receivedPrompts).toHaveLength(1);
  });

  it('scenario 6: release is refused while running and succeeds with runtimeActive:false once idle', async () => {
    const h = await createHarness();
    const a = await connect(h.context);
    const b = await connect(h.context);
    const { sessionId } = await createSessionVia(h.context, a, h.workspace, 'long work');
    const handle = await waitForQuery(h, 0, 1);

    const bEventsBefore = b.events.length;
    await send(h.context, a, { type: 'release_session', sessionId });
    const errors = eventsOf<ErrorEvent>(a.events, 'error');
    expect(errors.at(-1)).toEqual({
      type: 'error',
      sessionId,
      message: HANDOFF_BLOCKED_MESSAGE,
      code: 'handoff_blocked',
    });
    expect(b.events).toHaveLength(bEventsBefore);
    expect(h.context.manager.getInfo(sessionId)?.status).toBe('running');

    handle.pushMessage(successResult(sessionId, 'r-1'));
    await waitFor(() => h.context.manager.getInfo(sessionId)?.status === 'idle');

    await send(h.context, a, { type: 'release_session', sessionId });
    await waitFor(() => h.context.manager.getInfo(sessionId) === null);

    for (const client of [a, b]) {
      const states = eventsOf<SessionStateEvent>(client.events, 'session_state').filter(
        (event) => event.sessionId === sessionId,
      );
      expect(states.at(-1)).toMatchObject({
        status: 'idle',
        runtimeActive: false,
        queuedCount: 0,
      });
    }
  });

  it('scenario 7: file API hides node_modules, previews text, rejects traversal, and streams images', async () => {
    const notesContent = 'export const answer = 42;\n';
    const h = await createHarness({
      setupWorkspace: async (workspace, parentDir) => {
        await fs.mkdir(path.join(workspace, 'node_modules'));
        await fs.writeFile(path.join(workspace, 'node_modules', 'pkg.txt'), 'pkg');
        await fs.writeFile(path.join(workspace, 'notes.ts'), notesContent);
        await fs.writeFile(path.join(workspace, 'pic.png'), PNG_BYTES);
        const outside = path.join(parentDir, 'outside');
        await fs.mkdir(outside);
        await fs.writeFile(path.join(outside, 'secret.txt'), 'secret');
      },
      seed: (workspace) => [
        { sessionId: randomUUID(), summary: 'Files', cwd: workspace, lastModified: 10 },
      ],
    });

    const tree = await h.app.inject({
      method: 'GET',
      url: queryUrl('/api/fs/tree', { root: h.workspace }),
    });
    expect(tree.statusCode).toBe(200);
    const treePayload = tree.json() as TreeResponse;
    const names = treePayload.entries.map((entry) => entry.name);
    expect(names).not.toContain('node_modules');
    expect(names).toContain('notes.ts');
    expect(names).toContain('pic.png');

    const preview = await h.app.inject({
      method: 'GET',
      url: queryUrl('/api/fs/file', { root: h.workspace, path: 'notes.ts' }),
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json() as FilePreviewResponse).toMatchObject({
      kind: 'text',
      content: notesContent,
      truncated: false,
      language: 'typescript',
    });

    const traversal = await h.app.inject({
      method: 'GET',
      url: queryUrl('/api/fs/file', { root: h.workspace, path: '../outside/secret.txt' }),
    });
    expect(traversal.statusCode).toBe(403);

    const raw = await h.app.inject({
      method: 'GET',
      url: queryUrl('/api/fs/file', { root: h.workspace, path: 'pic.png', raw: '1' }),
    });
    expect(raw.statusCode).toBe(200);
    expect(raw.headers['content-type']).toBe('image/png');
    expect(raw.rawPayload.equals(PNG_BYTES)).toBe(true);
  });

  it('scenario 8: refresh_sessions from B updates only B personalized list', async () => {
    const interactiveId = randomUUID();
    const internalId = randomUUID();
    const archivedId = randomUUID();
    const h = await createHarness({
      seed: (workspace) => [
        { sessionId: interactiveId, summary: 'Interactive', cwd: workspace, lastModified: 30 },
        {
          sessionId: internalId,
          summary: 'Internal',
          cwd: workspace,
          lastModified: 20,
          programmatic: true,
        },
        {
          sessionId: archivedId,
          summary: 'Archived',
          cwd: workspace,
          lastModified: 10,
          archived: true,
        },
      ] as SeedSession[],
    });
    const a = await connect(h.context);
    const b = await connect(h.context);
    const aEventsBefore = a.events.length;

    await send(h.context, b, {
      type: 'refresh_sessions',
      scope: 'all',
      includeArchived: true,
    });

    expect(a.events).toHaveLength(aEventsBefore);
    const bUpdates = eventsOf<SessionsUpdatedEvent>(b.events, 'sessions_updated');
    expect(bUpdates).toHaveLength(1);
    expect(bUpdates[0]!.sessions.map((session) => session.sessionId).sort()).toEqual(
      [interactiveId, internalId, archivedId].sort(),
    );
  });

  it('scenario 9: history paginates with the latest 200 normalized items by default', async () => {
    const sessionId = randomUUID();
    const h = await createHarness({
      seed: (workspace) => [
        { sessionId, summary: 'History', cwd: workspace, lastModified: 10 },
      ],
    });
    const total = 250;
    h.sdk.messages[sessionId] = Array.from({ length: total }, (_, index) =>
      historyMessage(sessionId, `u-${index}`, `message ${index}`),
    );

    const res = await h.app.inject({
      method: 'GET',
      url: `/api/sessions/${sessionId}/messages`,
    });
    expect(res.statusCode).toBe(200);
    const page = res.json() as HistoryPage;
    expect(page.total).toBe(total);
    expect(page.offset).toBe(total - HISTORY_PAGE_SIZE);
    expect(page.hasMore).toBe(true);
    expect(page.items).toHaveLength(HISTORY_PAGE_SIZE);
    expect(page.items[0]).toEqual({ kind: 'user', id: 'u-50', text: 'message 50' });
    expect(page.items[HISTORY_PAGE_SIZE - 1]).toEqual({
      kind: 'user',
      id: 'u-249',
      text: 'message 249',
    });
  });
});

interface UpgradeProbeResult {
  opened: boolean;
  bootstrapReceived: boolean;
}

/** 真实 WS 握手探针：记录是否完成升级以及是否收到自动 bootstrap。 */
function probeUpgrade(
  url: string,
  headers: Record<string, string> | undefined,
  timeoutMs = 4000,
): Promise<UpgradeProbeResult> {
  return new Promise((resolve) => {
    let opened = false;
    let bootstrapReceived = false;
    let settled = false;
    const ws = new WebSocket(url, headers === undefined ? undefined : { headers });
    const timer = setTimeout(() => finish(), timeoutMs);
    function finish(): void {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      ws.removeAllListeners();
      ws.terminate();
      resolve({ opened, bootstrapReceived });
    }
    ws.on('open', () => {
      opened = true;
    });
    ws.on('message', (data) => {
      if (String(data).includes('"type":"bootstrap"')) {
        bootstrapReceived = true;
        finish();
      }
    });
    ws.on('error', () => finish());
    ws.on('close', () => finish());
  });
}

/** 手工构造的 HTTP/1.1 升级请求（可指定 Host 头）；返回服务端是否完成 101 升级。 */
function rawUpgradeAccepted(port: number, hostHeader: string): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => finish(false), 4000);
    function finish(value: boolean): void {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(value);
    }
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: '/ws',
      headers: {
        Host: hostHeader,
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
      },
    });
    req.on('upgrade', (_res, socket) => {
      finish(true);
      socket.destroy();
    });
    req.on('response', (res) => {
      finish(false);
      res.destroy();
    });
    req.on('error', () => finish(false));
    req.end();
  });
}

async function listenPort(harness: IntegrationHarness): Promise<number> {
  await harness.app.listen({ port: 0, host: '127.0.0.1' });
  const address = harness.app.server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('监听地址未就绪');
  }
  return address.port;
}

describe('WS upgrade Host/Origin 校验（真实套接字）', () => {
  it('放行回环 Origin（dev/app）与无 Origin 的客户端并下发 bootstrap，拒绝外部 Origin', async () => {
    const h = await createHarness();
    const url = `ws://127.0.0.1:${await listenPort(h)}/ws`;

    const devOrigin = await probeUpgrade(url, { origin: 'http://localhost:5173' });
    expect(devOrigin).toEqual({ opened: true, bootstrapReceived: true });

    const appOrigin = await probeUpgrade(url, { origin: 'http://127.0.0.1:3000' });
    expect(appOrigin).toEqual({ opened: true, bootstrapReceived: true });

    const noOrigin = await probeUpgrade(url, undefined);
    expect(noOrigin).toEqual({ opened: true, bootstrapReceived: true });

    const evilOrigin = await probeUpgrade(url, { origin: 'http://evil.example.com' });
    expect(evilOrigin).toEqual({ opened: false, bootstrapReceived: false });
  });

  it('拒绝非回环 Host 的升级请求（DNS 重绑定），回环 Host 正常完成升级', async () => {
    const h = await createHarness();
    const port = await listenPort(h);

    expect(await rawUpgradeAccepted(port, 'evil.example.com')).toBe(false);
    expect(await rawUpgradeAccepted(port, '127.0.0.1')).toBe(true);
    expect(await rawUpgradeAccepted(port, 'localhost:3000')).toBe(true);
  });
});
