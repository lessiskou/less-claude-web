import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { FilePreviewResponse, TreeResponse } from '../../../shared/types';
import FilePanel, { type FilePanelProps } from './FilePanel';

const ROOT = 'C:\\项目空间';
const README = `${ROOT}\\README.md`;

function makeLoadTree(): FilePanelProps['loadTree'] {
  return vi.fn<FilePanelProps['loadTree']>(async (_root, path): Promise<TreeResponse> => ({
    root: ROOT,
    path,
    entries: [
      { name: 'README.md', path: README, kind: 'file' },
      { name: 'src', path: `${ROOT}\\src`, kind: 'dir' },
    ],
  }));
}

function makeLoadFile(): FilePanelProps['loadFile'] {
  return vi.fn<FilePanelProps['loadFile']>(
    async (_root, path): Promise<FilePreviewResponse> => ({
      kind: 'text',
      path,
      size: 15,
      content: '预览内容',
      truncated: false,
      language: 'text',
    }),
  );
}

function setup(overrides: Partial<FilePanelProps> = {}) {
  const loadTree = overrides.loadTree ?? makeLoadTree();
  const loadFile = overrides.loadFile ?? makeLoadFile();
  const rawUrl = overrides.rawUrl ?? vi.fn<FilePanelProps['rawUrl']>((_r, path) => path);
  const view = render(
    <FilePanel
      cwd={ROOT}
      theme="light"
      loadTree={loadTree}
      loadFile={loadFile}
      rawUrl={rawUrl}
      {...overrides}
    />,
  );
  return { ...view, loadTree, loadFile };
}

describe('FilePanel', () => {
  it('未选择会话时显示指定文案且没有折叠控件', () => {
    setup({ cwd: null });

    expect(screen.getByText('选择一个会话以查看项目文件')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '折叠文件面板' })).toBeNull();
    expect(screen.queryByRole('button', { name: '展开文件面板' })).toBeNull();
  });

  it('折叠文件面板后隐藏树与预览并显示展开控件，展开后恢复', async () => {
    const user = userEvent.setup();
    setup();

    expect(await screen.findByRole('button', { name: 'README.md' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '折叠文件面板' })).toBeTruthy();
    expect(screen.getByText('文件树')).toBeTruthy();
    expect(screen.getByText('从上方文件树选择文件预览。')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '折叠文件面板' }));

    expect(screen.queryByRole('button', { name: '折叠文件面板' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'README.md' })).toBeNull();
    const expand = screen.getByRole('button', { name: '展开文件面板' });
    expect(expand.getAttribute('title')).toBe('展开文件面板');

    await user.click(expand);

    expect(await screen.findByRole('button', { name: 'README.md' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '折叠文件面板' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '展开文件面板' })).toBeNull();
  });

  it('折叠并展开后保留已打开的预览和已加载的树缓存', async () => {
    const user = userEvent.setup();
    const { loadTree, loadFile } = setup();

    await user.click(await screen.findByRole('button', { name: 'README.md' }));
    expect(await screen.findByRole('button', { name: '关闭预览' })).toBeTruthy();
    expect(loadFile).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: '折叠文件面板' }));
    expect(screen.queryByRole('button', { name: '关闭预览' })).toBeNull();

    await user.click(screen.getByRole('button', { name: '展开文件面板' }));
    expect(screen.getByRole('button', { name: '关闭预览' })).toBeTruthy();
    expect(screen.getByText('预览内容')).toBeTruthy();
    expect(loadFile).toHaveBeenCalledTimes(1);
    expect(loadTree).toHaveBeenCalledTimes(1);
  });

  it('折叠状态变化时通知父级，供 App 调整右栏宽度', async () => {
    const user = userEvent.setup();
    const onCollapsedChange = vi.fn<(collapsed: boolean) => void>();
    setup({ onCollapsedChange });

    expect(onCollapsedChange).toHaveBeenLastCalledWith(false);
    await user.click(await screen.findByRole('button', { name: '折叠文件面板' }));
    expect(onCollapsedChange).toHaveBeenLastCalledWith(true);
    await user.click(screen.getByRole('button', { name: '展开文件面板' }));
    expect(onCollapsedChange).toHaveBeenLastCalledWith(false);
  });
});
