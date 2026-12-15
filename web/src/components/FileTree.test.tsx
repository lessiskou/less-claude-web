import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi, type Mock } from 'vitest';
import type { DirEntry, TreeResponse } from '../../../shared/types';
import FileTree, { type FileTreeProps } from './FileTree';

const ROOT = 'C:\\项目空间';
const SRC = `${ROOT}\\src`;
const SRC_INDEX = `${SRC}\\index.ts`;
const README = `${ROOT}\\README.md`;
const HIDDEN_ENV = `${ROOT}\\.env`;

type LoadTreeMock = Mock<FileTreeProps['loadTree']>;

function entry(name: string, path: string, kind: DirEntry['kind'] = 'file'): DirEntry {
  return { name, path, kind };
}

function tree(path: string, entries: DirEntry[]): TreeResponse {
  return { root: ROOT, path, entries };
}

/** 根目录按需返回：隐藏开关打开时多出 `.env`。 */
function makeLoadTree(): LoadTreeMock {
  return vi.fn<FileTreeProps['loadTree']>(async (_root, path, showHidden) => {
    if (path === ROOT) {
      const entries = [entry('src', SRC, 'dir'), entry('README.md', README)];
      if (showHidden) {
        entries.push(entry('.env', HIDDEN_ENV));
      }
      return tree(ROOT, entries);
    }
    if (path === SRC) {
      return tree(SRC, [entry('index.ts', SRC_INDEX)]);
    }
    throw new Error(`未预期的路径：${path}`);
  });
}

function setup(overrides: Partial<FileTreeProps> = {}) {
  const loadTree = (overrides.loadTree ?? makeLoadTree()) as LoadTreeMock;
  const onOpenFile = overrides.onOpenFile ?? vi.fn<FileTreeProps['onOpenFile']>();
  const onToggleHidden =
    overrides.onToggleHidden ?? vi.fn<FileTreeProps['onToggleHidden']>();
  const build = (extra: Partial<FileTreeProps> = {}) => (
    <FileTree
      root={ROOT}
      loadTree={loadTree}
      onOpenFile={onOpenFile}
      showHidden={false}
      onToggleHidden={onToggleHidden}
      refreshKey={0}
      {...overrides}
      {...extra}
    />
  );
  const view = render(build());
  return { ...view, build, loadTree, onOpenFile, onToggleHidden };
}

describe('FileTree', () => {
  it('加载根目录并按服务端返回的顺序渲染目录和文件', async () => {
    const { loadTree } = setup();

    expect(await screen.findByText('src')).toBeTruthy();
    expect(screen.getByText('README.md')).toBeTruthy();
    expect(loadTree).toHaveBeenCalledWith(ROOT, ROOT, false);

    const rowLabels = screen
      .getAllByRole('button')
      .map((button) => button.textContent);
    expect(rowLabels).toEqual(['src', 'README.md']);
  });

  it('点击目录时用目录绝对路径加载并渲染子项', async () => {
    const user = userEvent.setup();
    const { loadTree } = setup();

    await screen.findByText('src');
    await user.click(screen.getByText('src'));

    expect(await screen.findByText('index.ts')).toBeTruthy();
    expect(loadTree).toHaveBeenCalledWith(ROOT, SRC, false);
    expect(screen.getByText('src').closest('button')?.getAttribute('aria-expanded')).toBe(
      'true',
    );
  });

  it('折叠目录隐藏子项，再次展开使用缓存而不重复请求', async () => {
    const user = userEvent.setup();
    const { loadTree } = setup();

    await screen.findByText('src');
    await user.click(screen.getByText('src'));
    expect(await screen.findByText('index.ts')).toBeTruthy();

    await user.click(screen.getByText('src'));
    expect(screen.queryByText('index.ts')).toBeNull();

    await user.click(screen.getByText('src'));
    expect(await screen.findByText('index.ts')).toBeTruthy();

    const srcCalls = loadTree.mock.calls.filter(([, path]) => path === SRC);
    expect(srcCalls).toHaveLength(1);
  });

  it('点击文件调用 onOpenFile 并高亮当前文件', async () => {
    const user = userEvent.setup();
    const { onOpenFile } = setup();

    await screen.findByText('README.md');
    await user.click(screen.getByText('README.md'));

    expect(onOpenFile).toHaveBeenCalledWith(README);
    expect(
      screen.getByText('README.md').closest('button')?.getAttribute('aria-current'),
    ).toBe('true');
  });

  it('点击显示隐藏文件开关调用 onToggleHidden', async () => {
    const user = userEvent.setup();
    const { onToggleHidden } = setup();

    await screen.findByText('src');
    const toggle = screen.getByLabelText('显示隐藏文件') as HTMLInputElement;
    expect(toggle.checked).toBe(false);

    await user.click(toggle);
    expect(onToggleHidden).toHaveBeenCalledTimes(1);
  });

  it('showHidden 切换后重新加载根目录并显示隐藏项', async () => {
    const { build, loadTree, rerender } = setup();

    await screen.findByText('src');
    expect(screen.queryByText('.env')).toBeNull();

    rerender(build({ showHidden: true, refreshKey: 1 }));
    expect((screen.getByLabelText('显示隐藏文件') as HTMLInputElement).checked).toBe(true);
    expect(await screen.findByText('.env')).toBeTruthy();
    expect(loadTree).toHaveBeenCalledWith(ROOT, ROOT, true);
  });

  it('refreshKey 变化后重新加载根目录并丢弃缓存的子项', async () => {
    const user = userEvent.setup();
    const { build, loadTree, rerender } = setup();

    await screen.findByText('src');
    await user.click(screen.getByText('src'));
    expect(await screen.findByText('index.ts')).toBeTruthy();

    rerender(build({ refreshKey: 1 }));
    await waitFor(() => {
      const rootCalls = loadTree.mock.calls.filter(([, path]) => path === ROOT);
      expect(rootCalls).toHaveLength(2);
    });
    await waitFor(() => expect(screen.queryByText('index.ts')).toBeNull());
    expect(await screen.findByText('src')).toBeTruthy();

    await user.click(screen.getByText('src'));
    expect(await screen.findByText('index.ts')).toBeTruthy();

    const srcCalls = loadTree.mock.calls.filter(([, path]) => path === SRC);
    expect(srcCalls).toHaveLength(2);
  });

  it('目录加载失败时在目录下方显示中文错误信息', async () => {
    const user = userEvent.setup();
    const loadTree = vi.fn<FileTreeProps['loadTree']>(async (_root, path) => {
      if (path === ROOT) {
        return tree(ROOT, [entry('src', SRC, 'dir')]);
      }
      throw new Error('读取目录失败');
    });
    setup({ loadTree });

    await screen.findByText('src');
    await user.click(screen.getByText('src'));

    expect(await screen.findByText('加载失败：读取目录失败')).toBeTruthy();
  });

  it('根目录加载失败时显示中文错误信息', async () => {
    const loadTree = vi.fn<FileTreeProps['loadTree']>(async () => {
      throw new Error('无法连接本地服务');
    });
    setup({ loadTree });

    expect(await screen.findByText('加载文件树失败：无法连接本地服务')).toBeTruthy();
  });
});
