import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SDKMessage, SDKSessionInfo } from '@anthropic-ai/claude-agent-sdk';
import type { ClientMessage, ServerEvent } from '../../shared/types';
import { buildBootstrap } from '../../server/bootstrap';
import { PermissionBroker } from '../../server/permissions';
import { RuntimeManager } from '../../server/runtime/manager';
import type { RuntimeQueryHandle, RuntimeQueryInput } from '../../server/sdk/adapter';
import { SessionCatalog } from '../../server/session-catalog';
import { StateStore } from '../../server/state-store';
import { WsHub } from '../../server/ws-hub';
import { FakeSdkAdapter } from '../helpers/fake-sdk';

type SeedSession = SDKSessionInfo & { programmatic?: boolean };
type BootstrapEvent = Extract<ServerEvent, { type: 'bootstrap' }>;
type SessionStateEvent = Extract<ServerEvent, { type: 'session_state' }>;
type SessionsUpdatedEvent = Extract<ServerEvent, { type: 'sessions_updated' }>;
type ErrorEvent = Extract<ServerEvent, { type: 'error' }>;
type PermissionRequestEvent = Extract<ServerEvent, { type: 'permission_request' }>;
type QuestionRequestEvent = Extract<ServerEvent, { type: 'question_request' }>;
type PermissionResolvedEvent = Extract<ServerEvent, { type: 'permission_resolved' }>;
type CommandsUpdatedEvent = Extract<ServerEvent, { type: 'commands_updated' }>;

const KNOWN_UUID = '11111111-2222-4333-8444-555555555555';
const HANDOFF_BLOCKED_MESSAGE = '会话正在运行或等待审批，先在网页处理后再交接。';

const ASK_QUESTIONS_INPUT: Record<string, unknown> = {
  questions: [
    {
      question: 'Which database?',
      header: 'Database',
      options: [
        { label: 'Postgres', description: 'Relational' },
        { label: 'SQLite', description: 'Embedded' },
      ],
      multiSelect: false,
    },
  ],
};

class RecordingSdk extends FakeSdkAdapter {
  readonly inputs: RuntimeQueryInput[] = [];
  readonly listCalls: Array<{ includeProgrammatic?: boolean } | undefined> = [];

  override startQuery(input: RuntimeQueryInput): RuntimeQueryHandle {
    this.inputs.push(input);
    return super.startQuery(input);
  }

  override async listSessions(opts?: { includeProgrammatic?: boolean }): Promise<SDKSessionInfo[]> {
    this.listCalls.push(opts);
    return super.listSessions(opts);
  }
}

const managers: RuntimeManager[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  for (const manager of managers.splice(0)) {
    await manager.shutdown().catch(() => undefined);
  }
  vi.restoreAllMocks();
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

function seedSdk(): RecordingSdk {
  const sdk = new RecordingSdk();
  sdk.sessions = [
    { sessionId: 'ext1', summary: 'Ext summary', cwd: 'C:/proj/a', lastModified: 30 },
    {
      sessionId: 'int1',
      summary: 'Internal summary',
      cwd: 'C:/proj/b',
      lastModified: 20,
      programmatic: true,
    },
    {
      sessionId: 'arch1',
      summary: 'Archived summary',
      cwd: 'C:/proj/a',
      lastModified: 15,
      archived: true,
    },
    { sessionId: KNOWN_UUID, summary: 'Known UUID', cwd: 'C:/proj/a', lastModified: 25 },
  ] as SeedSession[];
  return sdk;
}

async function createState(): Promise<StateStore> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lcw-hub-state-'));
  tempDirs.push(dir);
  const store = new StateStore(path.join(dir, 'state.json'));
  await store.load();
  return store;
}

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lcw-hub-cwd-'));
  tempDirs.push(dir);
  return dir;
}

interface HubHarness {
  hub: WsHub;
  sdk: RecordingSdk;
  state: StateStore;
  catalog: SessionCatalog;
  manager: RuntimeManager;
  broker: PermissionBroker;
}

