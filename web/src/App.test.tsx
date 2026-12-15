import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  BootstrapPayload,
  ChatItem,
  FilePreviewResponse,
  HistoryPage,
  SessionStats,
  SessionSummary,
  TreeResponse,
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
  outputTokens: 20,
  cacheReadTokens: 80,
  cacheCreationTokens: 10,
  totalInputTokens: 190,
  cacheHitRate: 80 / 190,
  toolCalls: 2,
};

/** 捕获 WsClient 构造参数与 send 调用，供测试手动触发 onStatus('open')。 */
const wsMocks = vi.hoisted(() => ({
  send: vi.fn<(message: unknown) => void>(),
  connect: vi.fn<() => void>(),
  close: vi.fn<() => void>(),
  options: null as {
    onEvent: (event: unknown) => void;
    onStatus: (status: string) => void;
  } | null,
}));

const apiMocks = vi.hoisted(() => ({
  fetchBootstrap: vi.fn<(scope: string, includeArchived: boolean) => Promise<BootstrapPayload>>(),
  fetchMessages: vi.fn<(sessionId: string) => Promise<HistoryPage>>(),
  fetchSessionStats: vi.fn<(sessionId: string) => Promise<SessionStats>>(),
  fetchTree: vi.fn<(root: string, path: string, showHidden: boolean) => Promise<TreeResponse>>(),
  fetchFile: vi.fn<(root: string, path: string) => Promise<FilePreviewResponse>>(),
  rawFileUrl: vi.fn<(root: string, path: string) => string>(),
}));

vi.mock('./ws', () => ({
  WsClient: class {
    readonly status = 'closed';
    constructor(options: { onEvent: (event: unknown) => void; onStatus: (status: string) => void }) {
      wsMocks.options = options;
    }
    connect(): void {
      wsMocks.connect();
    }
    send(message: unknown): void {
      wsMocks.send(message);
    }
    close(): void {
      wsMocks.close();
    }
  },
}));

vi.mock('./api', () => ({
  fetchBootstrap: apiMocks.fetchBootstrap,
  fetchMessages: apiMocks.fetchMessages,
  fetchSessionStats: apiMocks.fetchSessionStats,
  fetchTree: apiMocks.fetchTree,
  fetchFile: apiMocks.fetchFile,
  rawFileUrl: apiMocks.rawFileUrl,
}));

import App from './App';

