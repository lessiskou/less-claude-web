import { beforeEach, describe, expect, it } from 'vitest';
import type {
  AssistantItem,
  BootstrapPayload,
  HistoryPage,
  PermissionRequest,
  QuestionRequest,
  SessionStats,
  SessionSummary,
  SlashCommandInfo,
  SystemNoteItem,
  TurnResultItem,
  UserItem,
} from '../../shared/types';
import { useAppStore } from './store';

const ZERO_STATS: SessionStats = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  totalInputTokens: 0,
  cacheHitRate: 0,
  toolCalls: 0,
};

const SAMPLE_STATS: SessionStats = {
  inputTokens: 100,
  outputTokens: 50,
  cacheReadTokens: 300,
  cacheCreationTokens: 20,
  totalInputTokens: 420,
  cacheHitRate: 300 / 420,
  toolCalls: 3,
};

function session(id: string, overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    sessionId: id,
    title: `会话 ${id}`,
    lastModified: 1_000,
    source: 'web',
    status: 'idle',
    runtimeActive: false,
    queuedCount: 0,
    ...overrides,
  };
}

function permission(requestId: string, sessionId: string): PermissionRequest {
  return {
    requestId,
    sessionId,
    toolUseId: `tool-${requestId}`,
    toolName: 'Bash',
    canAllowForSession: true,
    detail: { kind: 'bash', command: 'npm test' },
    createdAt: 1_000,
  };
}

function question(requestId: string, sessionId: string): QuestionRequest {
  return {
    requestId,
    sessionId,
    toolUseId: `tool-${requestId}`,
    questions: [
      {
        question: '选择一个选项',
        header: '选择',
        options: [{ label: 'A', description: '选项 A' }],
        multiSelect: false,
      },
    ],
    createdAt: 2_000,
  };
}

function bootstrapPayload(): BootstrapPayload {
  return {
    sessions: [session('s1'), session('s2', { status: 'running', runtimeActive: true })],
    projects: [{ key: 'p1', name: '项目一', sessions: [session('s1')] }],
    allowedRoots: ['C:/repo'],
    defaultModel: 'sonnet',
    defaultPermissionMode: 'default',
    claudeCodeVersion: '2.1.347',
    pendingPermissions: [permission('r1', 's1')],
    pendingQuestions: [question('q1', 's1')],
  };
}

function userItem(id: string): UserItem {
  return { kind: 'user', id, text: `消息 ${id}` };
}

function state() {
  return useAppStore.getState();
}

beforeEach(() => {
  useAppStore.setState({
    connection: 'closed',
    sessions: [],
    projects: [],
    selectedSessionId: null,
    filter: { query: '', kind: 'all' },
    showInternal: false,
    showArchived: false,
    messages: {},
    history: {},
    loadedHistoryIds: {},
    streaming: {},
    stats: {},
    pendingPermissions: {},
    pendingQuestions: {},
    externalConfirmed: {},
    claudeCodeVersion: null,
    commands: {},
  });
});

describe('applyEvent: bootstrap', () => {
  it('填充会话、项目与待审批映射，连接状态不变', () => {
    state().setConnection('open');
    state().applyEvent({ type: 'bootstrap', payload: bootstrapPayload() });

    const s = state();
    expect(s.sessions.map((item) => item.sessionId)).toEqual(['s1', 's2']);
    expect(s.projects).toHaveLength(1);
    expect(Object.keys(s.pendingPermissions)).toEqual(['r1']);
    expect(Object.keys(s.pendingQuestions)).toEqual(['q1']);
    expect(s.claudeCodeVersion).toBe('2.1.347');
    expect(s.connection).toBe('open');
  });
});

describe('applyEvent: user_message', () => {
  it('相同 id 重复投递只追加一次', () => {
    const item = userItem('u1');
    state().applyEvent({ type: 'user_message', sessionId: 's1', item });
    state().applyEvent({ type: 'user_message', sessionId: 's1', item });

    expect(state().messages['s1']).toHaveLength(1);
    expect(state().messages['s1']?.[0]).toEqual(item);
  });
});