async function createHubHarness(): Promise<HubHarness> {
  const sdk = seedSdk();
  const state = await createState();
  const emitter: { hub: WsHub | null } = { hub: null };
  const broker = new PermissionBroker({
    emit: (event) => {
      emitter.hub?.broadcast(event);
    },
    now: () => 1_000,
  });
  const manager = new RuntimeManager(
    {
      sdk,
      state,
      permissions: broker,
      emit: (event) => {
        emitter.hub?.broadcast(event);
      },
    },
    { sweepIntervalMs: 0 },
  );
  managers.push(manager);
  const catalog = new SessionCatalog({
    sdk,
    state,
    runtimeSessions: () => manager.listRuntimeSessions(),
  });
  await catalog.refresh();
  const hub = new WsHub({
    catalog,
    manager,
    permissions: broker,
    buildBootstrap: (params) =>
      buildBootstrap(
        { catalog, manager, permissions: broker, getCliVersion: async () => null },
        params,
      ),
  });
  emitter.hub = hub;
  return { hub, sdk, state, catalog, manager, broker };
}

interface TestClient {
  id: string;
  events: ServerEvent[];
}

async function connect(hub: WsHub): Promise<TestClient> {
  const events: ServerEvent[] = [];
  const id = await hub.addClient((event) => {
    events.push(event);
  });
  return { id, events };
}

function eventsOf<T extends ServerEvent>(events: ServerEvent[], type: T['type']): T[] {
  return events.filter((event): event is T => event.type === type);
}

async function settleUntil(predicate: () => boolean, maxTicks = 400): Promise<void> {
  for (let i = 0; i < maxTicks; i += 1) {
    if (predicate()) {
      return;
    }
    await Promise.resolve();
  }
  throw new Error('settleUntil timed out');
}

