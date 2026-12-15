import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PermissionResult, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { ServerEvent } from '../../shared/types';
import type { RuntimeQueryHandle, RuntimeQueryInput } from '../../server/sdk/adapter';
import type { PermissionsPort, ToolPermissionParams } from '../../server/runtime/runtime';
import { RuntimeManager } from '../../server/runtime/manager';
import { StateStore } from '../../server/state-store';
import { FakeSdkAdapter, type FakeQueryHandle } from '../helpers/fake-sdk';

class RecordingSdkAdapter extends FakeSdkAdapter {
  readonly inputs: RuntimeQueryInput[] = [];

  override startQuery(input: RuntimeQueryInput): RuntimeQueryHandle {
    this.inputs.push(input);
    return super.startQuery(input);
  }
}

class ThrowingSdkAdapter extends RecordingSdkAdapter {
  override startQuery(): RuntimeQueryHandle {
    throw new Error('spawn ENOENT');
  }
}

class FakePermissions implements PermissionsPort {
  readonly calls: ToolPermissionParams[] = [];
  readonly cancelledSessions: string[] = [];
  private readonly resolvers: Array<(value: PermissionResult | null) => void> = [];

  handleToolPermission(params: ToolPermissionParams): Promise<PermissionResult | null> {
    this.calls.push(params);
    return new Promise((resolve) => {
      this.resolvers.push(resolve);
    });
  }

  cancelForSession(sessionId: string): void {
    this.cancelledSessions.push(sessionId);
  }

  resolveNext(value: PermissionResult | null): void {
    const resolve = this.resolvers.shift();
    if (resolve === undefined) {
      throw new Error('no pending permission');
    }
    resolve(value);
  }
}

type SessionStateEvent = Extract<ServerEvent, { type: 'session_state' }>;
type ErrorEvent = Extract<ServerEvent, { type: 'error' }>;

const tempDirs: string[] = [];
const managers: RuntimeManager[] = [];

async function createState(): Promise<StateStore> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lcw-manager-'));
  tempDirs.push(dir);
  const store = new StateStore(path.join(dir, 'state.json'));
  await store.load();
  return store;
}

