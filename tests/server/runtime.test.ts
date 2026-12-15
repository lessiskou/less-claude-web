import { describe, expect, it, vi } from 'vitest';
import type {
  PermissionResult,
  PermissionUpdate,
  SDKMessage,
  SlashCommand,
} from '@anthropic-ai/claude-agent-sdk';
import type { PermissionMode } from '../../shared/types';
import type {
  AssistantItem,
  SlashCommandInfo,
  SystemNoteItem,
  ToolResultItem,
  TurnResultItem,
  UserItem,
} from '../../shared/types';
import type {
  CanUseToolAsk,
  RuntimeQueryHandle,
  RuntimeQueryInput,
  RuntimeQueryOptions,
  SdkAdapter,
} from '../../server/sdk/adapter';
import {
  SessionRuntime,
  type PermissionsPort,
  type RuntimeCallbacks,
  type RuntimeState,
  type SessionRuntimeOptions,
  type ToolPermissionParams,
} from '../../server/runtime/runtime';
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

class DeferredCommandsSdk extends RecordingSdkAdapter {
  readonly pendingResolvers: Array<(commands: SlashCommand[]) => void> = [];

  override startQuery(input: RuntimeQueryInput): RuntimeQueryHandle {
    const handle = super.startQuery(input) as FakeQueryHandle;
    handle.supportedCommands = () =>
      new Promise<SlashCommand[]>((resolve) => {
        this.pendingResolvers.push(resolve);
      });
    return handle;
  }
}

class FakePermissions implements PermissionsPort {
  readonly calls: ToolPermissionParams[] = [];
  readonly cancelledSessions: string[] = [];
  readonly events: string[] = [];
  private readonly resolvers: Array<(value: PermissionResult | null) => void> = [];

  handleToolPermission(params: ToolPermissionParams): Promise<PermissionResult | null> {
    this.calls.push(params);
    return new Promise((resolve) => {
      this.resolvers.push(resolve);
    });
  }

  cancelForSession(sessionId: string): void {
    this.cancelledSessions.push(sessionId);
    this.events.push('cancel');
  }

  resolveNext(value: PermissionResult | null): void {
    const resolve = this.resolvers.shift();
    if (resolve === undefined) {
      throw new Error('no pending permission');
    }
    resolve(value);
  }

  get pendingCount(): number {
    return this.resolvers.length;
  }
}

interface Collector {
  states: RuntimeState[];
  users: UserItem[];
  assistants: AssistantItem[];
  deltas: Array<{
    messageId: string;
    blockIndex: number;
    blockType: 'text' | 'thinking';
    text: string;
  }>;
  toolResults: ToolResultItem[];
  results: TurnResultItem[];
  errors: Array<{ message: string; retryable: boolean }>;
  commands: SlashCommandInfo[][];
  systemNotes: SystemNoteItem[];
  resets: string[];
  callbacks: RuntimeCallbacks;
}

function createCollector(): Collector {
  const states: RuntimeState[] = [];
  const users: UserItem[] = [];
  const assistants: AssistantItem[] = [];
  const deltas: Collector['deltas'] = [];
  const toolResults: ToolResultItem[] = [];
  const results: TurnResultItem[] = [];
  const errors: Collector['errors'] = [];
  const commands: SlashCommandInfo[][] = [];
  const systemNotes: SystemNoteItem[] = [];
  const resets: string[] = [];
  return {
    states,
    users,
    assistants,
    deltas,
    toolResults,
    results,
    errors,
    commands,
    systemNotes,
    resets,
    callbacks: {
      onState: (state) => states.push(state),
      onUserMessage: (item) => users.push(item),
      onAssistant: (item) => assistants.push(item),
      onStreamDelta: (delta) => deltas.push(delta),
      onToolResult: (item) => toolResults.push(item),
      onResult: (item) => results.push(item),
      onError: (message, retryable) => errors.push({ message, retryable }),
      onCommands: (list) => commands.push(list),
      onSystemNote: (item) => systemNotes.push(item),
      onConversationReset: (newConversationId) => resets.push(newConversationId),
    },
  };
}

interface HarnessOptions {
  sessionId?: string;
  cwd?: string;
  resume?: string;
  model?: string;
  permissionMode?: PermissionMode;
  sdk?: Pick<SdkAdapter, 'startQuery'>;
  permissions?: FakePermissions;
  now?: () => number;
}

function createHarness(options: HarnessOptions = {}) {
  const sdk = options.sdk ?? new RecordingSdkAdapter();
  const permissions = options.permissions ?? new FakePermissions();
  const collector = createCollector();
  const runtimeOptions: SessionRuntimeOptions = {
    sessionId: options.sessionId ?? 'sess-1',
    cwd: options.cwd ?? 'C:/project',
    permissionMode: options.permissionMode ?? 'default',
    sdk,
    permissions,
    callbacks: collector.callbacks,
    now: options.now ?? (() => 1000),
  };
  if (options.resume !== undefined) {
    runtimeOptions.resume = options.resume;
  }
  if (options.model !== undefined) {
    runtimeOptions.model = options.model;
  }
  const runtime = new SessionRuntime(runtimeOptions);
  return { runtime, sdk, permissions, collector };
}

