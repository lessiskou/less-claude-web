import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  DirEntry,
  SessionSummary,
  SlashCommandInfo,
  TreeResponse,
} from '../../../shared/types';
import Composer, { getCompletionContext } from './Composer';

function session(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    sessionId: 's1',
    title: '会话 s1',
    lastModified: Date.now(),
    source: 'web',
    status: 'idle',
    runtimeActive: false,
    queuedCount: 0,
    ...overrides,
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function baseProps() {
  return {
    session: session(),
    disabled: false,
    queuedCount: 0,
    externalConfirmed: false,
    commands: [] as SlashCommandInfo[],
    mentionRoot: 'C:/repo' as string | null,
    loadTree: vi
      .fn<(root: string, path: string, showHidden: boolean) => Promise<TreeResponse>>()
      .mockResolvedValue({ root: 'C:/repo', path: 'C:/repo', entries: [] }),
    onSend: vi.fn<(text: string, clientMessageId: string) => void>(),
    onInterrupt: vi.fn<() => void>(),
    onExternalConfirm: vi.fn<() => void>(),
  };
}

function entry(name: string, kind: DirEntry['kind'] = 'file', dir = ''): DirEntry {
  const prefix = dir.length > 0 ? `${dir}/` : '';
  return { name, kind, path: `C:/repo/${prefix}${name}` };
}

function tree(path: string, entries: DirEntry[]): TreeResponse {
  return { root: 'C:/repo', path, entries };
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

const COMMANDS: SlashCommandInfo[] = [
  { name: 'help', description: '显示帮助' },
  { name: 'clear', description: '清空对话', aliases: ['reset'] },
  { name: 'compact', description: '压缩上下文' },
  { name: 'status', description: 'Show account and usage' },
];

function textarea(): HTMLTextAreaElement {
  return screen.getByLabelText('消息输入框') as HTMLTextAreaElement;
}

describe('Composer', () => {
  it('Enter 发送裁剪后的文本与 UUID clientMessageId', () => {
    const props = baseProps();
    render(<Composer {...props} />);
    const el = textarea();
    el.focus();
    fireEvent.change(el, { target: { value: '  你好，世界  ' } });
    fireEvent.keyDown(el, { key: 'Enter' });

    expect(props.onSend).toHaveBeenCalledTimes(1);
    const [text, clientMessageId] = props.onSend.mock.calls[0]!;
    expect(text).toBe('你好，世界');
    expect(clientMessageId).toMatch(UUID_RE);
  });

  it('Shift+Enter 不发送', () => {
    const props = baseProps();
    render(<Composer {...props} />);
    const el = textarea();
    el.focus();
    fireEvent.change(el, { target: { value: '多行' } });
    fireEvent.keyDown(el, { key: 'Enter', shiftKey: true });

    expect(props.onSend).not.toHaveBeenCalled();
  });

  it('IME 组字中的 Enter（isComposing）不发送', () => {
    const props = baseProps();
    render(<Composer {...props} />);
    const el = textarea();
    el.focus();
    fireEvent.change(el, { target: { value: '拼' } });
    fireEvent.keyDown(el, { key: 'Enter', isComposing: true });

    expect(props.onSend).not.toHaveBeenCalled();
  });

  it('纯空白不发送', () => {
    const props = baseProps();
    render(<Composer {...props} />);
    const el = textarea();
    el.focus();
    fireEvent.change(el, { target: { value: '   \n  ' } });
    fireEvent.keyDown(el, { key: 'Enter' });

    expect(props.onSend).not.toHaveBeenCalled();
  });

  it('运行中显示排队提示，打断按钮触发 onInterrupt', async () => {
    const user = userEvent.setup();
    const props = baseProps();
    props.session = session({ status: 'running' });
    props.queuedCount = 2;
    render(<Composer {...props} />);

    expect(screen.getByText('当前回合结束后发送')).toBeTruthy();
    expect(screen.getByRole('button', { name: '已排队' })).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '打断' }));
    expect(props.onInterrupt).toHaveBeenCalledTimes(1);
  });

  it('等待审批同样显示排队提示与打断', () => {
    const props = baseProps();
    props.session = session({ status: 'waiting_permission' });
    render(<Composer {...props} />);

    expect(screen.getByText('当前回合结束后发送')).toBeTruthy();
    expect(screen.getByRole('button', { name: '打断' })).toBeTruthy();
  });

  it('error 状态显示恢复会话按钮：聚焦输入框且不发送', async () => {
    const user = userEvent.setup();
    const props = baseProps();
    props.session = session({ status: 'error' });
    render(<Composer {...props} />);

    const recover = screen.getByRole('button', { name: '恢复会话' });
    expect(recover).toBeTruthy();
    await user.click(recover);

    expect(props.onSend).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(textarea());
  });

  it('外部会话首次发送弹出警告，确认后才 onExternalConfirm + onSend', async () => {
    const user = userEvent.setup();
    const props = baseProps();
    props.session = session({ source: 'external', status: 'external' });
    render(<Composer {...props} />);

    const el = textarea();
    await user.type(el, '继续任务');
    await user.keyboard('{Enter}');

    expect(props.onSend).not.toHaveBeenCalled();
    expect(screen.getByText(/该会话可能仍在终端运行，同时续写可能导致记录丢消息。/)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '确认发送' }));
    expect(props.onExternalConfirm).toHaveBeenCalledTimes(1);
    expect(props.onSend).toHaveBeenCalledTimes(1);
    expect(props.onSend.mock.calls[0]![0]).toBe('继续任务');
  });

  it('外部会话警告点取消：既不确认也不发送', async () => {
    const user = userEvent.setup();
    const props = baseProps();
    props.session = session({ source: 'external', status: 'external' });
    render(<Composer {...props} />);

    const el = textarea();
    await user.type(el, '继续任务');
    await user.keyboard('{Enter}');
    expect(screen.getByRole('dialog')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '取消' }));
    expect(props.onExternalConfirm).not.toHaveBeenCalled();
    expect(props.onSend).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('externalConfirmed 后直接发送，不再弹警告', async () => {
    const user = userEvent.setup();
    const props = baseProps();
    props.session = session({ source: 'external', status: 'external' });
    props.externalConfirmed = true;
    render(<Composer {...props} />);

    const el = textarea();
    await user.type(el, '第二条');
    await user.keyboard('{Enter}');

    expect(props.onExternalConfirm).not.toHaveBeenCalled();
    expect(props.onSend).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('getCompletionContext', () => {
  it('识别行首 slash 命令上下文', () => {
    expect(getCompletionContext('/', 1)).toEqual({
      kind: 'command',
      start: 0,
      end: 1,
      query: '',
    });
    expect(getCompletionContext('/co', 3)).toEqual({
      kind: 'command',
      start: 0,
      end: 3,
      query: 'co',
    });
    expect(getCompletionContext('   /he', 6)).toEqual({
      kind: 'command',
      start: 3,
      end: 6,
      query: 'he',
    });
    // 只看到光标前的文本。
    expect(getCompletionContext('/co extra', 3)).toEqual({
      kind: 'command',
      start: 0,
      end: 3,
      query: 'co',
    });
  });

  it('识别 @ 引用上下文并支持子路径', () => {
    expect(getCompletionContext('@', 1)).toEqual({
      kind: 'mention',
      start: 0,
      end: 1,
      query: '',
    });
    expect(getCompletionContext('@src/co', 7)).toEqual({
      kind: 'mention',
      start: 0,
      end: 7,
      query: 'src/co',
    });
    expect(getCompletionContext('请看看 @src/co', 11)).toEqual({
      kind: 'mention',
      start: 4,
      end: 11,
      query: 'src/co',
    });
  });

  it('不触发非语境中的 / 与词中 @', () => {
    expect(getCompletionContext('email@x', 7)).toBeNull();
    expect(getCompletionContext('hello /co', 9)).toBeNull();
    expect(getCompletionContext('/co ', 4)).toBeNull();
    expect(getCompletionContext('@src/co ', 8)).toBeNull();
  });
});

describe('Composer 命令与文件补全', () => {
  it('单独输入 / 时列出全部命令', async () => {
    const props = baseProps();
    props.commands = COMMANDS;
    render(<Composer {...props} />);
    const el = textarea();

    fireEvent.change(el, { target: { value: '/' } });

    const options = await screen.findAllByRole('option');
    expect(options).toHaveLength(4);
    expect(options.map((option) => option.textContent).join('\n')).toContain('/help');
  });

  it('按名称、别名与描述大小写不敏感过滤命令', async () => {
    const props = baseProps();
    props.commands = COMMANDS;
    render(<Composer {...props} />);
    const el = textarea();

    fireEvent.change(el, { target: { value: '/RES' } });
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(1));
    expect(screen.getByRole('option').textContent).toContain('/clear');

    fireEvent.change(el, { target: { value: '/USAGE' } });
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(1));
    expect(screen.getByRole('option').textContent).toContain('/status');

    fireEvent.change(el, { target: { value: '/HELP' } });
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(1));
    expect(screen.getByRole('option').textContent).toContain('/help');
  });

  it('↑/↓ 切换选中项，Tab 补全命令并关闭菜单', async () => {
    const props = baseProps();
    props.commands = COMMANDS;
    render(<Composer {...props} />);
    const el = textarea();
    el.focus();

    fireEvent.change(el, { target: { value: '/' } });
    const selectedText = () =>
      screen
        .getAllByRole('option')
        .find((option) => option.getAttribute('aria-selected') === 'true')?.textContent ?? '';

    await waitFor(() => expect(selectedText()).toContain('/help'));
    fireEvent.keyDown(el, { key: 'ArrowDown' });
    expect(selectedText()).toContain('/clear');
    fireEvent.keyDown(el, { key: 'ArrowDown' });
    expect(selectedText()).toContain('/compact');
    fireEvent.keyDown(el, { key: 'ArrowUp' });
    expect(selectedText()).toContain('/clear');

    fireEvent.keyDown(el, { key: 'Tab' });
    expect(el.value).toBe('/clear ');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it('菜单打开时 Enter 补全而不是发送消息', async () => {
    const props = baseProps();
    props.commands = COMMANDS;
    render(<Composer {...props} />);
    const el = textarea();
    el.focus();

    fireEvent.change(el, { target: { value: '/cl' } });
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(1));
    fireEvent.keyDown(el, { key: 'Enter' });

    expect(el.value).toBe('/clear ');
    expect(props.onSend).not.toHaveBeenCalled();
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('Esc 关闭菜单且同一输入不再重开，文本变化后重新出现', async () => {
    const props = baseProps();
    props.commands = COMMANDS;
    render(<Composer {...props} />);
    const el = textarea();
    el.focus();

    fireEvent.change(el, { target: { value: '/' } });
    await screen.findByRole('listbox');
    fireEvent.keyDown(el, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();

    fireEvent.keyDown(el, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();

    fireEvent.change(el, { target: { value: '/c' } });
    await screen.findByRole('listbox');
    expect(screen.getAllByRole('option').length).toBeGreaterThan(0);
  });

  it('@ 加载文件树，按前缀过滤且目录排在文件前', async () => {
    const props = baseProps();
    props.loadTree.mockResolvedValue(
      tree('C:/repo', [
        entry('README.md', 'file'),
        entry('src', 'dir'),
        entry('scripts', 'dir'),
        entry('package.json', 'file'),
      ]),
    );
    render(<Composer {...props} />);
    const el = textarea();

    fireEvent.change(el, { target: { value: '@S' } });

    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(2));
    const texts = screen.getAllByRole('option').map((option) => option.textContent ?? '');
    expect(texts[0]).toContain('src');
    expect(texts[1]).toContain('scripts');
    expect(props.loadTree).toHaveBeenCalledWith('C:/repo', 'C:/repo', false);
  });

  it('补全目录保留 / 并刷新该目录菜单，再补全文件加尾随空格', async () => {
    const props = baseProps();
    props.loadTree.mockImplementation((_root, path) =>
      Promise.resolve(
        path === 'src'
          ? tree('C:/repo/src', [entry('nested', 'dir', 'src'), entry('index.ts', 'file', 'src')])
          : tree('C:/repo', [entry('src', 'dir')]),
      ),
    );
    render(<Composer {...props} />);
    const el = textarea();
    el.focus();

    fireEvent.change(el, { target: { value: '@s' } });
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(1));
    fireEvent.keyDown(el, { key: 'Tab' });

    expect(el.value).toBe('@src/');
    await waitFor(() =>
      expect(props.loadTree).toHaveBeenCalledWith('C:/repo', 'src', false),
    );
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(2));

    // 目录在前：第一项 nested，↓ 到 index.ts。
    const options = screen.getAllByRole('option');
    expect(options[0]?.textContent).toContain('nested');
    expect(options[1]?.textContent).toContain('index.ts');
    fireEvent.keyDown(el, { key: 'ArrowDown' });
    fireEvent.keyDown(el, { key: 'Tab' });

    expect(el.value).toBe('@src/index.ts ');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it('过期 @ 请求的响应不会覆盖当前菜单', async () => {
    const first = deferred<TreeResponse>();
    const second = deferred<TreeResponse>();
    const props = baseProps();
    props.loadTree = vi
      .fn<(root: string, path: string, showHidden: boolean) => Promise<TreeResponse>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    render(<Composer {...props} />);
    const el = textarea();

    fireEvent.change(el, { target: { value: '@' } });
    await waitFor(() =>
      expect(props.loadTree).toHaveBeenCalledWith('C:/repo', 'C:/repo', false),
    );
    fireEvent.change(el, { target: { value: '@src/' } });
    await waitFor(() =>
      expect(props.loadTree).toHaveBeenCalledWith('C:/repo', 'src', false),
    );

    await act(async () => {
      first.resolve(tree('C:/repo', [entry('stale.ts', 'file')]));
      second.resolve(tree('C:/repo/src', [entry('fresh.ts', 'file', 'src')]));
    });

    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(1));
    expect(screen.getByRole('option').textContent).toContain('fresh.ts');
    expect(screen.queryByText(/stale\.ts/)).toBeNull();
  });

  it('关闭菜单后到达的过期 @ 响应不会重新打开菜单', async () => {
    const pending = deferred<TreeResponse>();
    const props = baseProps();
    props.loadTree = vi
      .fn<(root: string, path: string, showHidden: boolean) => Promise<TreeResponse>>()
      .mockReturnValue(pending.promise);
    render(<Composer {...props} />);
    const el = textarea();
    el.focus();

    fireEvent.change(el, { target: { value: '@' } });
    await waitFor(() => expect(props.loadTree).toHaveBeenCalled());
    fireEvent.keyDown(el, { key: 'Escape' });

    await act(async () => {
      pending.resolve(tree('C:/repo', [entry('late.ts', 'file')]));
    });
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('@ 列表最多 30 项且目录在前', async () => {
    const entries: DirEntry[] = [];
    for (let index = 0; index < 20; index += 1) {
      entries.push(entry(`file-${String(index).padStart(2, '0')}.txt`, 'file'));
      entries.push(entry(`dir-${String(index).padStart(2, '0')}`, 'dir'));
    }
    const props = baseProps();
    props.loadTree.mockResolvedValue(tree('C:/repo', entries));
    render(<Composer {...props} />);
    const el = textarea();

    fireEvent.change(el, { target: { value: '@' } });

    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(30));
    const texts = screen.getAllByRole('option').map((option) => option.textContent ?? '');
    for (let index = 0; index < 20; index += 1) {
      expect(texts[index]).toContain('dir-');
    }
    for (let index = 20; index < 30; index += 1) {
      expect(texts[index]).toContain('file-');
    }
  });

  it('重渲染传入新的 loadTree 身份时不取消挂起请求也不重新请求', async () => {
    const pending = deferred<TreeResponse>();
    const firstLoad = vi
      .fn<(root: string, path: string, showHidden: boolean) => Promise<TreeResponse>>()
      .mockReturnValue(pending.promise);
    const secondLoad = vi
      .fn<(root: string, path: string, showHidden: boolean) => Promise<TreeResponse>>()
      .mockResolvedValue(tree('C:/repo', [entry('other.ts', 'file')]));
    const props = baseProps();
    props.loadTree = firstLoad;
    const { rerender } = render(<Composer {...props} />);
    const el = textarea();

    fireEvent.change(el, { target: { value: '@' } });
    await waitFor(() => expect(firstLoad).toHaveBeenCalledTimes(1));

    rerender(<Composer {...props} loadTree={secondLoad} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(secondLoad).not.toHaveBeenCalled();
    expect(firstLoad).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve(tree('C:/repo', [entry('alpha.ts', 'file')]));
    });
    expect(await screen.findByRole('option')).toBeTruthy();
    expect(screen.getByRole('option').textContent).toContain('alpha.ts');
  });

  it('重渲染传入新的 loadTree 身份时不重置当前选中项', async () => {
    const treeWithTwoFiles = tree('C:/repo', [
      entry('alpha.ts', 'file'),
      entry('beta.ts', 'file'),
    ]);
    const firstLoad = vi
      .fn<(root: string, path: string, showHidden: boolean) => Promise<TreeResponse>>()
      .mockResolvedValue(treeWithTwoFiles);
    const secondLoad = vi
      .fn<(root: string, path: string, showHidden: boolean) => Promise<TreeResponse>>()
      .mockResolvedValue(treeWithTwoFiles);
    const props = baseProps();
    props.loadTree = firstLoad;
    const { rerender } = render(<Composer {...props} />);
    const el = textarea();
    el.focus();

    fireEvent.change(el, { target: { value: '@' } });
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(2));
    fireEvent.keyDown(el, { key: 'ArrowDown' });
    const selectedText = () =>
      screen
        .getAllByRole('option')
        .find((option) => option.getAttribute('aria-selected') === 'true')?.textContent ?? '';
    expect(selectedText()).toContain('beta.ts');

    rerender(<Composer {...props} loadTree={secondLoad} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(selectedText()).toContain('beta.ts');
    expect(firstLoad).toHaveBeenCalledTimes(1);
    expect(secondLoad).not.toHaveBeenCalled();
  });

  it('@ 文件树加载失败时静默降级，不阻塞发送', async () => {
    const props = baseProps();
    props.loadTree.mockRejectedValue(new Error('failed'));
    render(<Composer {...props} />);
    const el = textarea();
    el.focus();

    fireEvent.change(el, { target: { value: '@' } });
    await waitFor(() => expect(props.loadTree).toHaveBeenCalled());
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByRole('listbox')).toBeNull();

    fireEvent.keyDown(el, { key: 'Enter' });
    expect(props.onSend).toHaveBeenCalledTimes(1);
    expect(props.onSend.mock.calls[0]?.[0]).toBe('@');
  });

  it('Esc 关闭后发送原始 slash 文本不补全', async () => {
    const props = baseProps();
    props.commands = COMMANDS;
    render(<Composer {...props} />);
    const el = textarea();
    el.focus();

    fireEvent.change(el, { target: { value: '/help' } });
    await screen.findByRole('listbox');
    fireEvent.keyDown(el, { key: 'Escape' });
    fireEvent.keyDown(el, { key: 'Enter' });

    expect(props.onSend).toHaveBeenCalledTimes(1);
    expect(props.onSend.mock.calls[0]?.[0]).toBe('/help');
  });

  it('已结束的 @ 引用与内部空白按原样发送，仅裁剪首尾空白', async () => {
    const props = baseProps();
    render(<Composer {...props} />);
    const el = textarea();
    el.focus();

    fireEvent.change(el, { target: { value: '  看 @src/file  然后继续  ' } });
    expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.keyDown(el, { key: 'Enter' });

    expect(props.onSend).toHaveBeenCalledTimes(1);
    expect(props.onSend.mock.calls[0]?.[0]).toBe('看 @src/file  然后继续');
  });
});