function resultMessage(sessionId: string, uuid: string): SDKMessage {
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

function askHandle(): { requestId: string; toolUseID: string; signal: AbortSignal } {
  return { requestId: 'req-1', toolUseID: 'tu-1', signal: new AbortController().signal };
}

function askQuestionHandle(): { requestId: string; toolUseID: string; signal: AbortSignal } {
  return { requestId: 'q-1', toolUseID: 'tu-q', signal: new AbortController().signal };
}

async function sendRaw(hub: WsHub, client: TestClient, message: unknown): Promise<void> {
  await hub.handleMessage(client.id, message as ClientMessage);
}

describe('WsHub', () => {
  it('addClient sends one bootstrap and keeps the manager client count in sync', async () => {
    const h = await createHubHarness();
    const spy = vi.spyOn(h.manager, 'setClientCount');
    const client = await connect(h.hub);

    const bootstrapEvents = eventsOf<BootstrapEvent>(client.events, 'bootstrap');
    expect(bootstrapEvents).toHaveLength(1);
    const payload = bootstrapEvents[0]!.payload;
    expect(payload.sessions.some((session) => session.sessionId === 'ext1')).toBe(true);
    expect(payload.sessions.some((session) => session.sessionId === 'int1')).toBe(false);
    expect(payload.sessions.some((session) => session.sessionId === 'arch1')).toBe(false);
    expect(payload.allowedRoots).toContain('C:/proj/a');
    expect(h.hub.getClientCount()).toBe(1);
    expect(spy).toHaveBeenLastCalledWith(1);

    h.hub.removeClient(client.id);
    expect(h.hub.getClientCount()).toBe(0);
    expect(spy).toHaveBeenLastCalledWith(0);
  });

  it('broadcastSessions personalizes scope and archived per client', async () => {
    const h = await createHubHarness();
    const a = await connect(h.hub);
    const b = await connect(h.hub);

    await h.hub.handleMessage(b.id, {
      type: 'refresh_sessions',
      scope: 'all',
      includeArchived: true,
    });
    h.hub.broadcastSessions();

    const aUpdates = eventsOf<SessionsUpdatedEvent>(a.events, 'sessions_updated');
    expect(aUpdates).toHaveLength(1);
    const aIds = aUpdates[0]!.sessions.map((session) => session.sessionId);
    expect(aIds).toContain('ext1');
    expect(aIds).not.toContain('int1');
    expect(aIds).not.toContain('arch1');

    const bUpdates = eventsOf<SessionsUpdatedEvent>(b.events, 'sessions_updated');
    expect(bUpdates.length).toBeGreaterThanOrEqual(2);
    const bIds = bUpdates.at(-1)!.sessions.map((session) => session.sessionId);
    expect(bIds).toContain('int1');
    expect(bIds).toContain('arch1');
  });

  it('create_session starts a runtime, broadcasts session_state, and publishes the synthesized session', async () => {
    const h = await createHubHarness();
    const a = await connect(h.hub);
    const b = await connect(h.hub);
    const cwd = await makeTempDir();
    const sessionId = randomUUID();
    const clientMessageId = randomUUID();

    await h.hub.handleMessage(a.id, {
      type: 'create_session',
      sessionId,
      cwd,
      prompt: 'Fix login bug',
      clientMessageId,
      model: 'sonnet',
      permissionMode: 'plan',
    });

    expect(h.sdk.inputs).toHaveLength(1);
    const options = h.sdk.inputs[0]!.options;
    expect(options.cwd).toBe(cwd);
    expect(options.sessionId).toBe(sessionId);
    expect(options.model).toBe('sonnet');
    expect(options.permissionMode).toBe('plan');
    expect(h.manager.getInfo(sessionId)).toMatchObject({
      status: 'running',
      runtimeActive: true,
    });
    expect(h.state.isWebSession(sessionId)).toBe(true);

    for (const viewer of [a, b]) {
      const states = eventsOf<SessionStateEvent>(viewer.events, 'session_state').filter(
        (event) => event.sessionId === sessionId,
      );
      expect(states.length).toBeGreaterThan(0);
      expect(states.at(-1)).toMatchObject({
        status: 'running',
        runtimeActive: true,
        model: 'sonnet',
        permissionMode: 'plan',
      });
    }

    const updates = eventsOf<SessionsUpdatedEvent>(a.events, 'sessions_updated');
    expect(updates.length).toBeGreaterThan(0);
    const synthesized = updates
      .at(-1)!
      .sessions.find((session) => session.sessionId === sessionId);
    expect(synthesized).toMatchObject({
      sessionId,
      title: 'Fix login bug',
      cwd,
      source: 'web',
      status: 'running',
      runtimeActive: true,
      model: 'sonnet',
      permissionMode: 'plan',
    });
  });

  it('rejects occupied ids and structurally invalid messages with targeted bad_request errors', async () => {
    const h = await createHubHarness();
    const a = await connect(h.hub);
    const b = await connect(h.hub);
    const cwd = await makeTempDir();
    const sessionId = randomUUID();
    await h.hub.handleMessage(a.id, {
      type: 'create_session',
      sessionId,
      cwd,
      prompt: 'first',
      clientMessageId: randomUUID(),
    });
    const bEventsBefore = b.events.length;

    const invalidMessages: unknown[] = [
      { type: 'create_session', sessionId, cwd, prompt: 'dup', clientMessageId: randomUUID() },
      {
        type: 'create_session',
        sessionId: KNOWN_UUID,
        cwd,
        prompt: 'known',
        clientMessageId: randomUUID(),
      },
      {
        type: 'create_session',
        sessionId: 'not-a-uuid',
        cwd,
        prompt: 'bad id',
        clientMessageId: randomUUID(),
      },
      {
        type: 'create_session',
        sessionId: randomUUID(),
        cwd,
        prompt: '   ',
        clientMessageId: randomUUID(),
      },
      {
        type: 'create_session',
        sessionId: randomUUID(),
        cwd: 'relative/dir',
        prompt: 'relative cwd',
        clientMessageId: randomUUID(),
      },
      {
        type: 'create_session',
        sessionId: randomUUID(),
        cwd: path.join(os.tmpdir(), `lcw-missing-${randomUUID()}`),
        prompt: 'missing cwd',
        clientMessageId: randomUUID(),
      },
      {
        type: 'create_session',
        sessionId: randomUUID(),
        cwd,
        prompt: 'bad mode',
        clientMessageId: randomUUID(),
        permissionMode: 'bogus',
      },
      { type: 'refresh_sessions', scope: 'bogus', includeArchived: false },
      { type: 'set_permission_mode', sessionId, mode: 'bogus' },
      { type: 'set_model', sessionId, model: 123 },
      { type: 'surprise' },
      { type: 'subscribe', sessionId: 42 },
    ];
    for (const message of invalidMessages) {
      await sendRaw(h.hub, a, message);
    }

    const errors = eventsOf<ErrorEvent>(a.events, 'error');
    expect(errors).toHaveLength(invalidMessages.length);
    expect(errors.every((event) => event.code === 'bad_request')).toBe(true);
    expect(b.events).toHaveLength(bEventsBefore);
    expect(h.sdk.inputs).toHaveLength(1);
    expect(h.manager.getInfo(sessionId)?.status).toBe('running');
  });

  it('prompt reuses the catalog cwd and reports unknown sessions', async () => {
    const h = await createHubHarness();
    const client = await connect(h.hub);

    await h.hub.handleMessage(client.id, {
      type: 'prompt',
      sessionId: 'ext1',
      text: 'hello',
      clientMessageId: 'cm-1',
    });

    await settleUntil(
      () => h.sdk.queries.length === 1 && h.sdk.queries[0]!.receivedPrompts.length >= 1,
    );
    const options = h.sdk.inputs[0]!.options;
    expect(options.cwd).toBe('C:/proj/a');
    expect(options.resume).toBe('ext1');
    expect(h.sdk.queries[0]!.receivedPrompts[0]).toEqual({
      type: 'user',
      uuid: 'cm-1',
      message: { role: 'user', content: 'hello' },
      parent_tool_use_id: null,
    });
    expect(h.state.isWebSession('ext1')).toBe(true);

    const updates = eventsOf<SessionsUpdatedEvent>(client.events, 'sessions_updated').at(-1)!;
    expect(updates.sessions.find((session) => session.sessionId === 'ext1')).toMatchObject({
      source: 'web',
      status: 'running',
      runtimeActive: true,
    });

    const unknownId = randomUUID();
    await h.hub.handleMessage(client.id, {
      type: 'prompt',
      sessionId: unknownId,
      text: 'nope',
      clientMessageId: randomUUID(),
    });
    const errors = eventsOf<ErrorEvent>(client.events, 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ sessionId: unknownId, code: 'unknown_session' });
  });

  it('subscribe replays the runtime state and pending cards only for its session and client', async () => {
    const h = await createHubHarness();
    const a = await connect(h.hub);
    const cwd = await makeTempDir();
    const sessionId = randomUUID();
    await h.hub.handleMessage(a.id, {
      type: 'create_session',
      sessionId,
      cwd,
      prompt: 'work',
      clientMessageId: randomUUID(),
    });
    const handle = h.sdk.queries[0]!;
    const permissionPromise = handle.requestPermission(
      'Bash',
      { command: 'npm test' },
      askHandle(),
    );
    const questionPromise = handle.requestPermission(
      'AskUserQuestion',
      ASK_QUESTIONS_INPUT,
      askQuestionHandle(),
    );
    await settleUntil(() => h.manager.getInfo(sessionId)?.status === 'waiting_permission');
    const otherPending = h.broker.handleToolPermission({
      sessionId: 'int1',
      toolName: 'Bash',
      input: { command: 'pwd' },
      requestId: 'req-other',
      toolUseId: 'tu-other',
      signal: new AbortController().signal,
    });

    const b = await connect(h.hub);
    const aEventsBefore = a.events.length;
    await h.hub.handleMessage(b.id, { type: 'subscribe', sessionId });

    expect(a.events).toHaveLength(aEventsBefore);
    const bPermissionEvents = eventsOf<PermissionRequestEvent>(b.events, 'permission_request');
    expect(bPermissionEvents.map((event) => event.request.requestId)).toEqual(['req-1']);
    const bQuestionEvents = eventsOf<QuestionRequestEvent>(b.events, 'question_request');
    expect(bQuestionEvents.map((event) => event.request.requestId)).toEqual(['q-1']);
    const bStates = eventsOf<SessionStateEvent>(b.events, 'session_state').filter(
      (event) => event.sessionId === sessionId,
    );
    expect(bStates).toHaveLength(1);
    expect(bStates[0]).toMatchObject({ status: 'waiting_permission', runtimeActive: true });

    // The bootstrap snapshot also brings the pending cards back on reconnect.
    const bootstrap = eventsOf<BootstrapEvent>(b.events, 'bootstrap')[0]!.payload;
    expect(bootstrap.pendingPermissions.map((request) => request.requestId)).toEqual([
      'req-1',
      'req-other',
    ]);
    expect(bootstrap.pendingQuestions.map((request) => request.requestId)).toEqual(['q-1']);

    h.broker.resolvePermission({
      sessionId,
      requestId: 'req-1',
      decision: { decision: 'allow' },
    });
    h.broker.resolveQuestion({
      sessionId,
      requestId: 'q-1',
      answers: { 'Which database?': 'Postgres' },
    });
    h.broker.cancelForSession('int1');
    await Promise.all([permissionPromise, questionPromise, otherPending]);
  });

  it('subscribe replays cached commands from session cache, then cwd fallback cache', async () => {
    const h = await createHubHarness();
    const a = await connect(h.hub);
    const cwd = await makeTempDir();
    const sessionA = randomUUID();
    const sessionB = randomUUID();
    await h.hub.handleMessage(a.id, {
      type: 'create_session',
      sessionId: sessionA,
      cwd,
      prompt: 'work',
      clientMessageId: randomUUID(),
    });
    h.sdk.queries[0]!.pushMessage({
      type: 'system',
      subtype: 'commands_changed',
      commands: [{ name: 'review', description: 'Review code', argumentHint: '' }],
      uuid: 'cc-1',
      session_id: sessionA,
    } as unknown as SDKMessage);
    await settleUntil(() => h.manager.getCommands(sessionA) !== undefined);

    const b = await connect(h.hub);
    await h.hub.handleMessage(b.id, { type: 'subscribe', sessionId: sessionA });
    expect(eventsOf<CommandsUpdatedEvent>(b.events, 'commands_updated')).toContainEqual({
      type: 'commands_updated',
      sessionId: sessionA,
      commands: [{ name: 'review', description: 'Review code' }],
    });

    await h.hub.handleMessage(a.id, {
      type: 'create_session',
      sessionId: sessionB,
      cwd,
      prompt: 'other work',
      clientMessageId: randomUUID(),
    });
    const c = await connect(h.hub);
    await h.hub.handleMessage(c.id, { type: 'subscribe', sessionId: sessionB });
    expect(eventsOf<CommandsUpdatedEvent>(c.events, 'commands_updated')).toContainEqual({
      type: 'commands_updated',
      sessionId: sessionB,
      commands: [{ name: 'review', description: 'Review code' }],
    });
  });

  it('permission_response resolves once, broadcasts permission_resolved, and ignores a late response', async () => {
    const h = await createHubHarness();
    const a = await connect(h.hub);
    const b = await connect(h.hub);
    const cwd = await makeTempDir();
    const sessionId = randomUUID();
    await h.hub.handleMessage(a.id, {
      type: 'create_session',
      sessionId,
      cwd,
      prompt: 'work',
      clientMessageId: randomUUID(),
    });
    const handle = h.sdk.queries[0]!;
    const pending = handle.requestPermission('Bash', { command: 'npm test' }, askHandle());
    await settleUntil(() => h.manager.getInfo(sessionId)?.status === 'waiting_permission');
    expect(eventsOf<PermissionRequestEvent>(b.events, 'permission_request')).toHaveLength(1);

    await h.hub.handleMessage(a.id, {
      type: 'permission_response',
      sessionId,
      requestId: 'req-1',
      decision: { decision: 'allow' },
    });
    await expect(pending).resolves.toEqual({ behavior: 'allow' });

    const resolvedA = eventsOf<PermissionResolvedEvent>(a.events, 'permission_resolved');
    expect(resolvedA).toEqual([
      { type: 'permission_resolved', sessionId, requestId: 'req-1', outcome: 'allow' },
    ]);
    expect(eventsOf<PermissionResolvedEvent>(b.events, 'permission_resolved')).toEqual(resolvedA);

    await h.hub.handleMessage(b.id, {
      type: 'permission_response',
      sessionId,
      requestId: 'req-1',
      decision: { decision: 'deny', message: 'late' },
    });
    expect(eventsOf<PermissionResolvedEvent>(a.events, 'permission_resolved')).toHaveLength(1);
    expect(eventsOf<PermissionResolvedEvent>(b.events, 'permission_resolved')).toHaveLength(1);
    expect(eventsOf<ErrorEvent>(b.events, 'error')).toHaveLength(0);
    expect(h.broker.getPendingPermissions()).toEqual([]);
  });

  it('question_answer resolves the broker with answers only and broadcasts permission_resolved', async () => {
    const h = await createHubHarness();
    const a = await connect(h.hub);
    const b = await connect(h.hub);
    const cwd = await makeTempDir();
    const sessionId = randomUUID();
    await h.hub.handleMessage(a.id, {
      type: 'create_session',
      sessionId,
      cwd,
      prompt: 'work',
      clientMessageId: randomUUID(),
    });
    const handle = h.sdk.queries[0]!;
    const pending = handle.requestPermission('AskUserQuestion', ASK_QUESTIONS_INPUT, askQuestionHandle());
    await settleUntil(() => h.manager.getInfo(sessionId)?.status === 'waiting_permission');
    expect(eventsOf<QuestionRequestEvent>(b.events, 'question_request')).toHaveLength(1);

    await h.hub.handleMessage(a.id, {
      type: 'question_answer',
      sessionId,
      requestId: 'q-1',
      answers: { 'Which database?': 'Postgres' },
    });
    await expect(pending).resolves.toEqual({
      behavior: 'allow',
      updatedInput: {
        questions: ASK_QUESTIONS_INPUT.questions,
        answers: { 'Which database?': 'Postgres' },
      },
    });

    const resolvedA = eventsOf<PermissionResolvedEvent>(a.events, 'permission_resolved');
    expect(resolvedA).toEqual([
      { type: 'permission_resolved', sessionId, requestId: 'q-1', outcome: 'allow' },
    ]);
    expect(eventsOf<PermissionResolvedEvent>(b.events, 'permission_resolved')).toEqual(resolvedA);

    await h.hub.handleMessage(b.id, {
      type: 'question_answer',
      sessionId,
      requestId: 'q-1',
      answers: { 'Which database?': 'SQLite' },
    });
    expect(eventsOf<PermissionResolvedEvent>(a.events, 'permission_resolved')).toHaveLength(1);
    expect(eventsOf<PermissionResolvedEvent>(b.events, 'permission_resolved')).toHaveLength(1);
    expect(eventsOf<ErrorEvent>(b.events, 'error')).toHaveLength(0);
    expect(h.broker.getPendingQuestions()).toEqual([]);
  });

  it('release_session refuses busy runtimes and releases idle ones through manager state', async () => {
    const h = await createHubHarness();
    const a = await connect(h.hub);
    const b = await connect(h.hub);

    await h.hub.handleMessage(a.id, { type: 'release_session', sessionId: randomUUID() });
    await h.hub.handleMessage(a.id, { type: 'interrupt', sessionId: randomUUID() });
    expect(eventsOf<ErrorEvent>(a.events, 'error')).toHaveLength(0);

    const cwd = await makeTempDir();
    const sessionId = randomUUID();
    await h.hub.handleMessage(a.id, {
      type: 'create_session',
      sessionId,
      cwd,
      prompt: 'long work',
      clientMessageId: randomUUID(),
    });
    const handle = h.sdk.queries[0]!;
    const bEventsBefore = b.events.length;

    await h.hub.handleMessage(a.id, { type: 'release_session', sessionId });
    const busyErrors = eventsOf<ErrorEvent>(a.events, 'error');
    expect(busyErrors.at(-1)).toEqual({
      type: 'error',
      sessionId,
      message: HANDOFF_BLOCKED_MESSAGE,
      code: 'handoff_blocked',
    });
    expect(b.events).toHaveLength(bEventsBefore);
    expect(h.manager.getInfo(sessionId)?.status).toBe('running');

    handle.pushMessage(resultMessage(sessionId, 'r-1'));
    await settleUntil(() => h.manager.getInfo(sessionId)?.status === 'idle');

    await h.hub.handleMessage(a.id, { type: 'release_session', sessionId });
    await settleUntil(() => h.manager.getInfo(sessionId) === null);
    const releasedStates = eventsOf<SessionStateEvent>(a.events, 'session_state').filter(
      (event) => event.sessionId === sessionId,
    );
    expect(releasedStates.at(-1)).toMatchObject({
      status: 'idle',
      runtimeActive: false,
      queuedCount: 0,
    });
  });

  it('refresh_sessions refreshes the catalog and updates only the requesting client', async () => {
    const h = await createHubHarness();
    const a = await connect(h.hub);
    const b = await connect(h.hub);
    const listCallsBefore = h.sdk.listCalls.length;
    const bEventsBefore = b.events.length;

    await h.hub.handleMessage(a.id, {
      type: 'refresh_sessions',
      scope: 'all',
      includeArchived: true,
    });

    expect(h.sdk.listCalls.length).toBe(listCallsBefore + 2);
    const aUpdates = eventsOf<SessionsUpdatedEvent>(a.events, 'sessions_updated');
    expect(aUpdates).toHaveLength(1);
    const aIds = aUpdates[0]!.sessions.map((session) => session.sessionId);
    expect(aIds).toContain('int1');
    expect(aIds).toContain('arch1');
    expect(b.events).toHaveLength(bEventsBefore);
  });

  it('a throwing client send does not break broadcasts to other clients', async () => {
    const h = await createHubHarness();
    const badId = await h.hub.addClient(() => {
      throw new Error('boom');
    });
    const good = await connect(h.hub);

    expect(() =>
      h.hub.broadcast({
        type: 'permission_resolved',
        sessionId: 'ext1',
        requestId: 'req-x',
        outcome: 'allow',
      }),
    ).not.toThrow();
    expect(eventsOf<PermissionResolvedEvent>(good.events, 'permission_resolved')).toHaveLength(1);
    expect(h.hub.getClientCount()).toBe(2);

    h.hub.removeClient(badId);
    expect(h.hub.getClientCount()).toBe(1);
  });
});
