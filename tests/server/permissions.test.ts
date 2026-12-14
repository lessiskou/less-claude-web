import { describe, expect, it } from 'vitest';
import type { PermissionUpdate } from '@anthropic-ai/claude-agent-sdk';
import type { ServerEvent } from '../../shared/types';
import type { ToolPermissionParams } from '../../server/runtime/runtime';
import { PermissionBroker } from '../../server/permissions';

type PermissionRequestEvent = Extract<ServerEvent, { type: 'permission_request' }>;
type QuestionRequestEvent = Extract<ServerEvent, { type: 'question_request' }>;
type PermissionResolvedEvent = Extract<ServerEvent, { type: 'permission_resolved' }>;

const RAW_QUESTIONS = [
  {
    question: 'Which database?',
    header: 'Database',
    options: [
      { label: 'Postgres', description: 'Relational' },
      { label: 'SQLite', description: 'Embedded', preview: 'file.db' },
    ],
    multiSelect: false,
  },
  {
    question: 'Which features?',
    options: [{ label: 'Auth' }, { label: 'Search', description: 'Full text search' }],
    multiSelect: true,
    extraField: 'kept-in-original',
  },
];

const NORMALIZED_QUESTIONS = [
  {
    question: 'Which database?',
    header: 'Database',
    options: [
      { label: 'Postgres', description: 'Relational' },
      { label: 'SQLite', description: 'Embedded', preview: 'file.db' },
    ],
    multiSelect: false,
  },
  {
    question: 'Which features?',
    header: '',
    options: [
      { label: 'Auth', description: '' },
      { label: 'Search', description: 'Full text search' },
    ],
    multiSelect: true,
  },
];

const SUGGESTIONS: PermissionUpdate[] = [
  {
    type: 'addRules',
    rules: [{ toolName: 'Bash', ruleContent: 'npm test' }],
    behavior: 'allow',
    destination: 'session',
  },
];

interface Harness {
  broker: PermissionBroker;
  events: ServerEvent[];
}

function createHarness(now: () => number = () => 1_000): Harness {
  const events: ServerEvent[] = [];
  const broker = new PermissionBroker({
    emit: (event) => {
      events.push(event);
    },
    now,
  });
  return { broker, events };
}

function makeParams(overrides: Partial<ToolPermissionParams> = {}): ToolPermissionParams {
  const { signal, ...rest } = overrides;
  return {
    sessionId: 'session-1',
    toolName: 'Bash',
    input: { command: 'npm test' },
    requestId: 'req-1',
    toolUseId: 'tool-1',
    ...rest,
    signal: signal ?? new AbortController().signal,
  };
}

function makeAskParams(overrides: Partial<ToolPermissionParams> = {}): ToolPermissionParams {
  return makeParams({
    toolName: 'AskUserQuestion',
    input: { questions: RAW_QUESTIONS },
    requestId: 'q-1',
    toolUseId: 'tool-q',
    ...overrides,
  });
}

function permissionRequests(events: ServerEvent[]): PermissionRequestEvent[] {
  return events.filter((event): event is PermissionRequestEvent => event.type === 'permission_request');
}

function questionRequests(events: ServerEvent[]): QuestionRequestEvent[] {
  return events.filter((event): event is QuestionRequestEvent => event.type === 'question_request');
}

function resolvedEvents(events: ServerEvent[]): PermissionResolvedEvent[] {
  return events.filter((event): event is PermissionResolvedEvent => event.type === 'permission_resolved');
}

