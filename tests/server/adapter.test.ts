import { describe, expect, it, vi } from 'vitest';
import type {
  Options,
  PermissionResult,
  PermissionUpdate,
  Query,
  SDKMessage,
  SDKSessionInfo,
  SDKUserMessage,
  SessionMessage,
} from '@anthropic-ai/claude-agent-sdk';
import {
  createSdkAdapter,
  type CanUseToolAsk,
  type CanUseToolHandler,
  type RuntimeQueryInput,
} from '../../server/sdk/adapter';
import { FakeSdkAdapter } from '../helpers/fake-sdk';

type QueryParams = { prompt: string | AsyncIterable<SDKUserMessage>; options?: Options };

function createFakeQuery(captured: QueryParams[]): (params: QueryParams) => Query {
  return (params: QueryParams): Query => {
    captured.push(params);
    async function* empty(): AsyncGenerator<SDKMessage, void> {
      // The adapter test only inspects the forwarded options and canUseTool wrapper.
    }
    const generator = empty();
    const fake = {
      [Symbol.asyncIterator]: () => generator[Symbol.asyncIterator](),
      next: generator.next.bind(generator),
      return: generator.return.bind(generator),
      throw: generator.throw.bind(generator),
      interrupt: vi.fn(async () => undefined),
      setModel: vi.fn(async () => undefined),
      setPermissionMode: vi.fn(async () => ({ mode: 'default' as const })),
      close: vi.fn(),
    };
    return fake as unknown as Query;
  };
}