afterEach(async () => {
  const active = managers.splice(0);
  for (const manager of active) {
    await manager.shutdown().catch(() => undefined);
  }
  vi.restoreAllMocks();
  vi.useRealTimers();
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

interface Harness {
  manager: RuntimeManager;
  sdk: RecordingSdkAdapter;
  state: StateStore;
  permissions: FakePermissions;
  events: ServerEvent[];
}

interface HarnessOptions {
  sdk?: RecordingSdkAdapter;
  state?: StateStore;
  now?: () => number;
  managerOptions?: {
    idleReleaseMs?: number;
    warmLimit?: number;
    noClientReleaseMs?: number;
    sweepIntervalMs?: number;
  };
}

async function createHarness(options: HarnessOptions = {}): Promise<Harness> {
  const sdk = options.sdk ?? new RecordingSdkAdapter();
  const state = options.state ?? (await createState());
  const permissions = new FakePermissions();
  const events: ServerEvent[] = [];
  const deps = {
    sdk,
    state,
    permissions,
    emit: (event: ServerEvent) => {
      events.push(event);
    },
    ...(options.now !== undefined ? { now: options.now } : {}),
  };
  const manager = new RuntimeManager(deps, options.managerOptions);
  managers.push(manager);
  return { manager, sdk, state, permissions, events };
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

async function waitForQuery(
  sdk: RecordingSdkAdapter,
  index: number,
  promptCount = 1,
): Promise<FakeQueryHandle> {
  const handle = sdk.queries[index];
  if (handle === undefined) {
    await settleUntil(() => sdk.queries[index] !== undefined);
  }
  const resolved = sdk.queries[index];
  if (resolved === undefined) {
    throw new Error(`query ${index} was not started`);
  }
  await settleUntil(() => resolved.receivedPrompts.length >= promptCount);
  return resolved;
}

function expectedPrompt(text: string, clientMessageId: string): unknown {
  return {
    type: 'user',
    uuid: clientMessageId,
    message: { role: 'user', content: text },
    parent_tool_use_id: null,
  };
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

function errorResultMessage(sessionId: string, uuid: string, errors: string[] = ['boom']): SDKMessage {
  return {
    type: 'result',
    subtype: 'error_during_execution',
    duration_ms: 1200,
    total_cost_usd: 0.05,
    num_turns: 1,
    is_error: true,
    errors,
    uuid,
    session_id: sessionId,
  } as unknown as SDKMessage;
}

function sessionStates(events: ServerEvent[], sessionId?: string): SessionStateEvent[] {
  return events.filter(
    (event): event is SessionStateEvent =>
      event.type === 'session_state' &&
      (sessionId === undefined || event.sessionId === sessionId),
  );
}

function errorEvents(events: ServerEvent[], sessionId?: string): ErrorEvent[] {
  return events.filter(
    (event): event is ErrorEvent =>
      event.type === 'error' && (sessionId === undefined || event.sessionId === sessionId),
  );
}

describe('RuntimeManager', () => {
  it('createSession creates a runtime, records the web id, sends the first prompt, emits state, and exposes titleHint', async () => {
    const h = await createHarness();
    const firstLine = `Fix login bug ${'x'.repeat(100)}`;
    const prompt = `${firstLine}\nsecond line`;
    const expectedTitle = firstLine.slice(0, 80);

    await h.manager.createSession({
      sessionId: 'new-1',
      cwd: 'C:/project',
      prompt,
      clientMessageId: 'c-1',
      model: 'sonnet',
      permissionMode: 'plan',
    });

    expect(h.state.isWebSession('new-1')).toBe(true);
    expect(h.state.getPreferences('new-1')).toEqual({ model: 'sonnet', permissionMode: 'plan' });
    expect(h.sdk.queries).toHaveLength(1);
    const query = await waitForQuery(h.sdk, 0, 1);
    expect(query.receivedPrompts).toEqual([expectedPrompt(prompt, 'c-1')]);

    const options = h.sdk.inputs[0]!.options;
    expect(options.cwd).toBe('C:/project');
    expect(options.sessionId).toBe('new-1');
    expect(options.resume).toBeUndefined();
    expect(options.model).toBe('sonnet');
    expect(options.permissionMode).toBe('plan');

    expect(h.events).toContainEqual({
      type: 'user_message',
      sessionId: 'new-1',
      item: { kind: 'user', id: 'c-1', text: prompt },
    });
    const states = sessionStates(h.events, 'new-1');
    expect(states.length).toBeGreaterThan(0);
    expect(states.at(-1)).toMatchObject({
      status: 'running',
      runtimeActive: true,
      model: 'sonnet',
      permissionMode: 'plan',
      queuedCount: 0,
    });

    const runtimeSessions = h.manager.listRuntimeSessions();
    expect(runtimeSessions).toHaveLength(1);
    expect(runtimeSessions[0]).toMatchObject({
      sessionId: 'new-1',
      cwd: 'C:/project',
      status: 'running',
      model: 'sonnet',
      permissionMode: 'plan',
      queuedCount: 0,
      titleHint: expectedTitle,
    });
    expect(runtimeSessions[0]!.titleHint).toHaveLength(80);
    expect(h.manager.getInfo('new-1')).toMatchObject({
      sessionId: 'new-1',
      status: 'running',
      runtimeActive: true,
      model: 'sonnet',
      permissionMode: 'plan',
      titleHint: expectedTitle,
    });
  });

  it('rejects createSession for an id that already has a runtime', async () => {
    const h = await createHarness();
    await h.manager.createSession({
      sessionId: 'dup-1',
      cwd: 'C:/project',
      prompt: 'hi',
      clientMessageId: 'c-1',
    });
    await waitForQuery(h.sdk, 0, 1);

    await expect(
      h.manager.createSession({
        sessionId: 'dup-1',
        cwd: 'C:/project',
        prompt: 'again',
        clientMessageId: 'c-2',
      }),
    ).rejects.toThrow();
    expect(h.sdk.queries).toHaveLength(1);
    expect(h.manager.listRuntimeSessions()).toHaveLength(1);
  });

  it('does not persist bypassPermissions selected at session creation', async () => {
    const h = await createHarness();
    await h.manager.createSession({
      sessionId: 'bypass-new',
      cwd: 'C:/project',
      prompt: 'hi',
      clientMessageId: 'c-1',
      model: 'sonnet',
      permissionMode: 'bypassPermissions',
    });
    await waitForQuery(h.sdk, 0, 1);
    expect(h.sdk.inputs[0]!.options.permissionMode).toBe('bypassPermissions');
    expect(h.state.getPreferences('bypass-new')).toEqual({ model: 'sonnet' });
    expect(h.manager.getInfo('bypass-new')).toMatchObject({
      model: 'sonnet',
      permissionMode: 'bypassPermissions',
    });
  });

  it('sendPrompt reuses one runtime and recreates with resume and persisted preferences after handoff release', async () => {
    const h = await createHarness();
    await h.manager.sendPrompt({
      sessionId: 'sess-r',
      cwd: 'C:/project',
      text: 'first',
      clientMessageId: 'c-1',
    });
    expect(h.state.isWebSession('sess-r')).toBe(true);
    expect(h.sdk.inputs[0]!.options.resume).toBe('sess-r');
    const firstQuery = await waitForQuery(h.sdk, 0, 1);

    await h.manager.sendPrompt({
      sessionId: 'sess-r',
      cwd: 'C:/project',
      text: 'second',
      clientMessageId: 'c-2',
    });
    expect(h.sdk.queries).toHaveLength(1);
    expect(h.manager.getInfo('sess-r')?.queuedCount).toBe(1);
    expect(firstQuery.receivedPrompts).toHaveLength(1);

    firstQuery.pushMessage(resultMessage('sess-r', 'r-1'));
    await settleUntil(() => firstQuery.receivedPrompts.length === 2);
    firstQuery.pushMessage(resultMessage('sess-r', 'r-2'));
    await settleUntil(() => h.manager.getInfo('sess-r')?.status === 'idle');

    await h.manager.setModel('sess-r', 'opus');
    await h.manager.setPermissionMode('sess-r', 'plan');
    expect(await h.manager.releaseForHandoff('sess-r')).toEqual({ ok: true });
    expect(h.manager.getInfo('sess-r')).toBeNull();

    await h.manager.sendPrompt({
      sessionId: 'sess-r',
      cwd: 'C:/project',
      text: 'third',
      clientMessageId: 'c-3',
    });
    expect(h.sdk.queries).toHaveLength(2);
    const secondQuery = await waitForQuery(h.sdk, 1, 1);
    expect(secondQuery.receivedPrompts).toEqual([expectedPrompt('third', 'c-3')]);
    const options = h.sdk.inputs[1]!.options;
    expect(options.resume).toBe('sess-r');
    expect(options.sessionId).toBeUndefined();
    expect('sessionId' in options).toBe(false);
    expect(options.model).toBe('opus');
    expect(options.permissionMode).toBe('plan');
    expect(h.manager.listRuntimeSessions()).toHaveLength(1);
  });

  it('evicts the least recently active idle runtime when over the warm limit', async () => {
    let clock = 1000;
    const h = await createHarness({ now: () => clock });

    for (let i = 0; i < 6; i += 1) {
      clock += 1000;
      await h.manager.createSession({
        sessionId: `idle-${i}`,
        cwd: `C:/p${i}`,
        prompt: `p${i}`,
        clientMessageId: `c-${i}`,
      });
      const handle = await waitForQuery(h.sdk, i, 1);
      clock += 1000;
      handle.pushMessage(resultMessage(`idle-${i}`, `res-${i}`));
      await settleUntil(() => h.manager.getInfo(`idle-${i}`)?.status === 'idle');
    }
    expect(h.manager.listRuntimeSessions()).toHaveLength(6);

    clock += 1000;
    await h.manager.createSession({
      sessionId: 'idle-6',
      cwd: 'C:/p6',
      prompt: 'p6',
      clientMessageId: 'c-6',
    });
    await waitForQuery(h.sdk, 6, 1);

    const ids = h.manager.listRuntimeSessions().map((session) => session.sessionId);
    expect(ids).not.toContain('idle-0');
    expect(ids).toContain('idle-1');
    expect(ids).toContain('idle-6');
    expect(ids).toHaveLength(6);
    expect(h.sdk.queries).toHaveLength(7);
    expect(h.sdk.inputs[0]!.options.abortController.signal.aborted).toBe(true);
    expect(sessionStates(h.events, 'idle-0').at(-1)).toMatchObject({
      status: 'idle',
      runtimeActive: false,
      queuedCount: 0,
    });
  });

  it('does not evict busy runtimes when over the warm limit', async () => {
    const h = await createHarness();
    for (let i = 0; i < 6; i += 1) {
      await h.manager.createSession({
        sessionId: `busy-${i}`,
        cwd: 'C:/busy',
        prompt: `p${i}`,
        clientMessageId: `c-${i}`,
      });
      await waitForQuery(h.sdk, i, 1);
    }
    await h.manager.createSession({
      sessionId: 'busy-6',
      cwd: 'C:/busy',
      prompt: 'p6',
      clientMessageId: 'c-6',
    });
    await waitForQuery(h.sdk, 6, 1);

    const sessions = h.manager.listRuntimeSessions();
    expect(sessions).toHaveLength(7);
    expect(sessions.every((session) => session.status === 'running')).toBe(true);
    expect(sessionStates(h.events).filter((state) => state.runtimeActive === false)).toHaveLength(0);
  });

  it('sweeps idle runtimes at 15 minutes but not at 14 minutes', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const h = await createHarness();

    await h.manager.createSession({
      sessionId: 'sweep-1',
      cwd: 'C:/project',
      prompt: 'hi',
      clientMessageId: 'c-1',
    });
    const query = await waitForQuery(h.sdk, 0, 1);
    query.pushMessage(resultMessage('sweep-1', 'res-1'));
    await settleUntil(() => h.manager.getInfo('sweep-1')?.status === 'idle');

    await vi.advanceTimersByTimeAsync(14 * 60_000);
    expect(h.manager.listRuntimeSessions()).toHaveLength(1);
    expect(h.sdk.inputs[0]!.options.abortController.signal.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(60_000);
    await settleUntil(() => h.manager.listRuntimeSessions().length === 0);
    expect(sessionStates(h.events, 'sweep-1').at(-1)).toMatchObject({
      status: 'idle',
      runtimeActive: false,
    });

    await h.manager.createSession({
      sessionId: 'sweep-2',
      cwd: 'C:/project',
      prompt: 'hi2',
      clientMessageId: 'c-2',
    });
    const secondQuery = await waitForQuery(h.sdk, 1, 1);
    secondQuery.pushMessage(resultMessage('sweep-2', 'res-2'));
    await settleUntil(() => h.manager.getInfo('sweep-2')?.status === 'idle');
    const activityAt = h.manager.getInfo('sweep-2')!.lastActivityAt;

    await h.manager.sweep(activityAt + 14 * 60_000);
    expect(h.manager.listRuntimeSessions()).toHaveLength(1);
    await h.manager.sweep(activityAt + 15 * 60_000);
    expect(h.manager.listRuntimeSessions()).toHaveLength(0);
  });

  it('sweeps an errored runtime after the idle timeout but not before', async () => {
    const h = await createHarness();
    await h.manager.createSession({
      sessionId: 'sweep-err',
      cwd: 'C:/project',
      prompt: 'hi',
      clientMessageId: 'c-1',
    });
    const query = await waitForQuery(h.sdk, 0, 1);
    query.pushMessage(errorResultMessage('sweep-err', 'res-err'));
    await settleUntil(() => h.manager.getInfo('sweep-err')?.status === 'error');
    const activityAt = h.manager.getInfo('sweep-err')!.lastActivityAt;

    await h.manager.sweep(activityAt + 14 * 60_000);
    expect(h.manager.getInfo('sweep-err')).not.toBeNull();

    await h.manager.sweep(activityAt + 15 * 60_000);
    await settleUntil(() => h.manager.getInfo('sweep-err') === null);
    expect(h.manager.listRuntimeSessions()).toHaveLength(0);
    expect(h.sdk.inputs[0]!.options.abortController.signal.aborted).toBe(true);
    expect(sessionStates(h.events, 'sweep-err').at(-1)).toMatchObject({
      status: 'idle',
      runtimeActive: false,
    });
  });

  it('releases an errored runtime with the no-client release', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const h = await createHarness();

    await h.manager.createSession({
      sessionId: 'nc-err',
      cwd: 'C:/project',
      prompt: 'hi',
      clientMessageId: 'c-1',
    });
    const query = await waitForQuery(h.sdk, 0, 1);
    query.pushMessage(errorResultMessage('nc-err', 'res-err'));
    await settleUntil(() => h.manager.getInfo('nc-err')?.status === 'error');

    h.manager.setClientCount(0);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(h.manager.getInfo('nc-err')).not.toBeNull();

    await vi.advanceTimersByTimeAsync(1);
    await settleUntil(() => h.manager.getInfo('nc-err') === null);
    expect(h.manager.listRuntimeSessions()).toHaveLength(0);
    expect(h.sdk.inputs[0]!.options.abortController.signal.aborted).toBe(true);
  });

  it('evicts an errored runtime when enforcing the warm cap', async () => {
    let clock = 1000;
    const h = await createHarness({ now: () => clock });

    clock += 1000;
    await h.manager.createSession({
      sessionId: 'cap-err',
      cwd: 'C:/p0',
      prompt: 'p0',
      clientMessageId: 'c-0',
    });
    const errQuery = await waitForQuery(h.sdk, 0, 1);
    errQuery.pushMessage(errorResultMessage('cap-err', 'res-err'));
    await settleUntil(() => h.manager.getInfo('cap-err')?.status === 'error');

    for (let i = 0; i < 5; i += 1) {
      clock += 1000;
      await h.manager.createSession({
        sessionId: `cap-idle-${i}`,
        cwd: `C:/p${i + 1}`,
        prompt: `p${i + 1}`,
        clientMessageId: `c-${i + 1}`,
      });
      const handle = await waitForQuery(h.sdk, i + 1, 1);
      clock += 1000;
      handle.pushMessage(resultMessage(`cap-idle-${i}`, `res-${i}`));
      await settleUntil(() => h.manager.getInfo(`cap-idle-${i}`)?.status === 'idle');
    }
    expect(h.manager.listRuntimeSessions()).toHaveLength(6);

    clock += 1000;
    await h.manager.createSession({
      sessionId: 'cap-new',
      cwd: 'C:/p6',
      prompt: 'p6',
      clientMessageId: 'c-6',
    });
    await waitForQuery(h.sdk, 6, 1);

    const ids = h.manager.listRuntimeSessions().map((session) => session.sessionId);
    expect(ids).not.toContain('cap-err');
    expect(ids).toContain('cap-idle-0');
    expect(ids).toContain('cap-new');
    expect(ids).toHaveLength(6);
    expect(h.sdk.inputs[0]!.options.abortController.signal.aborted).toBe(true);
    expect(h.sdk.inputs[1]!.options.abortController.signal.aborted).toBe(false);
  });

  it('releases idle runtimes 30s after client count drops to zero while running ones survive', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const h = await createHarness();

    await h.manager.createSession({
      sessionId: 'client-idle',
      cwd: 'C:/project',
      prompt: 'idle',
      clientMessageId: 'c-1',
    });
    const idleQuery = await waitForQuery(h.sdk, 0, 1);
    idleQuery.pushMessage(resultMessage('client-idle', 'res-idle'));
    await settleUntil(() => h.manager.getInfo('client-idle')?.status === 'idle');

    await h.manager.createSession({
      sessionId: 'client-run',
      cwd: 'C:/project',
      prompt: 'run',
      clientMessageId: 'c-2',
    });
    await waitForQuery(h.sdk, 1, 1);

    h.manager.setClientCount(0);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(h.manager.getInfo('client-idle')).not.toBeNull();
    expect(h.manager.getInfo('client-run')).not.toBeNull();

    await vi.advanceTimersByTimeAsync(1);
    await settleUntil(() => h.manager.listRuntimeSessions().length === 1);
    expect(h.manager.listRuntimeSessions().map((session) => session.sessionId)).toEqual([
      'client-run',
    ]);
    expect(h.manager.getInfo('client-run')).toMatchObject({
      status: 'running',
      runtimeActive: true,
    });
    expect(sessionStates(h.events, 'client-idle').at(-1)).toMatchObject({
      status: 'idle',
      runtimeActive: false,
    });
    expect(h.sdk.inputs[0]!.options.abortController.signal.aborted).toBe(true);
    expect(h.sdk.inputs[1]!.options.abortController.signal.aborted).toBe(false);
  });

  it('cancels the no-client release timer when a client reconnects', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const h = await createHarness();

    await h.manager.createSession({
      sessionId: 'reconnect-idle',
      cwd: 'C:/project',
      prompt: 'hi',
      clientMessageId: 'c-1',
    });
    const query = await waitForQuery(h.sdk, 0, 1);
    query.pushMessage(resultMessage('reconnect-idle', 'res-1'));
    await settleUntil(() => h.manager.getInfo('reconnect-idle')?.status === 'idle');

    expect(vi.getTimerCount()).toBe(1);
    h.manager.setClientCount(0);
    expect(vi.getTimerCount()).toBe(2);
    await vi.advanceTimersByTimeAsync(10_000);
    h.manager.setClientCount(1);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(40_000);
    expect(h.manager.getInfo('reconnect-idle')?.status).toBe('idle');
    expect(h.manager.listRuntimeSessions()).toHaveLength(1);

    h.manager.setClientCount(0);
    await vi.advanceTimersByTimeAsync(30_000);
    await settleUntil(() => h.manager.listRuntimeSessions().length === 0);
  });

  it('persists model and permission preferences, clears bypass, and rejects bypass without a runtime', async () => {
    const h = await createHarness();
    await h.manager.createSession({
      sessionId: 'pref-1',
      cwd: 'C:/project',
      prompt: 'hi',
      clientMessageId: 'c-1',
    });
    const query = await waitForQuery(h.sdk, 0, 1);
    const setModelSpy = vi.spyOn(query, 'setModel');
    const setModeSpy = vi.spyOn(query, 'setPermissionMode');

    await h.manager.setModel('pref-1', 'opus');
    expect(setModelSpy).toHaveBeenCalledWith('opus');
    expect(h.state.getPreferences('pref-1')).toEqual({ model: 'opus' });
    expect(sessionStates(h.events, 'pref-1').at(-1)).toMatchObject({
      model: 'opus',
      runtimeActive: true,
    });

    await h.manager.setPermissionMode('pref-1', 'plan');
    expect(setModeSpy).toHaveBeenCalledWith('plan');
    expect(h.state.getPreferences('pref-1')).toEqual({ model: 'opus', permissionMode: 'plan' });
    expect(sessionStates(h.events, 'pref-1').at(-1)).toMatchObject({
      model: 'opus',
      permissionMode: 'plan',
      runtimeActive: true,
    });

    await h.manager.setPermissionMode('pref-1', 'bypassPermissions');
    expect(setModeSpy).toHaveBeenLastCalledWith('bypassPermissions');
    expect(h.state.getPreferences('pref-1')).toEqual({ model: 'opus' });
    expect(sessionStates(h.events, 'pref-1').at(-1)).toMatchObject({
      permissionMode: 'bypassPermissions',
      runtimeActive: true,
    });

    query.pushMessage(resultMessage('pref-1', 'r-1'));
    await settleUntil(() => h.manager.getInfo('pref-1')?.status === 'idle');
    expect(await h.manager.releaseForHandoff('pref-1')).toEqual({ ok: true });
    expect(h.manager.getInfo('pref-1')).toBeNull();

    await h.manager.setPermissionMode('pref-1', 'bypassPermissions');
    expect(errorEvents(h.events, 'pref-1').at(-1)).toEqual({
      type: 'error',
      sessionId: 'pref-1',
      message: '请先发送一条消息建立运行时，再选择 bypassPermissions。',
      code: 'runtime_error',
    });
    expect(h.state.getPreferences('pref-1')).toEqual({ model: 'opus' });
    expect(h.manager.listRuntimeSessions()).toHaveLength(0);

    await h.manager.sendPrompt({
      sessionId: 'pref-1',
      cwd: 'C:/project',
      text: 'again',
      clientMessageId: 'c-2',
    });
    const recreated = await waitForQuery(h.sdk, 1, 1);
    expect(h.sdk.queries).toHaveLength(2);
    expect(recreated.receivedPrompts).toEqual([expectedPrompt('again', 'c-2')]);
    const options = h.sdk.inputs[1]!.options;
    expect(options.resume).toBe('pref-1');
    expect(options.model).toBe('opus');
    expect(options.permissionMode).toBe('default');
    expect(h.manager.getInfo('pref-1')).toMatchObject({
      status: 'running',
      runtimeActive: true,
      model: 'opus',
      permissionMode: 'default',
    });
  });

  it('refuses bypassPermissions for an inactive errored runtime and leaves preferences unchanged', async () => {
    const h = await createHarness();
    await h.manager.createSession({
      sessionId: 'inactive-1',
      cwd: 'C:/project',
      prompt: 'hi',
      clientMessageId: 'c-1',
    });
    const query = await waitForQuery(h.sdk, 0, 1);
    query.finish();
    await settleUntil(() => h.manager.getInfo('inactive-1')?.status === 'error');
    expect(h.manager.getInfo('inactive-1')?.runtimeActive).toBe(false);
    const errorsBefore = errorEvents(h.events, 'inactive-1').length;

    await h.manager.setPermissionMode('inactive-1', 'bypassPermissions');
    const errors = errorEvents(h.events, 'inactive-1');
    expect(errors).toHaveLength(errorsBefore + 1);
    expect(errors.at(-1)).toEqual({
      type: 'error',
      sessionId: 'inactive-1',
      message: '请先发送一条消息建立运行时，再选择 bypassPermissions。',
      code: 'runtime_error',
    });
    expect(h.state.getPreferences('inactive-1')).toBeUndefined();
    expect(h.manager.getInfo('inactive-1')).toMatchObject({
      status: 'error',
      runtimeActive: false,
      permissionMode: 'default',
    });
    expect(h.manager.listRuntimeSessions()).toHaveLength(1);
  });

  it('handles handoff: refuses busy runtimes, releases idle ones, and records external sessions as web', async () => {
    const h = await createHarness();
    expect(await h.manager.releaseForHandoff('missing')).toEqual({ ok: true });

    await h.manager.createSession({
      sessionId: 'hand-1',
      cwd: 'C:/project',
      prompt: 'hi',
      clientMessageId: 'c-1',
    });
    const query = await waitForQuery(h.sdk, 0, 1);

    expect(await h.manager.releaseForHandoff('hand-1')).toEqual({ ok: false, reason: 'busy' });
    expect(h.manager.getInfo('hand-1')?.status).toBe('running');

    void query.requestPermission(
      'Bash',
      { command: 'ls' },
      { requestId: 'req-1', toolUseID: 'tu-1', signal: new AbortController().signal },
    );
    await settleUntil(() => h.manager.getInfo('hand-1')?.status === 'waiting_permission');
    expect(await h.manager.releaseForHandoff('hand-1')).toEqual({ ok: false, reason: 'busy' });
    expect(h.manager.getInfo('hand-1')?.status).toBe('waiting_permission');

    h.permissions.resolveNext({ behavior: 'allow' });
    await settleUntil(() => h.manager.getInfo('hand-1')?.status === 'running');
    query.pushMessage(resultMessage('hand-1', 'r-1'));
    await settleUntil(() => h.manager.getInfo('hand-1')?.status === 'idle');

    expect(await h.manager.releaseForHandoff('hand-1')).toEqual({ ok: true });
    expect(sessionStates(h.events, 'hand-1').at(-1)).toMatchObject({
      status: 'idle',
      runtimeActive: false,
      queuedCount: 0,
    });
    expect(h.manager.listRuntimeSessions()).toHaveLength(0);
    expect(h.sdk.inputs[0]!.options.abortController.signal.aborted).toBe(true);

    expect(h.state.isWebSession('ext-1')).toBe(false);
    await h.manager.sendPrompt({
      sessionId: 'ext-1',
      cwd: 'C:/ext',
      text: 'hello',
      clientMessageId: 'c-2',
    });
    expect(h.state.isWebSession('ext-1')).toBe(true);
    const extQuery = await waitForQuery(h.sdk, 1, 1);
    expect(h.sdk.inputs[1]!.options.resume).toBe('ext-1');
    extQuery.pushMessage(resultMessage('ext-1', 'r-ext'));
    await settleUntil(() => h.manager.getInfo('ext-1')?.status === 'idle');

    expect(await h.manager.releaseForHandoff('ext-1')).toEqual({ ok: true });
    expect(sessionStates(h.events, 'ext-1').at(-1)).toMatchObject({
      status: 'idle',
      runtimeActive: false,
      queuedCount: 0,
    });
    expect(sessionStates(h.events, 'ext-1').some((state) => state.status === 'external')).toBe(
      false,
    );
  });

  it('emits external status when releasing a runtime for a session not recorded as web', async () => {
    const h = await createHarness();
    await h.manager.createSession({
      sessionId: 'def-1',
      cwd: 'C:/project',
      prompt: 'hi',
      clientMessageId: 'c-1',
    });
    const query = await waitForQuery(h.sdk, 0, 1);
    query.pushMessage(resultMessage('def-1', 'r-1'));
    await settleUntil(() => h.manager.getInfo('def-1')?.status === 'idle');
    vi.spyOn(h.state, 'isWebSession').mockReturnValue(false);

    expect(await h.manager.releaseForHandoff('def-1')).toEqual({ ok: true });
    expect(sessionStates(h.events, 'def-1').at(-1)).toMatchObject({
      status: 'external',
      runtimeActive: false,
    });
  });

  it('recreates with resume on the next prompt after an error runtime without duplicating runtimes', async () => {
    const h = await createHarness();
    await h.manager.createSession({
      sessionId: 'err-1',
      cwd: 'C:/project',
      prompt: 'hi',
      clientMessageId: 'c-1',
    });
    const firstQuery = await waitForQuery(h.sdk, 0, 1);

    firstQuery.finish();
    await settleUntil(() => h.manager.getInfo('err-1')?.status === 'error');
    expect(errorEvents(h.events, 'err-1').at(-1)).toMatchObject({
      type: 'error',
      sessionId: 'err-1',
      code: 'runtime_error',
    });
    expect(h.manager.listRuntimeSessions()).toHaveLength(1);
    expect(h.sdk.inputs[0]!.options.abortController.signal.aborted).toBe(false);

    await h.manager.sendPrompt({
      sessionId: 'err-1',
      cwd: 'C:/project',
      text: 'retry',
      clientMessageId: 'c-2',
    });
    const secondQuery = await waitForQuery(h.sdk, 1, 1);
    expect(h.sdk.queries).toHaveLength(2);
    expect(h.sdk.inputs[1]!.options.resume).toBe('err-1');
    expect(h.sdk.inputs[1]!.options.sessionId).toBeUndefined();
    expect(secondQuery.receivedPrompts).toEqual([expectedPrompt('retry', 'c-2')]);
    expect(h.sdk.inputs[0]!.options.abortController.signal.aborted).toBe(true);
    expect(
      h.manager.listRuntimeSessions().filter((session) => session.sessionId === 'err-1'),
    ).toHaveLength(1);
    expect(h.manager.getInfo('err-1')).toMatchObject({ status: 'running', runtimeActive: true });

    secondQuery.pushMessage(errorResultMessage('err-1', 'r-err'));
    await settleUntil(() => h.manager.getInfo('err-1')?.status === 'error');
    await h.manager.sendPrompt({
      sessionId: 'err-1',
      cwd: 'C:/project',
      text: 'retry2',
      clientMessageId: 'c-3',
    });
    const thirdQuery = await waitForQuery(h.sdk, 2, 1);
    expect(h.sdk.queries).toHaveLength(3);
    expect(h.sdk.inputs[2]!.options.resume).toBe('err-1');
    expect(thirdQuery.receivedPrompts).toEqual([expectedPrompt('retry2', 'c-3')]);
    expect(
      h.manager.listRuntimeSessions().filter((session) => session.sessionId === 'err-1'),
    ).toHaveLength(1);
  });

  it('emits runtime_error and resolves when SDK start fails', async () => {
    const sdk = new ThrowingSdkAdapter();
    const h = await createHarness({ sdk });
    await expect(
      h.manager.createSession({
        sessionId: 'fail-1',
        cwd: 'C:/project',
        prompt: 'hi',
        clientMessageId: 'c-1',
      }),
    ).resolves.toBeUndefined();
    expect(h.state.isWebSession('fail-1')).toBe(true);
    const errors = errorEvents(h.events, 'fail-1');
    expect(errors.at(-1)).toMatchObject({
      type: 'error',
      sessionId: 'fail-1',
      code: 'runtime_error',
    });
    expect(errors.at(-1)!.message).toContain('spawn ENOENT');
    expect(h.manager.getInfo('fail-1')).toMatchObject({ status: 'error', runtimeActive: false });
    expect(h.manager.listRuntimeSessions()).toHaveLength(1);
  });

  it('maps runtime callbacks to session-scoped server events', async () => {
    const h = await createHarness();
    await h.manager.createSession({
      sessionId: 's-map',
      cwd: 'C:/project',
      prompt: 'hi',
      clientMessageId: 'c-1',
    });
    const handle = await waitForQuery(h.sdk, 0, 1);

    handle.pushMessage({
      type: 'system',
      subtype: 'init',
      session_id: 's-map',
      model: 'claude-sonnet',
      permissionMode: 'acceptEdits',
    } as unknown as SDKMessage);
    handle.pushMessage({
      type: 'assistant',
      uuid: 'a-1',
      session_id: 's-map',
      parent_tool_use_id: null,
      timestamp: '2026-12-14T10:00:00.000Z',
      message: { id: 'msg-a-1', role: 'assistant', content: [{ type: 'text', text: 'hello' }] },
    } as unknown as SDKMessage);
    handle.pushMessage({
      type: 'user',
      uuid: 'u-tool',
      session_id: 's-map',
      parent_tool_use_id: null,
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: 'ok', is_error: false }],
      },
    } as unknown as SDKMessage);
    handle.pushMessage({
      type: 'stream_event',
      event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hel' } },
      uuid: 'evt-1',
      session_id: 's-map',
      parent_tool_use_id: null,
    } as unknown as SDKMessage);

    await settleUntil(
      () =>
        h.events.some((event) => event.type === 'stream_delta') &&
        h.events.some((event) => event.type === 'tool_result'),
    );
    expect(h.events).toContainEqual({
      type: 'assistant_message',
      sessionId: 's-map',
      item: expect.objectContaining({ kind: 'assistant', id: 'a-1' }),
    });
    expect(h.events).toContainEqual({
      type: 'tool_result',
      sessionId: 's-map',
      item: expect.objectContaining({ kind: 'tool_result', toolUseId: 'tu-1', content: 'ok' }),
    });
    expect(h.events).toContainEqual({
      type: 'stream_delta',
      sessionId: 's-map',
      messageId: 'evt-1',
      blockIndex: 0,
      blockType: 'text',
      text: 'hel',
    });
    expect(
      sessionStates(h.events, 's-map').some(
        (state) => state.model === 'claude-sonnet' && state.permissionMode === 'acceptEdits',
      ),
    ).toBe(true);

    handle.pushMessage(resultMessage('s-map', 'res-1'));
    await settleUntil(() => h.events.some((event) => event.type === 'result'));
    expect(h.events).toContainEqual({
      type: 'result',
      sessionId: 's-map',
      item: expect.objectContaining({ kind: 'turn_result', subtype: 'success' }),
    });

    handle.finish();
    await settleUntil(() => errorEvents(h.events, 's-map').length > 0);
    expect(errorEvents(h.events, 's-map').at(-1)).toMatchObject({
      type: 'error',
      sessionId: 's-map',
      code: 'runtime_error',
      message: 'SDK 会话进程意外结束',
    });
  });

  it('persists and emits preference updates without a runtime', async () => {
    const h = await createHarness();
    await h.manager.setModel('ext-pref', 'opus');
    expect(h.state.getPreferences('ext-pref')).toEqual({ model: 'opus' });
    expect(sessionStates(h.events, 'ext-pref').at(-1)).toMatchObject({
      status: 'external',
      runtimeActive: false,
      queuedCount: 0,
      model: 'opus',
    });

    await h.manager.setPermissionMode('ext-pref', 'acceptEdits');
    expect(h.state.getPreferences('ext-pref')).toEqual({
      model: 'opus',
      permissionMode: 'acceptEdits',
    });
    expect(sessionStates(h.events, 'ext-pref').at(-1)).toMatchObject({
      status: 'external',
      permissionMode: 'acceptEdits',
      model: 'opus',
      runtimeActive: false,
    });

    await h.manager.setModel('ext-pref', null);
    expect(h.state.getPreferences('ext-pref')).toEqual({ permissionMode: 'acceptEdits' });
    const last = sessionStates(h.events, 'ext-pref').at(-1)!;
    expect(last).toMatchObject({
      status: 'external',
      permissionMode: 'acceptEdits',
      runtimeActive: false,
    });
    expect('model' in last).toBe(false);
    expect(h.manager.listRuntimeSessions()).toHaveLength(0);
  });

  it('returns deduped active cwds', async () => {
    const h = await createHarness();
    await h.manager.createSession({
      sessionId: 'cwd-1',
      cwd: 'C:/a',
      prompt: 'hi',
      clientMessageId: 'c-1',
    });
    await h.manager.createSession({
      sessionId: 'cwd-2',
      cwd: 'C:/b',
      prompt: 'hi',
      clientMessageId: 'c-2',
    });
    await h.manager.createSession({
      sessionId: 'cwd-3',
      cwd: 'C:/a',
      prompt: 'hi',
      clientMessageId: 'c-3',
    });
    expect(h.manager.getActiveCwds()).toEqual(['C:/a', 'C:/b']);
  });

  it('caches commands per session and cwd (surviving release) and emits command/system events', async () => {
    const h = await createHarness();
    const cwd = 'C:/Project/Cmd';
    await h.manager.createSession({
      sessionId: 'cmd-1',
      cwd,
      prompt: 'hi',
      clientMessageId: 'c-1',
    });
    const handle = await waitForQuery(h.sdk, 0, 1);
    handle.pushMessage({
      type: 'system',
      subtype: 'init',
      session_id: 'cmd-1',
      model: 'claude-opus-4',
      permissionMode: 'default',
      terminal_slash_commands: ['exit'],
    } as unknown as SDKMessage);
    await settleUntil(
      () =>
        h.events.some(
          (event) =>
            event.type === 'session_state' &&
            event.sessionId === 'cmd-1' &&
            event.model === 'claude-opus-4',
        ),
    );

    handle.pushMessage({
      type: 'system',
      subtype: 'commands_changed',
      commands: [
        { name: 'review', description: 'Review code', argumentHint: '' },
        { name: 'exit', description: 'Exit CLI', argumentHint: '' },
      ],
      uuid: 'cc-1',
      session_id: 'cmd-1',
    } as unknown as SDKMessage);
    await settleUntil(() => h.manager.getCommands('cmd-1') !== undefined);
    const expected = [{ name: 'review', description: 'Review code' }];
    const lookupCwd = process.platform === 'win32' ? cwd.toLowerCase() : cwd;
    expect(h.manager.getCommands('cmd-1')).toEqual(expected);
    expect(h.manager.getCommandsForCwd(lookupCwd)).toEqual(expected);
    expect(h.events).toContainEqual({
      type: 'commands_updated',
      sessionId: 'cmd-1',
      commands: expected,
    });

    handle.pushMessage({
      type: 'system',
      subtype: 'local_command_output',
      content: 'usage text',
      uuid: 'lc-1',
      session_id: 'cmd-1',
    } as unknown as SDKMessage);
    await settleUntil(() =>
      h.events.some(
        (event) => event.type === 'system_note' && event.item.id === 'lc-1',
      ),
    );
    expect(h.events).toContainEqual({
      type: 'system_note',
      sessionId: 'cmd-1',
      item: { kind: 'system', id: 'lc-1', text: 'usage text', level: 'info' },
    });

    handle.pushMessage(resultMessage('cmd-1', 'r-1'));
    await settleUntil(() => h.manager.getInfo('cmd-1')?.status === 'idle');
    expect(await h.manager.releaseForHandoff('cmd-1')).toEqual({ ok: true });
    expect(h.manager.getInfo('cmd-1')).toBeNull();
    expect(h.manager.getCommands('cmd-1')).toEqual(expected);
    expect(h.manager.getCommandsForCwd(lookupCwd)).toEqual(expected);
  });

  it('tracks conversation reset aliases and resumes with the new id after release', async () => {
    const h = await createHarness();
    await h.manager.sendPrompt({
      sessionId: 'sess-alias',
      cwd: 'C:/project',
      text: 'first',
      clientMessageId: 'c-1',
    });
    const handle = await waitForQuery(h.sdk, 0, 1);
    expect(h.manager.resolveConversationId('sess-alias')).toBe('sess-alias');
    expect(h.manager.resolveConversationId('unknown')).toBe('unknown');

    handle.pushMessage({
      type: 'conversation_reset',
      new_conversation_id: 'conv-new',
      uuid: 'cr-1',
      session_id: 'sess-alias',
    } as unknown as SDKMessage);
    await settleUntil(() => h.manager.resolveConversationId('sess-alias') === 'conv-new');
    expect(h.events).toContainEqual({
      type: 'conversation_reset',
      sessionId: 'sess-alias',
      newConversationId: 'conv-new',
    });

    handle.pushMessage(resultMessage('sess-alias', 'r-1'));
    await settleUntil(() => h.manager.getInfo('sess-alias')?.status === 'idle');
    expect(await h.manager.releaseForHandoff('sess-alias')).toEqual({ ok: true });

    await h.manager.sendPrompt({
      sessionId: 'sess-alias',
      cwd: 'C:/project',
      text: 'second',
      clientMessageId: 'c-2',
    });
    await waitForQuery(h.sdk, 1, 1);
    const options = h.sdk.inputs[1]!.options;
    expect(options.resume).toBe('conv-new');
    expect(options.sessionId).toBeUndefined();
  });

  it('releases every runtime including busy ones and clears timers on shutdown', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const h = await createHarness();

    await h.manager.createSession({
      sessionId: 'shut-idle',
      cwd: 'C:/project',
      prompt: 'idle',
      clientMessageId: 'c-1',
    });
    const idleQuery = await waitForQuery(h.sdk, 0, 1);
    idleQuery.pushMessage(resultMessage('shut-idle', 'r-1'));
    await settleUntil(() => h.manager.getInfo('shut-idle')?.status === 'idle');

    await h.manager.createSession({
      sessionId: 'shut-run',
      cwd: 'C:/project',
      prompt: 'run',
      clientMessageId: 'c-2',
    });
    await waitForQuery(h.sdk, 1, 1);
    h.manager.setClientCount(0);
    expect(vi.getTimerCount()).toBe(2);

    await h.manager.shutdown();
    expect(h.manager.listRuntimeSessions()).toHaveLength(0);
    expect(h.sdk.inputs[0]!.options.abortController.signal.aborted).toBe(true);
    expect(h.sdk.inputs[1]!.options.abortController.signal.aborted).toBe(true);
    expect(sessionStates(h.events, 'shut-idle').at(-1)).toMatchObject({
      status: 'idle',
      runtimeActive: false,
    });
    expect(sessionStates(h.events, 'shut-run').at(-1)).toMatchObject({
      status: 'idle',
      runtimeActive: false,
    });
    expect(vi.getTimerCount()).toBe(0);

    const eventCount = h.events.length;
    await vi.advanceTimersByTimeAsync(20 * 60_000 + 30_000);
    expect(h.events.length).toBe(eventCount);
    expect(h.manager.listRuntimeSessions()).toHaveLength(0);
  });
});