describe('applyEvent: stream_delta', () => {
  it('构建缓冲；同消息同块追加；不同 messageId 重置', () => {
    state().applyEvent({
      type: 'stream_delta',
      sessionId: 's1',
      messageId: 'm1',
      blockIndex: 0,
      blockType: 'text',
      text: '你',
    });
    state().applyEvent({
      type: 'stream_delta',
      sessionId: 's1',
      messageId: 'm1',
      blockIndex: 0,
      blockType: 'text',
      text: '好',
    });
    expect(state().streaming['s1']).toEqual({
      messageId: 'm1',
      blocks: [{ type: 'text', text: '你好' }],
    });

    // 不同 kind 追加为新块
    state().applyEvent({
      type: 'stream_delta',
      sessionId: 's1',
      messageId: 'm1',
      blockIndex: 1,
      blockType: 'thinking',
      text: '思考',
    });
    expect(state().streaming['s1']?.blocks).toEqual([
      { type: 'text', text: '你好' },
      { type: 'thinking', text: '思考' },
    ]);

    // messageId 变化 → 重置缓冲
    state().applyEvent({
      type: 'stream_delta',
      sessionId: 's1',
      messageId: 'm2',
      blockIndex: 0,
      blockType: 'text',
      text: '新消息',
    });
    expect(state().streaming['s1']).toEqual({
      messageId: 'm2',
      blocks: [{ type: 'text', text: '新消息' }],
    });
  });
});

describe('applyEvent: assistant_message', () => {
  it('清空流式缓冲并追加一条助手消息', () => {
    state().applyEvent({
      type: 'stream_delta',
      sessionId: 's1',
      messageId: 'm1',
      blockIndex: 0,
      blockType: 'text',
      text: '流式…',
    });
    const item: AssistantItem = {
      kind: 'assistant',
      id: 'a1',
      blocks: [{ type: 'text', text: '完成' }],
    };
    state().applyEvent({ type: 'assistant_message', sessionId: 's1', item });

    expect(state().streaming['s1']).toBeNull();
    expect(state().messages['s1']).toHaveLength(1);
    expect(state().messages['s1']?.[0]).toEqual(item);

    // 重复 id 不再追加，但缓冲保持清空
    state().applyEvent({ type: 'assistant_message', sessionId: 's1', item });
    expect(state().messages['s1']).toHaveLength(1);
    expect(state().streaming['s1']).toBeNull();
  });
});

describe('applyEvent: permission_request / permission_resolved', () => {
  it('请求加入待审批映射，解决后移除', () => {
    const request = permission('r1', 's1');
    state().applyEvent({ type: 'permission_request', sessionId: 's1', request });
    expect(state().pendingPermissions['r1']).toEqual(request);

    state().applyEvent({ type: 'permission_resolved', sessionId: 's1', requestId: 'r1', outcome: 'allow' });
    expect(state().pendingPermissions['r1']).toBeUndefined();
  });
});

describe('applyEvent: result', () => {
  it('success → idle，error → error，均追加 turn_result', () => {
    useAppStore.setState({ sessions: [session('s1', { status: 'running' })], projects: [] });

    const success: TurnResultItem = {
      kind: 'turn_result',
      id: 'res-1',
      subtype: 'success',
      durationMs: 1_000,
      costUsd: 0.01,
      numTurns: 2,
    };
    state().applyEvent({ type: 'result', sessionId: 's1', item: success });
    expect(state().sessions[0]?.status).toBe('idle');
    expect(state().messages['s1']).toEqual([success]);

    const failure: TurnResultItem = {
      kind: 'turn_result',
      id: 'res-2',
      subtype: 'error_max_turns',
      durationMs: 2_000,
      costUsd: 0.02,
      numTurns: 5,
    };
    state().applyEvent({ type: 'result', sessionId: 's1', item: failure });
    expect(state().sessions[0]?.status).toBe('error');
    expect(state().messages['s1']).toHaveLength(2);
    expect(state().messages['s1']?.[1]).toEqual(failure);
    expect(state().streaming['s1']).toBeNull();
  });

  it('interrupted → idle', () => {
    useAppStore.setState({ sessions: [session('s1', { status: 'running' })], projects: [] });
    const interrupted: TurnResultItem = {
      kind: 'turn_result',
      id: 'res-3',
      subtype: 'interrupted',
      durationMs: 500,
      costUsd: 0,
      numTurns: 1,
    };
    state().applyEvent({ type: 'result', sessionId: 's1', item: interrupted });
    expect(state().sessions[0]?.status).toBe('idle');
  });
});