function bootstrapPayload(): BootstrapPayload {
  return {
    sessions: [],
    projects: [],
    allowedRoots: [],
    defaultModel: null,
    defaultPermissionMode: 'default',
    claudeCodeVersion: '2.1.347',
    pendingPermissions: [],
    pendingQuestions: [],
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function userItem(id: string): ChatItem {
  return { kind: 'user', id, text: `消息 ${id}` };
}

function webSession(id: string, overrides: Partial<SessionSummary> = {}): SessionSummary {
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

function openSocket(): void {
  expect(wsMocks.options).not.toBeNull();
  wsMocks.options!.onStatus('open');
}

beforeEach(() => {
  wsMocks.send.mockClear();
  wsMocks.connect.mockClear();
  wsMocks.close.mockClear();
  wsMocks.options = null;
  apiMocks.fetchBootstrap.mockReset();
  apiMocks.fetchMessages.mockReset();
  apiMocks.fetchSessionStats.mockReset();
  apiMocks.fetchTree.mockReset();
  apiMocks.fetchFile.mockReset();
  apiMocks.rawFileUrl.mockReset();
  apiMocks.fetchBootstrap.mockResolvedValue(bootstrapPayload());
  apiMocks.fetchSessionStats.mockResolvedValue(ZERO_STATS);
  localStorage.clear();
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
    stats: {},
    claudeCodeVersion: null,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('App WS open 处理', () => {
  it('恢复的范围在 open 时通过 refresh_sessions 同步给服务端客户端记录', async () => {
    localStorage.setItem('lcw.scope', JSON.stringify({ showInternal: true, showArchived: true }));
    render(<App />);

    // mount effect 已从 localStorage 恢复范围
    expect(useAppStore.getState().showInternal).toBe(true);
    expect(useAppStore.getState().showArchived).toBe(true);

    openSocket();

    // 修复点：新客户端记录默认 scope=default，必须在 open 时上报已恢复的范围。
    expect(wsMocks.send).toHaveBeenCalledWith({
      type: 'refresh_sessions',
      scope: 'all',
      includeArchived: true,
    });
    // 既有行为保持：bootstrap 按同一范围重拉。
    await waitFor(() => expect(apiMocks.fetchBootstrap).toHaveBeenCalledWith('all', true));
    await waitFor(() => {
      expect(useAppStore.getState().connection).toBe('open');
    });
    // 无选中会话时不发 subscribe / 不拉历史。
    expect(wsMocks.send).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'subscribe' }),
    );
    expect(apiMocks.fetchMessages).not.toHaveBeenCalled();
  });

  it('默认范围上报 default/false', () => {
    render(<App />);
    openSocket();
    expect(wsMocks.send).toHaveBeenCalledWith({
      type: 'refresh_sessions',
      scope: 'default',
      includeArchived: false,
    });
  });

  it('先发 subscribe 再拉历史，历史用 mergeHistory 合并（既有直播消息不被覆盖）', async () => {
    const page = deferred<HistoryPage>();
    apiMocks.fetchMessages.mockReturnValue(page.promise);
    useAppStore.setState({
      selectedSessionId: 's1',
      messages: { s1: [userItem('live-1')] },
    });

    render(<App />);
    openSocket();

    // 历史请求挂起期间，subscribe 必须已经发出（调用顺序钉死）。
    await waitFor(() => expect(apiMocks.fetchMessages).toHaveBeenCalledWith('s1'));
    const subscribeCallIndex = wsMocks.send.mock.calls.findIndex(
      (call) => (call[0] as { type?: string }).type === 'subscribe',
    );
    expect(subscribeCallIndex).toBeGreaterThanOrEqual(0);
    expect(wsMocks.send.mock.calls[subscribeCallIndex]).toEqual([
      { type: 'subscribe', sessionId: 's1' },
    ]);
    expect(
      wsMocks.send.mock.invocationCallOrder[subscribeCallIndex]!,
    ).toBeLessThan(apiMocks.fetchMessages.mock.invocationCallOrder[0]!);

    // 历史落地：合并而非整体替换，订阅前已存在的直播消息存活。
    page.resolve({
      items: [userItem('hist-1')],
      offset: 0,
      total: 1,
      hasMore: false,
      stats: SAMPLE_STATS,
    });
    await waitFor(() => {
      const ids = (useAppStore.getState().messages.s1 ?? []).map((item) => item.id);
      expect(ids).toContain('hist-1');
    });
    const ids = (useAppStore.getState().messages.s1 ?? []).map((item) => item.id);
    expect(ids).toEqual(['hist-1', 'live-1']);
  });
});

describe('Composer 会话切换', () => {
  it('切换会话后草稿清空，不会误发到新会话', async () => {
    apiMocks.fetchMessages.mockResolvedValue({
      items: [],
      offset: 0,
      total: 0,
      hasMore: false,
      stats: ZERO_STATS,
    });
    const payload = bootstrapPayload();
    payload.sessions = [
      webSession('s1', { title: '会话甲' }),
      webSession('s2', { title: '会话乙', lastModified: 2_000 }),
    ];
    apiMocks.fetchBootstrap.mockResolvedValue(payload);
    useAppStore.setState({ selectedSessionId: 's1' });

    render(<App />);
    openSocket();
    await waitFor(() => expect(useAppStore.getState().sessions).toHaveLength(2));

    const user = userEvent.setup();
    const textarea = screen.getByLabelText('消息输入框') as HTMLTextAreaElement;
    await user.type(textarea, '甲会话的草稿');
    expect(textarea.value).toBe('甲会话的草稿');

    // 侧栏点击会话乙：草稿必须消失（否则 Enter 会把草稿发进乙的会话上下文）。
    await user.click(screen.getByText('会话乙'));

    await waitFor(() => expect(useAppStore.getState().selectedSessionId).toBe('s2'));
    const switched = screen.getByLabelText('消息输入框') as HTMLTextAreaElement;
    expect(switched.value).toBe('');
  });
});

describe('会话统计刷新', () => {
  it('选中会话收到 result 后刷新统计并写入 store', async () => {
    apiMocks.fetchSessionStats.mockResolvedValue(SAMPLE_STATS);
    useAppStore.setState({ selectedSessionId: 's1' });

    render(<App />);
    openSocket();

    wsMocks.options!.onEvent({
      type: 'result',
      sessionId: 's1',
      item: {
        kind: 'turn_result',
        id: 'r1',
        subtype: 'success',
        durationMs: 100,
        costUsd: 0.01,
        numTurns: 1,
      },
    });

    await waitFor(() => expect(apiMocks.fetchSessionStats).toHaveBeenCalledWith('s1'));
    await waitFor(() => expect(useAppStore.getState().stats['s1']).toEqual(SAMPLE_STATS));
  });

  it('切换会话后才返回的统计响应不会写入旧会话', async () => {
    const stats = deferred<SessionStats>();
    apiMocks.fetchSessionStats.mockReturnValue(stats.promise);
    apiMocks.fetchMessages.mockResolvedValue({
      items: [],
      offset: 0,
      total: 0,
      hasMore: false,
      stats: ZERO_STATS,
    });
    const payload = bootstrapPayload();
    payload.sessions = [
      webSession('s1', { title: '会话甲' }),
      webSession('s2', { title: '会话乙', lastModified: 2_000 }),
    ];
    apiMocks.fetchBootstrap.mockResolvedValue(payload);
    useAppStore.setState({ selectedSessionId: 's1' });

    render(<App />);
    openSocket();
    await waitFor(() => expect(useAppStore.getState().sessions).toHaveLength(2));

    wsMocks.options!.onEvent({
      type: 'result',
      sessionId: 's1',
      item: {
        kind: 'turn_result',
        id: 'r1',
        subtype: 'success',
        durationMs: 100,
        costUsd: 0.01,
        numTurns: 1,
      },
    });
    await waitFor(() => expect(apiMocks.fetchSessionStats).toHaveBeenCalledWith('s1'));

    const user = userEvent.setup();
    await user.click(screen.getByText('会话乙'));
    await waitFor(() => expect(useAppStore.getState().selectedSessionId).toBe('s2'));

    stats.resolve(SAMPLE_STATS);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(useAppStore.getState().stats['s1']).toEqual(ZERO_STATS);
  });
});

describe('主题切换', () => {
  it('默认浅色，点击侧栏按钮切到深色并持久化', async () => {
    const user = userEvent.setup();
    render(<App />);

    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('light'));
    await user.click(screen.getByRole('button', { name: '切换到深色主题' }));

    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(localStorage.getItem('lcw.theme')).toBe('dark');
    expect(screen.getByRole('button', { name: '切换到浅色主题' })).toBeTruthy();
  });
});

describe('Claude Code 版本显示', () => {
  it('bootstrap 后侧栏显示服务端返回的 CLI 版本', async () => {
    render(<App />);
    openSocket();

    expect(await screen.findByText('Claude Code 2.1.347')).toBeTruthy();
  });
});

describe('按项目新建会话', () => {
  it('点击项目 + 打开固定 cwd 对话框并以该 cwd 发送 create_session', async () => {
    const user = userEvent.setup();
    apiMocks.fetchMessages.mockResolvedValue({
      items: [],
      offset: 0,
      total: 0,
      hasMore: false,
      stats: ZERO_STATS,
    });
    const payload = bootstrapPayload();
    const projectSession = webSession('s-alpha', { title: 'alpha 会话', cwd: 'C:/repo/alpha' });
    payload.sessions = [projectSession];
    payload.projects = [
      { key: 'p-alpha', name: 'alpha', cwd: 'C:/repo/alpha', sessions: [projectSession] },
    ];
    apiMocks.fetchBootstrap.mockResolvedValue(payload);
    apiMocks.fetchTree.mockResolvedValue({ root: 'C:/repo/alpha', path: 'C:/repo/alpha', entries: [] });

    render(<App />);
    openSocket();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '在 alpha 新建会话' })).toBeTruthy(),
    );

    await user.click(screen.getByRole('button', { name: '在 alpha 新建会话' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('C:/repo/alpha');

    await user.type(screen.getByLabelText('首条消息'), '新会话提示');
    await user.click(screen.getByRole('button', { name: '创建会话' }));

    expect(wsMocks.send).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'create_session',
        cwd: 'C:/repo/alpha',
        prompt: '新会话提示',
        permissionMode: 'default',
      }),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('命令补全兜底', () => {
  it('服务端命令列表未到达时输入 / 展示内置兜底命令', async () => {
    apiMocks.fetchMessages.mockResolvedValue({
      items: [],
      offset: 0,
      total: 0,
      hasMore: false,
      stats: ZERO_STATS,
    });
    apiMocks.fetchTree.mockResolvedValue({
      root: 'C:/repo',
      path: 'C:/repo',
      entries: [],
    });
    const payload = bootstrapPayload();
    const target = webSession('s1', { cwd: 'C:/repo' });
    payload.sessions = [target];
    payload.projects = [{ key: 'p1', name: 'repo', cwd: 'C:/repo', sessions: [target] }];
    apiMocks.fetchBootstrap.mockResolvedValue(payload);
    useAppStore.setState({ selectedSessionId: 's1' });

    render(<App />);
    openSocket();
    await waitFor(() => expect(useAppStore.getState().sessions).toHaveLength(1));

    const user = userEvent.setup();
    const textarea = screen.getByLabelText('消息输入框');
    await user.type(textarea, '/');

    expect(await screen.findByRole('option', { name: /\/help/ })).toBeTruthy();
  });
});

describe('项目目录与预览布局', () => {
  it('左侧项目目录点击文件后在右侧预览面板显示内容', async () => {
    const user = userEvent.setup();
    apiMocks.fetchMessages.mockResolvedValue({
      items: [],
      offset: 0,
      total: 0,
      hasMore: false,
      stats: ZERO_STATS,
    });
    apiMocks.fetchTree.mockResolvedValue({
      root: 'C:/repo/alpha',
      path: 'C:/repo/alpha',
      entries: [{ name: 'README.md', path: 'C:/repo/alpha/README.md', kind: 'file' }],
    });
    apiMocks.fetchFile.mockResolvedValue({
      kind: 'text',
      path: 'C:/repo/alpha/README.md',
      size: 12,
      content: '预览内容',
      truncated: false,
      language: 'text',
    });
    apiMocks.rawFileUrl.mockReturnValue('/api/raw');
    const payload = bootstrapPayload();
    const alpha = webSession('s1', { title: '会话一', cwd: 'C:/repo/alpha' });
    payload.sessions = [alpha];
    payload.projects = [{ key: 'alpha', name: 'alpha', cwd: 'C:/repo/alpha', sessions: [alpha] }];
    apiMocks.fetchBootstrap.mockResolvedValue(payload);
    useAppStore.setState({ selectedSessionId: 's1' });

    render(<App />);
    openSocket();

    expect(await screen.findByText('项目目录')).toBeTruthy();
    await user.click(await screen.findByRole('button', { name: 'README.md' }));

    await waitFor(() =>
      expect(apiMocks.fetchFile).toHaveBeenCalledWith('C:/repo/alpha', 'C:/repo/alpha/README.md'),
    );
    expect(await screen.findByText('预览内容')).toBeTruthy();
  });

  it('切换会话后清空右侧预览', async () => {
    const user = userEvent.setup();
    apiMocks.fetchMessages.mockResolvedValue({
      items: [],
      offset: 0,
      total: 0,
      hasMore: false,
      stats: ZERO_STATS,
    });
    apiMocks.fetchTree.mockImplementation(async (root) =>
      root === 'C:/repo/alpha'
        ? {
            root,
            path: root,
            entries: [{ name: 'README.md', path: 'C:/repo/alpha/README.md', kind: 'file' }],
          }
        : { root, path: root, entries: [] },
    );
    apiMocks.fetchFile.mockResolvedValue({
      kind: 'text',
      path: 'C:/repo/alpha/README.md',
      size: 12,
      content: '预览内容',
      truncated: false,
      language: 'text',
    });
    apiMocks.rawFileUrl.mockReturnValue('/api/raw');
    const payload = bootstrapPayload();
    const alpha = webSession('s1', { title: '会话一', cwd: 'C:/repo/alpha' });
    const beta = webSession('s2', { title: '会话二', cwd: 'C:/repo/beta', lastModified: 2_000 });
    payload.sessions = [alpha, beta];
    payload.projects = [
      { key: 'alpha', name: 'alpha', cwd: 'C:/repo/alpha', sessions: [alpha] },
      { key: 'beta', name: 'beta', cwd: 'C:/repo/beta', sessions: [beta] },
    ];
    apiMocks.fetchBootstrap.mockResolvedValue(payload);
    useAppStore.setState({ selectedSessionId: 's1' });

    render(<App />);
    openSocket();

    await user.click(await screen.findByRole('button', { name: 'README.md' }));
    expect(await screen.findByText('预览内容')).toBeTruthy();

    await user.click(screen.getByText('会话二'));
    await waitFor(() => expect(useAppStore.getState().selectedSessionId).toBe('s2'));

    expect(screen.queryByText('预览内容')).toBeNull();
    expect(screen.getByText('从左侧项目目录选择文件预览')).toBeTruthy();
  });

  it('折叠预览面板时 shell 收缩为 744px 最小宽度', async () => {
    const user = userEvent.setup();
    apiMocks.fetchMessages.mockResolvedValue({
      items: [],
      offset: 0,
      total: 0,
      hasMore: false,
      stats: ZERO_STATS,
    });
    apiMocks.fetchTree.mockResolvedValue({ root: 'C:/repo/alpha', path: 'C:/repo/alpha', entries: [] });
    const payload = bootstrapPayload();
    const alpha = webSession('s1', { title: '会话一', cwd: 'C:/repo/alpha' });
    payload.sessions = [alpha];
    payload.projects = [{ key: 'alpha', name: 'alpha', cwd: 'C:/repo/alpha', sessions: [alpha] }];
    apiMocks.fetchBootstrap.mockResolvedValue(payload);
    useAppStore.setState({ selectedSessionId: 's1' });

    render(<App />);
    openSocket();

    await user.click(await screen.findByRole('button', { name: '折叠预览面板' }));

    const shell = document.querySelector('.app-shell') as HTMLElement;
    expect(shell.style.minWidth).toBe('744px');
    expect(shell.style.gridTemplateColumns).toBe('280px minmax(420px, 1fr) 44px');
    expect(screen.getByRole('button', { name: '展开预览面板' })).toBeTruthy();
  });
});

describe('conversation_reset 竞态保护', () => {
  it('reset 后迟到的历史响应不会写回已清空的消息、历史与统计', async () => {
    const page = deferred<HistoryPage>();
    apiMocks.fetchMessages.mockReturnValue(page.promise);
    useAppStore.setState({
      selectedSessionId: 's1',
      messages: { s1: [userItem('old')] },
      stats: { s1: SAMPLE_STATS },
    });

    render(<App />);
    openSocket();
    await waitFor(() => expect(apiMocks.fetchMessages).toHaveBeenCalledWith('s1'));

    wsMocks.options!.onEvent({
      type: 'conversation_reset',
      sessionId: 's1',
      newConversationId: 'conv-new',
    });
    expect(useAppStore.getState().messages['s1']).toEqual([
      {
        kind: 'system',
        id: 'conversation-reset:conv-new',
        text: '会话已清空',
        level: 'info',
      },
    ]);

    await act(async () => {
      page.resolve({
        items: [userItem('hist-old')],
        offset: 0,
        total: 1,
        hasMore: false,
        stats: SAMPLE_STATS,
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const state = useAppStore.getState();
    expect(state.messages['s1']).toEqual([
      {
        kind: 'system',
        id: 'conversation-reset:conv-new',
        text: '会话已清空',
        level: 'info',
      },
    ]);
    expect(state.history['s1']).toBeUndefined();
    expect(state.stats['s1']).toEqual(ZERO_STATS);
  });

  it('reset 后迟到的统计响应不会覆盖归零统计', async () => {
    const stats = deferred<SessionStats>();
    apiMocks.fetchSessionStats.mockReturnValue(stats.promise);
    useAppStore.setState({ selectedSessionId: 's1' });

    render(<App />);
    openSocket();

    wsMocks.options!.onEvent({
      type: 'result',
      sessionId: 's1',
      item: {
        kind: 'turn_result',
        id: 'r1',
        subtype: 'success',
        durationMs: 100,
        costUsd: 0.01,
        numTurns: 1,
      },
    });
    await waitFor(() => expect(apiMocks.fetchSessionStats).toHaveBeenCalledWith('s1'));

    wsMocks.options!.onEvent({
      type: 'conversation_reset',
      sessionId: 's1',
      newConversationId: 'conv-new',
    });
    expect(useAppStore.getState().stats['s1']).toEqual(ZERO_STATS);

    await act(async () => {
      stats.resolve(SAMPLE_STATS);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(useAppStore.getState().stats['s1']).toEqual(ZERO_STATS);
  });
});