function createPromptQueue(): {
  push(msg: SDKUserMessage): void;
  close(): void;
  iterate(): AsyncGenerator<SDKUserMessage, void>;
} {
  const items: SDKUserMessage[] = [];
  let closed = false;
  let wake: (() => void) | null = null;
  const notify = (): void => {
    const resolve = wake;
    wake = null;
    resolve?.();
  };
  return {
    push(msg) {
      items.push(msg);
      notify();
    },
    close() {
      closed = true;
      notify();
    },
    async *iterate() {
      for (;;) {
        if (items.length > 0) {
          yield items.shift() as SDKUserMessage;
          continue;
        }
        if (closed) {
          return;
        }
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    },
  };
}

async function waitUntil(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 100; i += 1) {
    if (predicate()) {
      return;
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error('waitUntil timed out');
}

function userPrompt(): SDKUserMessage {
  return {
    type: 'user',
    uuid: '11111111-1111-4111-8111-111111111111',
    message: { role: 'user', content: 'hello' },
    parent_tool_use_id: null,
  } as unknown as SDKUserMessage;
}

describe('createSdkAdapter', () => {
  it('maps runtime query options to production SDK options', () => {
    const captured: QueryParams[] = [];
    const adapter = createSdkAdapter({
      query: createFakeQuery(captured),
      listSessions: async () => [],
      getSessionInfo: async () => undefined,
      getSessionMessages: async () => [],
    });
    const abortController = new AbortController();
    const handler = vi.fn<CanUseToolHandler>(async () => ({ behavior: 'allow' }));
    async function* promptIterable(): AsyncGenerator<SDKUserMessage> {
      yield userPrompt();
    }
    const prompt = promptIterable();

    const handle = adapter.startQuery({
      prompt,
      options: {
        cwd: 'C:/repo/project',
        resume: 'resume-session-id',
        sessionId: 'preassigned-session-id',
        model: 'opus',
        permissionMode: 'plan',
        canUseTool: handler,
        abortController,
      },
    });

    expect(handle[Symbol.asyncIterator]).toBeTypeOf('function');
    expect(captured).toHaveLength(1);
    const params = captured[0] as QueryParams;
    expect(params.prompt).toBe(prompt);
    const options = params.options as Options;
    expect(options.systemPrompt).toEqual({ type: 'preset', preset: 'claude_code' });
    expect(options.includePartialMessages).toBe(true);
    expect(options.cwd).toBe('C:/repo/project');
    expect(options.resume).toBe('resume-session-id');
    expect(options.sessionId).toBe('preassigned-session-id');
    expect(options.model).toBe('opus');
    expect(options.permissionMode).toBe('plan');
    expect(options.abortController).toBe(abortController);
    expect(options.allowDangerouslySkipPermissions).toBe(true);
    expect(options.settingSources).toBeUndefined();
    expect(options && 'settingSources' in options).toBe(false);
  });

  it('exposes the underlying query supportedCommands method through the returned handle', async () => {
    const commands = [{ name: 'review', description: 'Review code', argumentHint: '' }];
    const supportedCommands = vi.fn(async () => commands);
    const fakeQuery = {
      [Symbol.asyncIterator]: () => ({
        next: () => new Promise<IteratorResult<SDKMessage>>(() => {}),
      }),
      interrupt: vi.fn(async () => undefined),
      setModel: vi.fn(async () => undefined),
      setPermissionMode: vi.fn(async () => ({ mode: 'default' as const })),
      supportedCommands,
    } as unknown as Query;
    const adapter = createSdkAdapter({
      query: () => fakeQuery,
      listSessions: async () => [],
      getSessionInfo: async () => undefined,
      getSessionMessages: async () => [],
    });
    const handle = adapter.startQuery({
      prompt: (async function* empty(): AsyncGenerator<SDKUserMessage> {})(),
      options: {
        cwd: 'C:/proj',
        permissionMode: 'default',
        canUseTool: vi.fn<CanUseToolHandler>(async () => null),
        abortController: new AbortController(),
      },
    });

    expect(handle.supportedCommands).toBeTypeOf('function');
    await expect(handle.supportedCommands?.()).resolves.toEqual(commands);
    expect(supportedCommands).toHaveBeenCalledTimes(1);
  });

  it('wraps canUseTool: forwards ask fields and input, and returns the handler result', async () => {
    const captured: QueryParams[] = [];
    const adapter = createSdkAdapter({ query: createFakeQuery(captured) });
    const abortController = new AbortController();
    const expected: PermissionResult = { behavior: 'allow', updatedInput: { approved: true } };
    const handler = vi.fn<CanUseToolHandler>(async () => expected);
    async function* promptIterable(): AsyncGenerator<SDKUserMessage> {
      yield userPrompt();
    }

    adapter.startQuery({
      prompt: promptIterable(),
      options: {
        cwd: 'C:/repo/project',
        permissionMode: 'default',
        canUseTool: handler,
        abortController,
      },
    });

    const options = (captured[0] as QueryParams).options as Options;
    const canUseTool = options.canUseTool;
    expect(canUseTool).toBeTypeOf('function');
    if (!canUseTool) {
      return;
    }
    const signal = new AbortController().signal;
    const suggestions: PermissionUpdate[] = [
      { type: 'addRules', rules: [{ toolName: 'Bash' }], behavior: 'allow', destination: 'session' },
    ];
    const wrappedResult = await canUseTool('Bash', { command: 'npm test' }, {
      signal,
      suggestions,
      blockedPath: 'C:/secret',
      decisionReason: 'needs approval',
      title: '运行 npm test？',
      displayName: '运行命令',
      description: '执行测试套件',
      defaultToNo: true,
      requestId: 'req-1',
      toolUseID: 'tool-1',
    });

    expect(wrappedResult).toBe(expected);
    expect(handler).toHaveBeenCalledTimes(1);
    const call = handler.mock.calls[0];
    expect(call?.[0]).toBe('Bash');
    expect(call?.[1]).toEqual({ command: 'npm test' });
    expect(call?.[2]).toMatchObject({
      requestId: 'req-1',
      toolUseID: 'tool-1',
      signal,
      suggestions,
      blockedPath: 'C:/secret',
      decisionReason: 'needs approval',
      title: '运行 npm test？',
      displayName: '运行命令',
      description: '执行测试套件',
      defaultToNo: true,
    });
  });
});

describe('FakeSdkAdapter', () => {
  it('delegates list/info/messages to seeded values with programmatic filtering and paging', async () => {
    const sdk = new FakeSdkAdapter();
    const external: SDKSessionInfo = {
      sessionId: 'ext1',
      summary: 'External session',
      lastModified: 100,
      cwd: 'C:/proj',
    };
    const internal = {
      sessionId: 'int1',
      summary: 'Internal session',
      lastModified: 200,
      programmatic: true,
    };
    sdk.sessions = [external, internal];
    const history = [
      {
        type: 'user',
        uuid: 'u1',
        session_id: 'ext1',
        parent_tool_use_id: null,
        parent_agent_id: null,
        message: { role: 'user', content: [{ type: 'text', text: 'one' }] },
      },
      {
        type: 'assistant',
        uuid: 'a1',
        session_id: 'ext1',
        parent_tool_use_id: null,
        parent_agent_id: null,
        message: { role: 'assistant', content: [{ type: 'text', text: 'two' }] },
      },
    ] as unknown as SessionMessage[];
    sdk.messages = { ext1: history };

    expect(await sdk.listSessions()).toEqual([external, internal]);
    expect(await sdk.listSessions({ includeProgrammatic: true })).toEqual([external, internal]);
    expect(await sdk.listSessions({ includeProgrammatic: false })).toEqual([external]);
    expect(await sdk.getSessionInfo('ext1')).toEqual(external);
    expect(await sdk.getSessionInfo('int1')).toEqual(internal);
    expect(await sdk.getSessionInfo('missing')).toBeUndefined();
    expect(await sdk.getSessionMessages('ext1')).toEqual(history);
    expect(await sdk.getSessionMessages('ext1', { offset: 1, limit: 1 })).toEqual([history[1]]);
    expect(await sdk.getSessionMessages('ext1', { limit: 1 })).toEqual([history[0]]);
    expect(await sdk.getSessionMessages('ext1', { offset: 5 })).toEqual([]);
    expect(await sdk.getSessionMessages('missing')).toEqual([]);
  });

  it('records consumed prompts, invokes canUseTool, and auto-ends when the prompt stream closes', async () => {
    const sdk = new FakeSdkAdapter();
    const permissionResult: PermissionResult = { behavior: 'deny', message: 'no' };
    const handler = vi.fn<CanUseToolHandler>(async () => permissionResult);
    const queue = createPromptQueue();
    const input: RuntimeQueryInput = {
      prompt: queue.iterate(),
      options: {
        cwd: 'C:/proj',
        permissionMode: 'default',
        canUseTool: handler,
        abortController: new AbortController(),
      },
    };
    sdk.startQuery(input);
    const handle = sdk.queries[0]!;
    expect(sdk.queries).toEqual([handle]);
    expect(sdk.queries[0]).toBe(handle);

    const msg = userPrompt();
    queue.push(msg);
    await waitUntil(() => handle.receivedPrompts.length === 1);
    expect(handle.receivedPrompts[0]).toBe(msg);

    const ask: CanUseToolAsk = {
      requestId: 'req-1',
      toolUseID: 'tool-1',
      signal: new AbortController().signal,
    };
    await expect(handle.requestPermission('Bash', { command: 'ls' }, ask)).resolves.toBe(permissionResult);
    expect(handler).toHaveBeenCalledWith('Bash', { command: 'ls' }, ask);

    const iterator = handle[Symbol.asyncIterator]();
    const pending = iterator.next();
    queue.close();
    await expect(pending).resolves.toMatchObject({ done: true });
  });

  it('drains queued messages in order and finish() forces the iterator to end immediately', async () => {
    const sdk = new FakeSdkAdapter();
    const queue = createPromptQueue();
    const handler = vi.fn<CanUseToolHandler>(async () => null);
    const handle = sdk.startQuery({
      prompt: queue.iterate(),
      options: {
        cwd: 'C:/proj',
        permissionMode: 'default',
        canUseTool: handler,
        abortController: new AbortController(),
      },
    });
    const fakeHandle = sdk.queries[0]!;
    await handle.setModel('sonnet');
    await expect(handle.setPermissionMode('plan')).resolves.toEqual({ mode: 'plan' });
    await handle.interrupt();

    const msg1 = { type: 'assistant', uuid: 'm1' } as unknown as SDKMessage;
    const msg2 = { type: 'assistant', uuid: 'm2' } as unknown as SDKMessage;
    fakeHandle.pushMessage(msg1);
    fakeHandle.pushMessage(msg2);
    const iterator = handle[Symbol.asyncIterator]();
    await expect(iterator.next()).resolves.toMatchObject({ done: false, value: msg1 });
    await expect(iterator.next()).resolves.toMatchObject({ done: false, value: msg2 });

    const pending = iterator.next();
    fakeHandle.finish();
    await expect(pending).resolves.toMatchObject({ done: true });
    queue.close();

    const sdk2 = new FakeSdkAdapter();
    const queue2 = createPromptQueue();
    sdk2.startQuery({
      prompt: queue2.iterate(),
      options: {
        cwd: 'C:/proj',
        permissionMode: 'default',
        canUseTool: handler,
        abortController: new AbortController(),
      },
    });
    const handle2 = sdk2.queries[0]!;
    handle2.pushMessage(msg1);
    handle2.finish();
    await expect(handle2[Symbol.asyncIterator]().next()).resolves.toMatchObject({ done: true });
    queue2.close();
  });
});