describe('PermissionBroker', () => {
  it('emits permission_request for a Bash tool and resolves allow', async () => {
    const { broker, events } = createHarness();
    const pending = broker.handleToolPermission(makeParams());

    expect(events).toEqual([
      {
        type: 'permission_request',
        sessionId: 'session-1',
        request: {
          requestId: 'req-1',
          sessionId: 'session-1',
          toolUseId: 'tool-1',
          toolName: 'Bash',
          canAllowForSession: false,
          detail: { kind: 'bash', command: 'npm test' },
          createdAt: 1_000,
        },
      },
    ]);
    expect(broker.getPendingPermissions()).toHaveLength(1);
    expect(broker.getPendingQuestions()).toEqual([]);

    expect(
      broker.resolvePermission({
        sessionId: 'session-1',
        requestId: 'req-1',
        decision: { decision: 'allow' },
      }),
    ).toBe(true);

    await expect(pending).resolves.toEqual({ behavior: 'allow' });
    expect(events).toHaveLength(2);
    expect(events[1]).toEqual({
      type: 'permission_resolved',
      sessionId: 'session-1',
      requestId: 'req-1',
      outcome: 'allow',
    });
    expect(broker.getPendingPermissions()).toEqual([]);
  });

  it('forwards optional request metadata when provided', async () => {
    const { broker, events } = createHarness();
    const pending = broker.handleToolPermission(
      makeParams({
        toolName: 'Write',
        input: { file_path: 'C:/repo/out.txt', content: 'hello' },
        title: '写入文件',
        description: 'Write output.txt',
        decisionReason: 'File is outside the working directory',
        blockedPath: 'C:/repo/out.txt',
      }),
    );

    const request = permissionRequests(events)[0]?.request;
    expect(request).toEqual({
      requestId: 'req-1',
      sessionId: 'session-1',
      toolUseId: 'tool-1',
      toolName: 'Write',
      title: '写入文件',
      description: 'Write output.txt',
      decisionReason: 'File is outside the working directory',
      blockedPath: 'C:/repo/out.txt',
      canAllowForSession: false,
      detail: {
        kind: 'write',
        filePath: 'C:/repo/out.txt',
        contentPreview: 'hello',
        truncated: false,
      },
      createdAt: 1_000,
    });

    broker.resolvePermission({
      sessionId: 'session-1',
      requestId: 'req-1',
      decision: { decision: 'allow' },
    });
    await pending;
  });

  it('uses a custom now() clock for createdAt', () => {
    const { broker, events } = createHarness(() => 123_456);
    void broker.handleToolPermission(makeParams());
    expect(permissionRequests(events)[0]?.request.createdAt).toBe(123_456);
  });

  it('maps deny reasons and falls back to the default message for blank reasons', async () => {
    const { broker, events } = createHarness();

    const withReason = broker.handleToolPermission(makeParams({ requestId: 'deny-reason' }));
    expect(
      broker.resolvePermission({
        sessionId: 'session-1',
        requestId: 'deny-reason',
        decision: { decision: 'deny', message: '  Command is too risky  ' },
      }),
    ).toBe(true);
    await expect(withReason).resolves.toEqual({ behavior: 'deny', message: 'Command is too risky' });

    const blankReason = broker.handleToolPermission(makeParams({ requestId: 'deny-blank' }));
    expect(
      broker.resolvePermission({
        sessionId: 'session-1',
        requestId: 'deny-blank',
        decision: { decision: 'deny', message: '   ' },
      }),
    ).toBe(true);
    await expect(blankReason).resolves.toEqual({
      behavior: 'deny',
      message: '用户拒绝了此操作。',
    });

    const missingReason = broker.handleToolPermission(makeParams({ requestId: 'deny-missing' }));
    expect(
      broker.resolvePermission({
        sessionId: 'session-1',
        requestId: 'deny-missing',
        decision: { decision: 'deny' },
      }),
    ).toBe(true);
    await expect(missingReason).resolves.toEqual({
      behavior: 'deny',
      message: '用户拒绝了此操作。',
    });

    expect(
      resolvedEvents(events).map((event) => ({
        requestId: event.requestId,
        outcome: event.outcome,
      })),
    ).toEqual([
      { requestId: 'deny-reason', outcome: 'deny' },
      { requestId: 'deny-blank', outcome: 'deny' },
      { requestId: 'deny-missing', outcome: 'deny' },
    ]);
  });

  it('returns updatedPermissions for allow_session with suggestions and falls back to plain allow without suggestions', async () => {
    const { broker, events } = createHarness();

    const withSuggestions = broker.handleToolPermission(
      makeParams({ requestId: 'allow-session', suggestions: SUGGESTIONS }),
    );
    expect(permissionRequests(events)[0]?.request.canAllowForSession).toBe(true);
    expect(
      broker.resolvePermission({
        sessionId: 'session-1',
        requestId: 'allow-session',
        decision: { decision: 'allow_session' },
      }),
    ).toBe(true);
    await expect(withSuggestions).resolves.toEqual({
      behavior: 'allow',
      updatedPermissions: SUGGESTIONS,
    });

    const withoutSuggestions = broker.handleToolPermission(makeParams({ requestId: 'no-suggestions' }));
    expect(permissionRequests(events)[1]?.request.canAllowForSession).toBe(false);
    expect(
      broker.resolvePermission({
        sessionId: 'session-1',
        requestId: 'no-suggestions',
        decision: { decision: 'allow_session' },
      }),
    ).toBe(true);
    await expect(withoutSuggestions).resolves.toEqual({ behavior: 'allow' });

    const emptySuggestions = broker.handleToolPermission(
      makeParams({ requestId: 'empty-suggestions', suggestions: [] }),
    );
    expect(permissionRequests(events)[2]?.request.canAllowForSession).toBe(false);
    expect(
      broker.resolvePermission({
        sessionId: 'session-1',
        requestId: 'empty-suggestions',
        decision: { decision: 'allow_session' },
      }),
    ).toBe(true);
    await expect(emptySuggestions).resolves.toEqual({ behavior: 'allow' });

    expect(
      resolvedEvents(events).map((event) => ({
        requestId: event.requestId,
        outcome: event.outcome,
      })),
    ).toEqual([
      { requestId: 'allow-session', outcome: 'allow_session' },
      { requestId: 'no-suggestions', outcome: 'allow' },
      { requestId: 'empty-suggestions', outcome: 'allow' },
    ]);
  });

  it('allows only the first resolution and ignores a second response', async () => {
    const { broker, events } = createHarness();
    const pending = broker.handleToolPermission(makeParams());

    expect(
      broker.resolvePermission({
        sessionId: 'session-1',
        requestId: 'req-1',
        decision: { decision: 'allow' },
      }),
    ).toBe(true);
    expect(
      broker.resolvePermission({
        sessionId: 'session-1',
        requestId: 'req-1',
        decision: { decision: 'deny', message: 'late' },
      }),
    ).toBe(false);
    expect(
      broker.resolvePermission({
        sessionId: 'session-other',
        requestId: 'req-1',
        decision: { decision: 'allow' },
      }),
    ).toBe(false);

    await expect(pending).resolves.toEqual({ behavior: 'allow' });
    expect(resolvedEvents(events)).toEqual([
      {
        type: 'permission_resolved',
        sessionId: 'session-1',
        requestId: 'req-1',
        outcome: 'allow',
      },
    ]);
  });

  it('emits a question_request for AskUserQuestion and resolves answers with the original questions', async () => {
    const { broker, events } = createHarness();
    const pending = broker.handleToolPermission(makeAskParams());

    expect(events).toEqual([
      {
        type: 'question_request',
        sessionId: 'session-1',
        request: {
          requestId: 'q-1',
          sessionId: 'session-1',
          toolUseId: 'tool-q',
          questions: NORMALIZED_QUESTIONS,
          createdAt: 1_000,
        },
      },
    ]);
    expect(permissionRequests(events)).toEqual([]);
    expect(questionRequests(events)).toHaveLength(1);
    expect(broker.getPendingQuestions()).toHaveLength(1);
    expect(broker.getPendingPermissions()).toEqual([]);

    const answers = {
      'Which database?': 'Postgres',
      'Which features?': 'Auth, Search',
    };
    expect(broker.resolveQuestion({ sessionId: 'session-1', requestId: 'q-1', answers })).toBe(true);

    await expect(pending).resolves.toEqual({
      behavior: 'allow',
      updatedInput: { questions: RAW_QUESTIONS, answers },
    });
    const result = await pending;
    if (result?.behavior !== 'allow') {
      throw new Error('expected allow result');
    }
    expect(result.updatedInput?.questions).toEqual(RAW_QUESTIONS);
    expect(result.updatedInput?.answers).toEqual({
      'Which database?': 'Postgres',
      'Which features?': 'Auth, Search',
    });

    expect(events[1]).toEqual({
      type: 'permission_resolved',
      sessionId: 'session-1',
      requestId: 'q-1',
      outcome: 'allow',
    });
    expect(broker.getPendingQuestions()).toEqual([]);
  });

  it('denies invalid AskUserQuestion input with the expected message and emits no card', async () => {
    const { broker, events } = createHarness();
    const result = await broker.handleToolPermission(
      makeAskParams({
        requestId: 'bad-question',
        input: { questions: [{ question: 'Missing options?', header: 'H', options: [] }] },
      }),
    );

    expect(result).toEqual({ behavior: 'deny', message: '无法解析问题请求。' });
    expect(events).toEqual([]);
    expect(broker.getPendingPermissions()).toEqual([]);
    expect(broker.getPendingQuestions()).toEqual([]);

    const missingInput = await broker.handleToolPermission(
      makeAskParams({ requestId: 'bad-question-2', input: {} }),
    );
    expect(missingInput).toEqual({ behavior: 'deny', message: '无法解析问题请求。' });
    expect(events).toEqual([]);
  });

  it('keeps a request pending with no clients connected until resolved', async () => {
    const { broker, events } = createHarness();
    const pending = broker.handleToolPermission(makeParams());

    let settled = false;
    const observed = pending.then(() => {
      settled = true;
      return 'resolved';
    });
    const race = await Promise.race([
      observed,
      new Promise<'pending'>((resolve) => {
        setTimeout(() => resolve('pending'), 25);
      }),
    ]);

    expect(race).toBe('pending');
    expect(settled).toBe(false);
    expect(broker.getPendingPermissions().map((request) => request.requestId)).toEqual(['req-1']);
    expect(permissionRequests(events)).toHaveLength(1);

    broker.resolvePermission({
      sessionId: 'session-1',
      requestId: 'req-1',
      decision: { decision: 'allow' },
    });
    await expect(observed).resolves.toBe('resolved');
  });

  it('cancels a pending permission when its abort signal fires', async () => {
    const { broker, events } = createHarness();
    const controller = new AbortController();
    const pending = broker.handleToolPermission(makeParams({ signal: controller.signal }));

    expect(broker.getPendingPermissions()).toHaveLength(1);
    controller.abort();

    await expect(pending).resolves.toBeNull();
    expect(broker.getPendingPermissions()).toEqual([]);
    expect(events).toEqual([
      expect.objectContaining({ type: 'permission_request' }),
      {
        type: 'permission_resolved',
        sessionId: 'session-1',
        requestId: 'req-1',
        outcome: 'cancelled',
      },
    ]);
    expect(
      broker.resolvePermission({
        sessionId: 'session-1',
        requestId: 'req-1',
        decision: { decision: 'allow' },
      }),
    ).toBe(false);
    expect(resolvedEvents(events)).toHaveLength(1);
  });

  it('cancels a pending question when its abort signal fires', async () => {
    const { broker, events } = createHarness();
    const controller = new AbortController();
    const pending = broker.handleToolPermission(
      makeAskParams({ signal: controller.signal }),
    );

    expect(broker.getPendingQuestions()).toHaveLength(1);
    controller.abort();

    await expect(pending).resolves.toBeNull();
    expect(broker.getPendingQuestions()).toEqual([]);
    expect(events[1]).toEqual({
      type: 'permission_resolved',
      sessionId: 'session-1',
      requestId: 'q-1',
      outcome: 'cancelled',
    });
  });

  it('removes the abort listener after a request resolves', async () => {
    const { broker, events } = createHarness();
    const controller = new AbortController();
    const pending = broker.handleToolPermission(makeParams({ signal: controller.signal }));

    broker.resolvePermission({
      sessionId: 'session-1',
      requestId: 'req-1',
      decision: { decision: 'allow' },
    });
    await expect(pending).resolves.toEqual({ behavior: 'allow' });

    controller.abort();
    await Promise.resolve();
    expect(resolvedEvents(events)).toHaveLength(1);
    expect(resolvedEvents(events)[0]?.outcome).toBe('allow');
  });

  it('returns null without creating a card for an already-aborted signal', async () => {
    const { broker, events } = createHarness();
    const controller = new AbortController();
    controller.abort();

    await expect(
      broker.handleToolPermission(makeParams({ signal: controller.signal })),
    ).resolves.toBeNull();
    expect(events).toEqual([]);
    expect(broker.getPendingPermissions()).toEqual([]);
  });

  it('cancels pending permissions and questions only for the requested session', async () => {
    const { broker, events } = createHarness();
    const first = broker.handleToolPermission(
      makeParams({ sessionId: 'session-a', requestId: 'a-1' }),
    );
    const question = broker.handleToolPermission(
      makeAskParams({ sessionId: 'session-a', requestId: 'a-q' }),
    );
    const second = broker.handleToolPermission(
      makeParams({ sessionId: 'session-a', requestId: 'a-2' }),
    );
    const other = broker.handleToolPermission(
      makeParams({ sessionId: 'session-b', requestId: 'b-1' }),
    );

    broker.cancelForSession('session-a');

    await expect(first).resolves.toBeNull();
    await expect(question).resolves.toBeNull();
    await expect(second).resolves.toBeNull();
    expect(broker.getPendingPermissions().map((request) => request.requestId)).toEqual(['b-1']);
    expect(broker.getPendingQuestions()).toEqual([]);

    const cancelled = resolvedEvents(events)
      .filter((event) => event.outcome === 'cancelled')
      .map((event) => `${event.sessionId}:${event.requestId}`);
    expect(cancelled).toEqual(['session-a:a-1', 'session-a:a-q', 'session-a:a-2']);

    broker.cancelForSession('session-a');
    broker.cancelForSession('session-missing');
    expect(resolvedEvents(events)).toHaveLength(3);

    expect(
      broker.resolvePermission({
        sessionId: 'session-b',
        requestId: 'b-1',
        decision: { decision: 'allow' },
      }),
    ).toBe(true);
    await expect(other).resolves.toEqual({ behavior: 'allow' });
    expect(resolvedEvents(events)[3]).toEqual({
      type: 'permission_resolved',
      sessionId: 'session-b',
      requestId: 'b-1',
      outcome: 'allow',
    });
  });

  it('is idempotent for duplicate requestIds and resolves all waiters with one response', async () => {
    const { broker, events } = createHarness();
    const first = broker.handleToolPermission(makeParams({ requestId: 'duplicate' }));
    const second = broker.handleToolPermission(makeParams({ requestId: 'duplicate' }));

    expect(second).toBe(first);
    expect(permissionRequests(events)).toHaveLength(1);
    expect(broker.getPendingPermissions()).toHaveLength(1);

    expect(
      broker.resolvePermission({
        sessionId: 'session-1',
        requestId: 'duplicate',
        decision: { decision: 'allow' },
      }),
    ).toBe(true);
    await expect(Promise.all([first, second])).resolves.toEqual([
      { behavior: 'allow' },
      { behavior: 'allow' },
    ]);
    expect(resolvedEvents(events)).toHaveLength(1);
    expect(resolvedEvents(events)[0]?.outcome).toBe('allow');
    expect(broker.getPendingPermissions()).toEqual([]);
    expect(
      broker.resolvePermission({
        sessionId: 'session-1',
        requestId: 'duplicate',
        decision: { decision: 'deny' },
      }),
    ).toBe(false);
    expect(resolvedEvents(events)).toHaveLength(1);
  });

  it('ignores matching requests of the wrong kind', async () => {
    const { broker, events } = createHarness();
    const permission = broker.handleToolPermission(makeParams({ requestId: 'p-1' }));
    const question = broker.handleToolPermission(makeAskParams({ requestId: 'q-1' }));

    expect(
      broker.resolveQuestion({
        sessionId: 'session-1',
        requestId: 'p-1',
        answers: { 'Which database?': 'Postgres' },
      }),
    ).toBe(false);
    expect(
      broker.resolvePermission({
        sessionId: 'session-1',
        requestId: 'q-1',
        decision: { decision: 'allow' },
      }),
    ).toBe(false);
    expect(resolvedEvents(events)).toEqual([]);
    expect(broker.getPendingPermissions()).toHaveLength(1);
    expect(broker.getPendingQuestions()).toHaveLength(1);

    broker.resolvePermission({
      sessionId: 'session-1',
      requestId: 'p-1',
      decision: { decision: 'allow' },
    });
    broker.resolveQuestion({
      sessionId: 'session-1',
      requestId: 'q-1',
      answers: { 'Which database?': 'Postgres', 'Which features?': 'Auth' },
    });
    await Promise.all([permission, question]);
  });

  it('returns snapshot copies from pending getters', async () => {
    const { broker } = createHarness();
    const permission = broker.handleToolPermission(makeParams());
    const question = broker.handleToolPermission(makeAskParams());

    const permissions = broker.getPendingPermissions();
    permissions[0]!.toolName = 'Tampered';
    permissions.push(...permissions);
    expect(broker.getPendingPermissions()).toHaveLength(1);
    expect(broker.getPendingPermissions()[0]?.toolName).toBe('Bash');

    const questions = broker.getPendingQuestions();
    questions[0]!.questions.push({
      question: 'Injected?',
      header: 'Injected',
      options: [{ label: 'Yes', description: '' }],
      multiSelect: false,
    });
    questions[0]!.questions[0]!.options[0]!.label = 'Tampered';
    expect(broker.getPendingQuestions()).toHaveLength(1);
    expect(broker.getPendingQuestions()[0]?.questions).toHaveLength(2);
    expect(broker.getPendingQuestions()[0]?.questions[0]?.options[0]?.label).toBe('Postgres');

    broker.cancelForSession('session-1');
    await Promise.all([permission, question]);
  });
});
