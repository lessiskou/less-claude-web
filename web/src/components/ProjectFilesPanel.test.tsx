import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { TreeResponse } from '../../../shared/types';
import ProjectFilesPanel, { type ProjectFilesPanelProps } from './ProjectFilesPanel';

const ROOT = 'C:\\项目空间';
const README = `${ROOT}\\README.md`;

function makeLoadTree(): ProjectFilesPanelProps['loadTree'] {
  return vi.fn<ProjectFilesPanelProps['loadTree']>(async (_root, path): Promise<TreeResponse> => ({
    root: ROOT,
    path,
    entries: [
      { name: 'README.md', path: README, kind: 'file' },
      { name: 'src', path: `${ROOT}\\src`, kind: 'dir' },
    ],
  }));
}

function setup(overrides: Partial<ProjectFilesPanelProps> = {}) {
  const loadTree = overrides.loadTree ?? makeLoadTree();
  const onOpenFile = overrides.onOpenFile ?? vi.fn<(path: string) => void>();
  const view = render(
    <ProjectFilesPanel cwd={ROOT} loadTree={loadTree} onOpenFile={onOpenFile} {...overrides} />,
  );
  return { ...view, loadTree, onOpenFile };
}

describe('ProjectFilesPanel', () => {
  it('未选择会话时显示指定文案', () => {
    setup({ cwd: null });

    expect(screen.getByText('选择一个会话以查看项目文件')).toBeTruthy();
    expect(screen.queryByText('项目目录')).toBeNull();
  });

  it('加载并显示项目目录树与标题', async () => {
    const { loadTree } = setup();

    expect(screen.getByText('项目目录')).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'README.md' })).toBeTruthy();
    expect(loadTree).toHaveBeenCalledWith(ROOT, ROOT, false);
  });

  it('点击刷新按钮重新加载文件树', async () => {
    const user = userEvent.setup();
    const { loadTree } = setup();

    await screen.findByRole('button', { name: 'README.md' });
    expect(loadTree).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: '刷新文件树' }));
    await waitFor(() => expect(loadTree).toHaveBeenCalledTimes(2));
  });

  it('切换显示隐藏文件后以 showHidden: true 加载', async () => {
    const user = userEvent.setup();
    const { loadTree } = setup();

    await screen.findByRole('button', { name: 'README.md' });
    await user.click(screen.getByLabelText('显示隐藏文件'));

    await waitFor(() =>
      expect(loadTree).toHaveBeenCalledWith(ROOT, ROOT, true),
    );
  });

  it('点击文件时以文件路径调用 onOpenFile', async () => {
    const user = userEvent.setup();
    const { onOpenFile } = setup();

    await user.click(await screen.findByRole('button', { name: 'README.md' }));
    expect(onOpenFile).toHaveBeenCalledWith(README);
  });
});