describe('applyEvent: sessions_updated / session_state', () => {
  it('sessions_updated 替换列表并保留选中 id', () => {
    useAppStore.setState({
      sessions: [session('old')],
      projects: [{ key: 'old', name: '旧项目', sessions: [session('old')] }],
      selectedSessionId: 'keep-me',
    });

    state().applyEvent({
      type: 'sessions_updated',
      sessions: [session('new1'), session('new2')],
      projects: [{ key: 'new', name: '新项目', sessions: [session('new1')] }],
    });

    expect(state().sessions.map((item) => item.sessionId)).toEqual(['new1', 'new2']);
    expect(state().projects[0]?.key).toBe('new');
    expect(state().selectedSessionId).toBe('keep-me');
  });

  it('未知会话的 session_state 被忽略，已知会话合并更新', () => {
    useAppStore.setState({
      sessions: [session('s1', { status: 'idle', model: 'sonnet' })],
      projects: [],
    });
    const before = state().sessions;

    state().applyEvent({
      type: 'session_state',
      sessionId: 'ghost',
      status: 'running',
      runtimeActive: true,
      queuedCount: 1,
    });
    expect(state().sessions).toBe(before);

    state().applyEvent({
      type: 'session_state',
      sessionId: 's1',
      status: 'waiting_permission',
      runtimeActive: true,
      queuedCount: 3,
    });
    expect(state().sessions[0]).toMatchObject({
      sessionId: 's1',
      status: 'waiting_permission',
      runtimeActive: true,
      queuedCount: 3,
      model: 'sonnet',
    });
  });
});

describe('history 同步', () => {
  it('prependHistory 前插更早的分页并更新 offset/hasMore', () => {
    const first: HistoryPage = {
      items: [userItem('h1'), userItem('h2')],
      offset: 2,
      total: 6,
      hasMore: true,
      stats: ZERO_STATS,
    };
    state().setHistory('s1', first);
    expect(state().history['s1']).toEqual({ offset: 2, total: 6, hasMore: true, loading: false });

    const older: HistoryPage = {
      items: [userItem('h0a'), userItem('h0b')],
      offset: 0,
      total: 6,
      hasMore: false,
      stats: ZERO_STATS,
    };
    state().prependHistory('s1', older);

    expect(state().messages['s1']?.map((item) => item.id)).toEqual(['h0a', 'h0b', 'h1', 'h2']);
    expect(state().history['s1']).toEqual({ offset: 0, total: 6, hasMore: false, loading: false });
  });

  it('mergeHistory 保留仅存在于直播流的条目，双方已有的 id 不重复', () => {
    state().setHistory('s1', {
      items: [userItem('h1'), userItem('h2')],
      offset: 0,
      total: 4,
      hasMore: true,
      stats: ZERO_STATS,
    });
    // 直播消息：h2 已在历史中（去重），live1/live2 为直播独有
    state().applyEvent({ type: 'user_message', sessionId: 's1', item: userItem('h2') });
    state().applyEvent({ type: 'user_message', sessionId: 's1', item: userItem('live1') });
    state().applyEvent({ type: 'user_message', sessionId: 's1', item: userItem('live2') });
    expect(state().messages['s1']?.map((item) => item.id)).toEqual(['h1', 'h2', 'live1', 'live2']);

    state().mergeHistory('s1', {
      items: [userItem('h1'), userItem('h2'), userItem('h3')],
      offset: 3,
      total: 4,
      hasMore: true,
      stats: SAMPLE_STATS,
    });

    expect(state().messages['s1']?.map((item) => item.id)).toEqual(['h1', 'h2', 'h3', 'live1', 'live2']);
    expect(state().history['s1']).toEqual({ offset: 3, total: 4, hasMore: true, loading: false });
    expect(state().stats['s1']).toEqual(SAMPLE_STATS);
  });

  it('重选/重连再次 mergeHistory 时保持已加载更早分页的时间顺序，加载更早按钮不重现', () => {
    // 最新页 [m2, m3]（offset 2），前插更早页 [m0, m1]，随后重选/重连重新拉到同一最新页。
    state().setHistory('s1', {
      items: [userItem('m2'), userItem('m3')],
      offset: 2,
      total: 4,
      hasMore: true,
      stats: ZERO_STATS,
    });
    state().prependHistory('s1', {
      items: [userItem('m0'), userItem('m1')],
      offset: 0,
      total: 4,
      hasMore: false,
      stats: ZERO_STATS,
    });

    state().mergeHistory('s1', {
      items: [userItem('m2'), userItem('m3')],
      offset: 2,
      total: 4,
      hasMore: true,
      stats: ZERO_STATS,
    });

    expect(state().messages['s1']?.map((item) => item.id)).toEqual(['m0', 'm1', 'm2', 'm3']);
    expect(state().history['s1']).toEqual({ offset: 0, total: 4, hasMore: false, loading: false });
  });

  it('重连 mergeHistory 把直播新消息保持在最新页之后', () => {
    state().setHistory('s1', {
      items: [userItem('m2'), userItem('m3')],
      offset: 2,
      total: 5,
      hasMore: true,
      stats: ZERO_STATS,
    });
    state().prependHistory('s1', {
      items: [userItem('m0'), userItem('m1')],
      offset: 0,
      total: 5,
      hasMore: false,
      stats: ZERO_STATS,
    });
    state().applyEvent({ type: 'user_message', sessionId: 's1', item: userItem('m4') });

    state().mergeHistory('s1', {
      items: [userItem('m2'), userItem('m3')],
      offset: 2,
      total: 5,
      hasMore: true,
      stats: ZERO_STATS,
    });

    expect(state().messages['s1']?.map((item) => item.id)).toEqual([
      'm0',
      'm1',
      'm2',
      'm3',
      'm4',
    ]);
  });

  it('mergeHistory 清空该会话残留的流式缓冲（重连后不显示陈旧流式气泡）', () => {
    state().applyEvent({
      type: 'stream_delta',
      sessionId: 's1',
      messageId: 'm1',
      blockIndex: 0,
      blockType: 'text',
      text: '半截',
    });
    expect(state().streaming['s1']).not.toBeNull();

    state().mergeHistory('s1', {
      items: [userItem('m0')],
      offset: 0,
      total: 1,
      hasMore: false,
      stats: ZERO_STATS,
    });

    expect(state().streaming['s1']).toBeNull();
  });

  it('setStats 更新会话统计', () => {
    state().setStats('s1', SAMPLE_STATS);
    expect(state().stats['s1']).toEqual(SAMPLE_STATS);
  });
});