async function waitUntil(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 200; i += 1) {
    if (predicate()) {
      return;
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error('waitUntil timed out');
}

function expectedPrompt(text: string, clientMessageId: string): unknown {
  return {
    type: 'user',
    uuid: clientMessageId,
    message: { role: 'user', content: text },
    parent_tool_use_id: null,
  };
}

function successResult(overrides: Record<string, unknown> = {}): SDKMessage {
  return {
    type: 'result',
    subtype: 'success',
    duration_ms: 1200,
    total_cost_usd: 0.05,
    num_turns: 1,
    is_error: false,
    result: 'ok',
    uuid: 'result-1',
    session_id: 'sess-1',
    ...overrides,
  } as unknown as SDKMessage;
}

function errorResult(
  subtype:
    | 'error_during_execution'
    | 'error_max_turns'
    | 'error_max_budget_usd'
    | 'error_max_structured_output_retries',
  errors: string[],
  overrides: Record<string, unknown> = {},
): SDKMessage {
  return {
    type: 'result',
    subtype,
    duration_ms: 1200,
    total_cost_usd: 0.05,
    num_turns: 1,
    is_error: true,
    errors,
    uuid: 'result-err',
    session_id: 'sess-1',
    ...overrides,
  } as unknown as SDKMessage;
}

function initMessage(
  sessionId: string,
  model = 'claude-opus-4',
  permissionMode: PermissionMode = 'plan',
  extras: Record<string, unknown> = {},
): SDKMessage {
  return {
    type: 'system',
    subtype: 'init',
    session_id: sessionId,
    model,
    permissionMode,
    ...extras,
  } as unknown as SDKMessage;
}

function assistantMessage(
  uuid: string,
  content: unknown[],
  extras: { parent_tool_use_id?: string | null; error?: string; timestamp?: string } = {},
): SDKMessage {
  return {
    type: 'assistant',
    uuid,
    session_id: 'sess-1',
    parent_tool_use_id:
      extras.parent_tool_use_id === undefined ? null : extras.parent_tool_use_id,
    timestamp: extras.timestamp ?? '2026-12-14T10:00:00.000Z',
    ...(extras.error !== undefined ? { error: extras.error } : {}),
    message: { id: `msg-${uuid}`, role: 'assistant', content },
  } as unknown as SDKMessage;
}

function userToolResultMessage(
  blocks: unknown[],
  parentToolUseId: string | null = null,
): SDKMessage {
  return {
    type: 'user',
    uuid: 'u-tool',
    session_id: 'sess-1',
    parent_tool_use_id: parentToolUseId,
    message: { role: 'user', content: blocks },
  } as unknown as SDKMessage;
}

function streamEvent(event: unknown, parentToolUseId: string | null = null): SDKMessage {
  return {
    type: 'stream_event',
    event,
    uuid: 'evt-1',
    session_id: 'sess-1',
    parent_tool_use_id: parentToolUseId,
  } as unknown as SDKMessage;
}

function permissionAsk(overrides: Partial<CanUseToolAsk> = {}): CanUseToolAsk {
  return {
    requestId: 'req-1',
    toolUseID: 'tool-1',
    signal: new AbortController().signal,
    ...overrides,
  };
}

async function startRuntime(harness: ReturnType<typeof createHarness>): Promise<FakeQueryHandle> {
  const sdk = harness.sdk as RecordingSdkAdapter;
  await harness.runtime.sendPrompt('first', 'client-1');
  await waitUntil(() => {
    const handle = sdk.queries[0];
    return handle !== undefined && handle.receivedPrompts.length === 1;
  });
  const handle = sdk.queries[0];
  if (handle === undefined) {
    throw new Error('query was not started');
  }
  return handle;
}

describe('SessionRuntime', () => {
  it('starts one query for the first prompt with options and emits an immediate user item', async () => {
    const harness = createHarness({ model: 'sonnet', permissionMode: 'plan' });
    const sdk = harness.sdk as RecordingSdkAdapter;

    const result = await harness.runtime.sendPrompt('hello', 'client-1');

    expect(result).toEqual({ queued: false });
    expect(sdk.queries).toHaveLength(1);
    await waitUntil(() => sdk.queries[0]!.receivedPrompts.length === 1);
    expect(sdk.queries[0]!.receivedPrompts).toEqual([expectedPrompt('hello', 'client-1')]);
    expect(harness.collector.users).toEqual([{ kind: 'user', id: 'client-1', text: 'hello' }]);

    const input = sdk.inputs[0]!;
    const options = input.options;
    expect(options.cwd).toBe('C:/project');
    expect(options.sessionId).toBe('sess-1');
    expect(options.resume).toBeUndefined();
    expect('resume' in options).toBe(false);
    expect(options.model).toBe('sonnet');
    expect(options.permissionMode).toBe('plan');
    expect(options.canUseTool).toBeTypeOf('function');
    expect(options.abortController).toBeInstanceOf(AbortController);
    expect(harness.runtime.status).toBe('running');
    expect(harness.runtime.runtimeActive).toBe(true);
    expect(harness.collector.states.at(-1)).toMatchObject({
      status: 'running',
      queuedCount: 0,
      runtimeActive: true,
      model: 'sonnet',
      permissionMode: 'plan',
    });
  });

  it('uses resume instead of sessionId and starts a single query for concurrent prompts', async () => {
    const harness = createHarness({ sessionId: 'preassigned', resume: 'resume-1' });
    const sdk = harness.sdk as RecordingSdkAdapter;

    const results = await Promise.all([
      harness.runtime.sendPrompt('one', 'c1'),
      harness.runtime.sendPrompt('two', 'c2'),
    ]);

    expect(results).toEqual([{ queued: false }, { queued: true }]);
    expect(sdk.queries).toHaveLength(1);
    expect(sdk.inputs).toHaveLength(1);
    const options = sdk.inputs[0]!.options;
    expect(options.resume).toBe('resume-1');
    expect(options.sessionId).toBeUndefined();
    expect('sessionId' in options).toBe(false);
    await waitUntil(() => sdk.queries[0]!.receivedPrompts.length === 1);
    expect(sdk.queries[0]!.receivedPrompts).toEqual([expectedPrompt('one', 'c1')]);
    expect(harness.runtime.queuedCount).toBe(1);
    expect(harness.collector.users.map((item) => item.id)).toEqual(['c1', 'c2']);
  });

  it('queues a prompt while running without pushing it into the SDK input stream', async () => {
    const harness = createHarness();
    const handle = await startRuntime(harness);

    const result = await harness.runtime.sendPrompt('second', 'client-2');

    expect(result).toEqual({ queued: true });
    expect(harness.runtime.queuedCount).toBe(1);
    expect(harness.collector.states.at(-1)).toMatchObject({ status: 'running', queuedCount: 1 });
    expect(harness.collector.users.at(-1)).toEqual({
      kind: 'user',
      id: 'client-2',
      text: 'second',
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(handle.receivedPrompts).toHaveLength(1);
    expect(harness.collector.states.some((state) => state.queuedCount === 1)).toBe(true);
  });

  it('delivers one queued prompt after a success result and returns to idle after the next result', async () => {
    const harness = createHarness();
    const handle = await startRuntime(harness);
    await harness.runtime.sendPrompt('second', 'client-2');

    handle.pushMessage(successResult({ uuid: 'res-1' }));
    await waitUntil(() => handle.receivedPrompts.length === 2);

    expect(handle.receivedPrompts[1]).toEqual(expectedPrompt('second', 'client-2'));
    expect(harness.runtime.status).toBe('running');
    expect(harness.runtime.queuedCount).toBe(0);
    expect(harness.collector.results).toHaveLength(1);
    expect(harness.collector.results[0]).toMatchObject({
      kind: 'turn_result',
      id: 'res-1',
      subtype: 'success',
      durationMs: 1200,
      costUsd: 0.05,
      numTurns: 1,
    });
    expect(harness.collector.states.at(-1)).toMatchObject({ status: 'running', queuedCount: 0 });

    handle.pushMessage(successResult({ uuid: 'res-2' }));
    await waitUntil(() => harness.runtime.status === 'idle');

    expect(harness.collector.results).toHaveLength(2);
    expect(handle.receivedPrompts).toHaveLength(2);
    expect(harness.collector.states.at(-1)).toMatchObject({ status: 'idle', queuedCount: 0 });
    expect(harness.collector.errors).toEqual([]);
  });

  it('marks a genuine error result as error, clears the queue, emits onError, and ignores queued prompts', async () => {
    const harness = createHarness();
    const handle = await startRuntime(harness);
    await harness.runtime.sendPrompt('second', 'client-2');
    await harness.runtime.sendPrompt('third', 'client-3');
    expect(harness.runtime.queuedCount).toBe(2);

    handle.pushMessage(errorResult('error_during_execution', ['boom']));
    await waitUntil(() => harness.collector.results.length === 1);

    expect(harness.collector.results[0]).toMatchObject({
      kind: 'turn_result',
      subtype: 'error_during_execution',
      errors: ['boom'],
    });
    expect(harness.runtime.status).toBe('error');
    expect(harness.runtime.queuedCount).toBe(0);
    expect(harness.collector.errors).toEqual([{ message: 'boom', retryable: true }]);
    expect(harness.collector.states.at(-1)).toMatchObject({ status: 'error', queuedCount: 0 });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(handle.receivedPrompts).toHaveLength(1);
  });

  it('interrupt clears queued prompts before interrupting and makes error_during_execution idle interrupted', async () => {
    const harness = createHarness();
    const handle = await startRuntime(harness);
    await harness.runtime.sendPrompt('second', 'client-2');
    await harness.runtime.sendPrompt('third', 'client-3');
    expect(harness.runtime.queuedCount).toBe(2);

    vi.spyOn(handle, 'interrupt').mockImplementation(async () => {
      harness.permissions.events.push('interrupt');
    });

    await harness.runtime.interrupt();

    expect(harness.permissions.events).toEqual(['cancel', 'interrupt']);
    expect(harness.permissions.cancelledSessions).toEqual(['sess-1']);
    expect(harness.runtime.queuedCount).toBe(0);
    expect(harness.collector.users.map((item) => item.id)).toEqual([
      'client-1',
      'client-2',
      'client-3',
    ]);

    handle.pushMessage(errorResult('error_during_execution', ['interrupted'], { uuid: 'res-int' }));
    await waitUntil(() => harness.collector.results.length === 1);

    expect(harness.collector.results[0]).toMatchObject({ subtype: 'interrupted', id: 'res-int' });
    expect(harness.runtime.status).toBe('idle');
    expect(harness.collector.errors).toEqual([]);
    expect(harness.collector.states.at(-1)).toMatchObject({ status: 'idle', queuedCount: 0 });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(handle.receivedPrompts).toHaveLength(1);
    expect(handle.receivedPrompts[0]).toEqual(expectedPrompt('first', 'client-1'));
  });

  it('handles interrupt() rejection with one interrupted result and suppresses the next SDK result', async () => {
    const harness = createHarness();
    const handle = await startRuntime(harness);
    await harness.runtime.sendPrompt('second', 'client-2');
    vi.spyOn(handle, 'interrupt').mockRejectedValue(new Error('interrupt failed'));

    await expect(harness.runtime.interrupt()).resolves.toBeUndefined();

    expect(harness.collector.results).toHaveLength(1);
    expect(harness.collector.results[0]).toMatchObject({
      kind: 'turn_result',
      subtype: 'interrupted',
      durationMs: 0,
      costUsd: 0,
      numTurns: 0,
    });
    expect(harness.runtime.status).toBe('idle');
    expect(harness.runtime.queuedCount).toBe(0);
    expect(harness.collector.states.at(-1)).toMatchObject({ status: 'idle', queuedCount: 0 });

    handle.pushMessage(errorResult('error_during_execution', ['late'], { uuid: 'res-late' }));
    handle.pushMessage(assistantMessage('sentinel', [{ type: 'text', text: 'sentinel' }]));
    await waitUntil(() => harness.collector.assistants.length === 1);

    expect(harness.collector.results).toHaveLength(1);
    expect(harness.runtime.status).toBe('idle');
    expect(harness.collector.errors).toEqual([]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(handle.receivedPrompts).toHaveLength(1);
  });

  it('sets waiting_permission for prompts and returns to running only after all pending asks resolve', async () => {
    const harness = createHarness();
    const handle = await startRuntime(harness);
    const signal = new AbortController().signal;
    const suggestions: PermissionUpdate[] = [
      {
        type: 'addRules',
        rules: [{ toolName: 'Bash' }],
        behavior: 'allow',
        destination: 'session',
      },
    ];
    const ask1: CanUseToolAsk = {
      requestId: 'req-1',
      toolUseID: 'tool-1',
      signal,
      suggestions,
      blockedPath: 'C:/secret',
      decisionReason: 'needs approval',
      title: '运行？',
      displayName: 'Bash',
      description: '执行命令',
      defaultToNo: true,
    };

    const p1 = handle.requestPermission('Bash', { command: 'ls' }, ask1);
    await waitUntil(() => harness.runtime.status === 'waiting_permission');

    expect(harness.collector.states.at(-1)).toMatchObject({ status: 'waiting_permission' });
    expect(harness.permissions.calls).toHaveLength(1);
    expect(harness.permissions.calls[0]).toEqual({
      sessionId: 'sess-1',
      toolName: 'Bash',
      input: { command: 'ls' },
      requestId: 'req-1',
      toolUseId: 'tool-1',
      signal,
      suggestions,
      blockedPath: 'C:/secret',
      decisionReason: 'needs approval',
      title: '运行？',
      displayName: 'Bash',
      description: '执行命令',
      defaultToNo: true,
    });

    const p2 = handle.requestPermission(
      'Edit',
      { file_path: 'a.ts' },
      permissionAsk({ requestId: 'req-2', toolUseID: 'tool-2' }),
    );
    await waitUntil(() => harness.permissions.calls.length === 2);
    expect(harness.runtime.status).toBe('waiting_permission');

    harness.permissions.resolveNext({ behavior: 'allow' });
    await expect(p1).resolves.toEqual({ behavior: 'allow' });
    expect(harness.runtime.status).toBe('waiting_permission');
    expect(harness.collector.states.at(-1)?.status).toBe('waiting_permission');

    harness.permissions.resolveNext({ behavior: 'deny', message: 'no' });
    await expect(p2).resolves.toEqual({ behavior: 'deny', message: 'no' });
    expect(harness.runtime.status).toBe('running');
    expect(harness.collector.states.at(-1)).toMatchObject({ status: 'running', queuedCount: 0 });
  });

  it('captures model and permissionMode from system/init and emits state', async () => {
    const harness = createHarness();
    const handle = await startRuntime(harness);

    handle.pushMessage(initMessage('sess-1', 'claude-opus-4', 'acceptEdits'));
    await waitUntil(() => harness.runtime.model === 'claude-opus-4');

    expect(harness.runtime.permissionMode).toBe('acceptEdits');
    expect(harness.collector.states.at(-1)).toMatchObject({
      status: 'running',
      model: 'claude-opus-4',
      permissionMode: 'acceptEdits',
    });
    expect(harness.collector.errors).toEqual([]);
  });

  it('marks error when the init session id differs from the preassigned id', async () => {
    const harness = createHarness({ sessionId: 'preassigned' });
    const handle = await startRuntime(harness);

    handle.pushMessage(initMessage('other-session', 'claude-opus-4', 'plan'));
    await waitUntil(() => harness.runtime.status === 'error');

    expect(harness.runtime.sessionId).toBe('preassigned');
    expect(harness.collector.states.at(-1)).toMatchObject({ status: 'error' });
    expect(harness.collector.errors).toHaveLength(1);
    expect(harness.collector.errors[0]?.message).toContain('preassigned');
    expect(harness.collector.errors[0]?.message).toContain('other-session');
  });

  it('accepts the resumed conversation id in init without error', async () => {
    const harness = createHarness({ sessionId: 'preassigned', resume: 'resume-1' });
    const handle = await startRuntime(harness);

    handle.pushMessage(initMessage('resume-1', 'claude-opus-4', 'plan'));
    await waitUntil(() => harness.runtime.model === 'claude-opus-4');

    expect(harness.runtime.sessionId).toBe('preassigned');
    expect(harness.collector.errors).toEqual([]);
    expect(harness.runtime.status).not.toBe('error');
  });

  it('filters supportedCommands using terminal names from init and maps fields', async () => {
    const sdk = new DeferredCommandsSdk();
    const harness = createHarness({ sdk });
    const handle = await startRuntime(harness);
    await waitUntil(() => sdk.pendingResolvers.length === 1);

    handle.pushMessage(
      initMessage('sess-1', 'claude-opus-4', 'default', {
        slash_commands: ['help', 'exit', 'review'],
        terminal_slash_commands: ['exit'],
      }),
    );
    await waitUntil(() => harness.runtime.model === 'claude-opus-4');

    sdk.pendingResolvers[0]!([
      { name: 'help', description: 'Show help', argumentHint: '[topic]' },
      { name: 'exit', description: 'Exit CLI', argumentHint: '' },
      { name: 'review', description: 'Review code', argumentHint: '', aliases: ['rv'] },
    ]);
    await waitUntil(() => harness.collector.commands.length === 1);

    expect(harness.collector.commands.at(-1)).toEqual([
      { name: 'help', description: 'Show help', argumentHint: '[topic]' },
      { name: 'review', description: 'Review code', aliases: ['rv'] },
    ]);
    expect(harness.collector.errors).toEqual([]);
  });

  it('re-emits filtered commands when init arrives after supportedCommands resolved', async () => {
    class EagerCommandsSdk extends RecordingSdkAdapter {
      override startQuery(input: RuntimeQueryInput): RuntimeQueryHandle {
        const handle = super.startQuery(input) as FakeQueryHandle;
        handle.supportedCommandsResult = [
          { name: 'help', description: 'Show help', argumentHint: '' },
          { name: 'exit', description: 'Exit CLI', argumentHint: '' },
        ];
        return handle;
      }
    }
    const eager = new EagerCommandsSdk();
    const harness = createHarness({ sdk: eager });
    const handle = await startRuntime(harness);
    await waitUntil(() => harness.collector.commands.length > 0);

    handle.pushMessage(
      initMessage('sess-1', 'claude-opus-4', 'default', {
        slash_commands: ['help', 'exit'],
        terminal_slash_commands: ['exit'],
      }),
    );
    await waitUntil(
      () => harness.collector.commands.at(-1)?.length === 1,
    );

    expect(harness.collector.commands.at(-1)).toEqual([
      { name: 'help', description: 'Show help' },
    ]);
  });

  it('falls back to init slash_commands names when supportedCommands rejects', async () => {
    const harness = createHarness();
    const handle = await startRuntime(harness);

    handle.pushMessage(
      initMessage('sess-1', 'claude-opus-4', 'default', {
        slash_commands: ['help', 'exit', 'review'],
        terminal_slash_commands: ['exit'],
      }),
    );
    await waitUntil(() => harness.collector.commands.length > 0);

    expect(harness.collector.commands.at(-1)).toEqual([
      { name: 'help', description: '' },
      { name: 'review', description: '' },
    ]);
    expect(harness.collector.errors).toEqual([]);
  });

  it('replaces commands on system/commands_changed with terminal filtering', async () => {
    const harness = createHarness();
    const handle = await startRuntime(harness);
    handle.pushMessage(
      initMessage('sess-1', 'claude-opus-4', 'default', {
        slash_commands: ['help'],
        terminal_slash_commands: ['exit'],
      }),
    );
    await waitUntil(() => harness.runtime.model === 'claude-opus-4');
    await waitUntil(() => harness.collector.commands.length > 0);

    handle.pushMessage({
      type: 'system',
      subtype: 'commands_changed',
      commands: [
        { name: 'review', description: 'Review code', argumentHint: '' },
        { name: 'exit', description: 'Exit CLI', argumentHint: '' },
      ],
      uuid: 'cc-1',
      session_id: 'sess-1',
    } as unknown as SDKMessage);
    await waitUntil(
      () =>
        harness.collector.commands.at(-1)?.length === 1 &&
        harness.collector.commands.at(-1)?.[0]?.name === 'review',
    );

    expect(harness.collector.commands.at(-1)).toEqual([
      { name: 'review', description: 'Review code' },
    ]);
  });

  it('emits system notes for local_command_output, informational, and compact_boundary', async () => {
    const harness = createHarness();
    const handle = await startRuntime(harness);

    handle.pushMessage({
      type: 'system',
      subtype: 'local_command_output',
      content: '/help output',
      uuid: 'lc-1',
      session_id: 'sess-1',
    } as unknown as SDKMessage);
    handle.pushMessage({
      type: 'system',
      subtype: 'informational',
      content: 'careful',
      level: 'warning',
      uuid: 'info-1',
      session_id: 'sess-1',
    } as unknown as SDKMessage);
    handle.pushMessage({
      type: 'system',
      subtype: 'informational',
      content: 'just info',
      level: 'suggestion',
      uuid: 'info-2',
      session_id: 'sess-1',
    } as unknown as SDKMessage);
    handle.pushMessage({
      type: 'system',
      subtype: 'compact_boundary',
      compact_metadata: { trigger: 'manual', pre_tokens: 10 },
      uuid: 'cb-1',
      session_id: 'sess-1',
    } as unknown as SDKMessage);
    await waitUntil(() => harness.collector.systemNotes.length === 4);

    expect(harness.collector.systemNotes).toEqual([
      { kind: 'system', id: 'lc-1', text: '/help output', level: 'info' },
      { kind: 'system', id: 'info-1', text: 'careful', level: 'warning' },
      { kind: 'system', id: 'info-2', text: 'just info', level: 'info' },
      { kind: 'system', id: 'cb-1', text: '上下文已压缩', level: 'info' },
    ]);
  });

  it('handles conversation_reset by updating the expected id and notifying the callback', async () => {
    const harness = createHarness();
    const handle = await startRuntime(harness);

    handle.pushMessage({
      type: 'conversation_reset',
      new_conversation_id: 'conv-new',
      uuid: 'cr-1',
      session_id: 'sess-1',
    } as unknown as SDKMessage);
    await waitUntil(() => harness.collector.resets.length === 1);
    expect(harness.collector.resets).toEqual(['conv-new']);

    handle.pushMessage(initMessage('conv-new', 'claude-opus-4', 'default'));
    await waitUntil(() => harness.runtime.model === 'claude-opus-4');

    expect(harness.collector.errors).toEqual([]);
    expect(harness.runtime.status).not.toBe('error');
  });

  it('emits normalized assistant, tool_result, and stream delta callbacks and ignores subagent/echoed content', async () => {
    const harness = createHarness();
    const handle = await startRuntime(harness);

    handle.pushMessage(
      assistantMessage(
        'a1',
        [
          { type: 'text', text: 'hello' },
          { type: 'thinking', thinking: 'deep' },
          { type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'ls' } },
        ],
        { timestamp: '2026-12-14T10:00:00.000Z' },
      ),
    );
    handle.pushMessage(
      assistantMessage('a-sub', [{ type: 'text', text: 'sub' }], {
        parent_tool_use_id: 'tool-9',
      }),
    );
    handle.pushMessage(
      userToolResultMessage([
        { type: 'text', text: 'echoed user text' },
        { type: 'tool_result', tool_use_id: 'tu1', content: 'ok', is_error: false },
      ]),
    );
    handle.pushMessage(
      userToolResultMessage(
        [{ type: 'tool_result', tool_use_id: 'tu2', content: 'sub result' }],
        'tool-9',
      ),
    );
    handle.pushMessage(streamEvent({ type: 'message_start', message: { id: 'msg_1' } }));
    handle.pushMessage(
      streamEvent({
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: 'hel' },
      }),
    );
    handle.pushMessage(
      streamEvent({
        type: 'content_block_delta',
        index: 1,
        delta: { type: 'thinking_delta', thinking: 'think' },
      }),
    );

    await waitUntil(
      () =>
        harness.collector.assistants.length === 1 &&
        harness.collector.toolResults.length === 1 &&
        harness.collector.deltas.length === 2,
    );

    expect(harness.collector.assistants).toEqual([
      {
        kind: 'assistant',
        id: 'a1',
        timestamp: '2026-12-14T10:00:00.000Z',
        blocks: [
          { type: 'text', text: 'hello' },
          { type: 'thinking', text: 'deep' },
          { type: 'tool_use', toolUseId: 'tu1', name: 'Bash', input: { command: 'ls' } },
        ],
      },
    ]);
    expect(harness.collector.toolResults).toEqual([
      {
        kind: 'tool_result',
        id: 'tool_result:tu1',
        toolUseId: 'tu1',
        content: 'ok',
        isError: false,
        truncated: false,
      },
    ]);
    expect(harness.collector.deltas).toEqual([
      { messageId: 'msg_1', blockIndex: 0, blockType: 'text', text: 'hel' },
      { messageId: 'msg_1', blockIndex: 1, blockType: 'thinking', text: 'think' },
    ]);
    expect(harness.collector.users).toHaveLength(1);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(harness.collector.assistants).toHaveLength(1);
    expect(harness.collector.toolResults).toHaveLength(1);
  });

  it('emits onError for assistant.error without changing status', async () => {
    const harness = createHarness();
    const handle = await startRuntime(harness);

    handle.pushMessage(
      assistantMessage('a-err', [{ type: 'text', text: 'error text' }], { error: 'rate_limit' }),
    );
    await waitUntil(() => harness.collector.errors.length === 1);

    expect(harness.collector.errors[0]).toEqual({ message: 'rate_limit', retryable: true });
    expect(harness.runtime.status).toBe('running');
    expect(harness.collector.assistants).toHaveLength(1);
  });

  it('release closes the input, ends the fake iterator, and a later release is a no-op', async () => {
    const harness = createHarness();
    const sdk = harness.sdk as RecordingSdkAdapter;
    const handle = await startRuntime(harness);
    const abortController = sdk.inputs[0]!.options.abortController;
    const abortSpy = vi.spyOn(abortController, 'abort');

    await harness.runtime.release();

    expect(harness.runtime.runtimeActive).toBe(false);
    expect(abortController.signal.aborted).toBe(true);
    expect(abortSpy).toHaveBeenCalledTimes(1);
    const iterator = handle[Symbol.asyncIterator]();
    await expect(iterator.next()).resolves.toMatchObject({ done: true });

    await expect(harness.runtime.release()).resolves.toBeUndefined();
    expect(abortSpy).toHaveBeenCalledTimes(1);
    expect(harness.collector.errors).toEqual([]);
  });

  it('marks error and cancels pending permissions when the iterator ends without release', async () => {
    const harness = createHarness();
    const handle = await startRuntime(harness);
    void handle.requestPermission('Bash', { command: 'ls' }, permissionAsk());
    await waitUntil(() => harness.runtime.status === 'waiting_permission');
    await harness.runtime.sendPrompt('queued', 'client-2');
    expect(harness.runtime.queuedCount).toBe(1);

    handle.finish();
    await waitUntil(() => harness.runtime.status === 'error');

    expect(harness.runtime.runtimeActive).toBe(false);
    expect(harness.runtime.queuedCount).toBe(0);
    expect(harness.permissions.cancelledSessions).toEqual(['sess-1']);
    expect(harness.collector.errors).toEqual([
      { message: 'SDK 会话进程意外结束', retryable: true },
    ]);
    expect(harness.collector.states.at(-1)).toMatchObject({
      status: 'error',
      queuedCount: 0,
      runtimeActive: false,
    });
  });

  it('does not mark error or cancel permissions when the iterator ends after release', async () => {
    const harness = createHarness();
    const handle = await startRuntime(harness);
    void handle.requestPermission('Bash', { command: 'ls' }, permissionAsk());
    await waitUntil(() => harness.runtime.status === 'waiting_permission');

    await harness.runtime.release();
    handle.finish();
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(harness.runtime.status).not.toBe('error');
    expect(harness.runtime.runtimeActive).toBe(false);
    expect(harness.collector.errors).toEqual([]);
    expect(harness.permissions.cancelledSessions).toEqual([]);
  });

  it('release waits up to five seconds for the iterator before aborting the controller', async () => {
    vi.useFakeTimers();
    try {
      let capturedOptions: RuntimeQueryOptions | undefined;
      const stuckSdk: Pick<SdkAdapter, 'startQuery'> = {
        startQuery(input: RuntimeQueryInput): RuntimeQueryHandle {
          capturedOptions = input.options;
          return {
            [Symbol.asyncIterator](): AsyncIterator<SDKMessage> {
              return {
                next: () => new Promise<IteratorResult<SDKMessage>>(() => {}),
              };
            },
            async interrupt() {},
            async setModel() {},
            async setPermissionMode() {
              return undefined;
            },
          };
        },
      };
      const permissions = new FakePermissions();
      const collector = createCollector();
      const runtime = new SessionRuntime({
        sessionId: 'sess-1',
        cwd: 'C:/project',
        permissionMode: 'default',
        sdk: stuckSdk,
        permissions,
        callbacks: collector.callbacks,
        now: () => 1000,
      });

      await runtime.sendPrompt('hi', 'c1');
      let released = false;
      const releasePromise = runtime.release().then(() => {
        released = true;
      });

      await vi.advanceTimersByTimeAsync(4999);
      expect(released).toBe(false);
      expect(capturedOptions?.abortController.signal.aborted).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      await releasePromise;
      expect(released).toBe(true);
      expect(capturedOptions?.abortController.signal.aborted).toBe(true);
      expect(runtime.runtimeActive).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('handles startQuery throwing without rejecting sendPrompt', async () => {
    const sdk = new ThrowingSdkAdapter();
    const harness = createHarness({ sdk });

    const result = await harness.runtime.sendPrompt('hello', 'client-1');

    expect(result).toEqual({ queued: false });
    expect(harness.runtime.status).toBe('error');
    expect(harness.runtime.runtimeActive).toBe(false);
    expect(harness.runtime.queuedCount).toBe(0);
    expect(harness.collector.errors).toEqual([
      {
        message:
          '无法启动 SDK 会话：spawn ENOENT。请检查本地代理与 ~/.claude/settings.json，并运行 claude -p "hi" 自检。',
        retryable: true,
      },
    ]);
    expect(harness.permissions.cancelledSessions).toEqual(['sess-1']);
    expect(harness.collector.states.at(-1)).toMatchObject({
      status: 'error',
      queuedCount: 0,
      runtimeActive: false,
    });
  });

  it('applies setModel and setPermissionMode to the query handle and emits updated state', async () => {
    const harness = createHarness();
    const handle = await startRuntime(harness);
    const modelSpy = vi.spyOn(handle, 'setModel');
    const modeSpy = vi.spyOn(handle, 'setPermissionMode');

    await harness.runtime.setModel('opus');
    expect(modelSpy).toHaveBeenCalledWith('opus');
    expect(harness.runtime.model).toBe('opus');
    expect(harness.collector.states.at(-1)).toMatchObject({ model: 'opus' });

    await harness.runtime.setModel(null);
    expect(modelSpy).toHaveBeenLastCalledWith(undefined);
    expect(harness.runtime.model).toBeUndefined();

    await harness.runtime.setPermissionMode('plan');
    expect(modeSpy).toHaveBeenCalledWith('plan');
    expect(harness.runtime.permissionMode).toBe('plan');
    expect(harness.collector.states.at(-1)).toMatchObject({ permissionMode: 'plan' });
  });

  it('updates lastActivityAt via now() on prompts and results', async () => {
    let clock = 1000;
    const harness = createHarness({ now: () => clock });
    const sdk = harness.sdk as RecordingSdkAdapter;
    expect(harness.runtime.lastActivityAt).toBe(1000);

    clock = 2000;
    await harness.runtime.sendPrompt('hello', 'client-1');
    expect(harness.runtime.lastActivityAt).toBe(2000);
    await waitUntil(() => sdk.queries[0]!.receivedPrompts.length === 1);

    clock = 3000;
    sdk.queries[0]!.pushMessage(successResult({ uuid: 'res-1' }));
    await waitUntil(() => harness.collector.results.length === 1);
    expect(harness.runtime.lastActivityAt).toBe(3000);
  });
});