describe('applyEvent: commands_updated', () => {
  it('按会话保存并在新事件到达时整体替换命令列表', () => {
    const first: SlashCommandInfo[] = [
      { name: 'help', description: '显示帮助' },
      { name: 'clear', description: '清空对话' },
    ];
    state().applyEvent({ type: 'commands_updated', sessionId: 's1', commands: first });
    expect(state().commands['s1']).toEqual(first);

    const replacement: SlashCommandInfo[] = [
      { name: 'model', description: '切换模型', argumentHint: '[name]' },
    ];
    state().applyEvent({ type: 'commands_updated', sessionId: 's1', commands: replacement });
    expect(state().commands['s1']).toEqual(replacement);
  });
});

describe('applyEvent: system_note', () => {
  it('按稳定 id 追加并去重系统提示', () => {
    const note: SystemNoteItem = {
      kind: 'system',
      id: 'note-1',
      text: '本地命令输出',
      level: 'info',
    };
    state().applyEvent({ type: 'system_note', sessionId: 's1', item: note });
    state().applyEvent({ type: 'system_note', sessionId: 's1', item: note });
    expect(state().messages['s1']).toEqual([note]);

    const second: SystemNoteItem = {
      kind: 'system',
      id: 'note-2',
      text: '上下文已压缩',
      level: 'warning',
    };
    state().applyEvent({ type: 'system_note', sessionId: 's1', item: second });
    expect(state().messages['s1']?.map((item) => item.id)).toEqual(['note-1', 'note-2']);
  });
});

describe('applyEvent: conversation_reset', () => {
  it('清空消息、流式缓冲、历史窗口与统计并保留选中会话', () => {
    useAppStore.setState({
      sessions: [session('s1'), session('s2')],
      selectedSessionId: 's1',
      messages: {
        s1: [userItem('old-1'), userItem('old-2')],
        s2: [userItem('other')],
      },
      streaming: { s1: { messageId: 'm1', blocks: [{ type: 'text', text: '半截' }] } },
      history: { s1: { offset: 0, total: 2, hasMore: false, loading: false } },
      loadedHistoryIds: { s1: new Set(['old-1', 'old-2']) },
      stats: { s1: SAMPLE_STATS },
    });

    state().applyEvent({
      type: 'conversation_reset',
      sessionId: 's1',
      newConversationId: 'conv-new',
    });

    const s = state();
    expect(s.selectedSessionId).toBe('s1');
    expect(s.messages['s1']).toEqual([
      {
        kind: 'system',
        id: 'conversation-reset:conv-new',
        text: '会话已清空',
        level: 'info',
      },
    ]);
    expect(s.streaming['s1']).toBeNull();
    expect(s.history['s1']).toBeUndefined();
    expect(s.loadedHistoryIds['s1']).toBeUndefined();
    expect(s.stats['s1']).toEqual(ZERO_STATS);
    // 其他会话不受影响。
    expect(s.messages['s2']).toEqual([userItem('other')]);
  });
});
