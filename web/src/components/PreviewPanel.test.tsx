import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FilePreviewResponse } from '../../../shared/types';
import type { FilePreviewProps } from './FilePreview';
import type { PreviewPanelProps } from './PreviewPanel';

const captured = vi.hoisted(() => ({
  props: null as FilePreviewProps | null,
}));

vi.mock('./FilePreview', async () => {
  const React = await import('react');
  return {
    default: (props: FilePreviewProps) => {
      captured.props = props;
      const [content, setContent] = React.useState<string | null>(null);
      React.useEffect(() => {
        let active = true;
        props.loadFile(props.root, props.path).then((response) => {
          if (active && response.kind === 'text') {
            setContent(response.content);
          }
        });
        return () => {
          active = false;
        };
      }, [props.root, props.path]);
      return React.createElement(
        'div',
        { 'data-testid': 'fake-preview', 'data-theme': props.theme },
        React.createElement(
          'button',
          { type: 'button', 'aria-label': '关闭预览', onClick: props.onClose },
          '关闭',
        ),
        content === null ? null : React.createElement('span', null, content),
      );
    },
  };
});

import PreviewPanel from './PreviewPanel';

const ROOT = 'C:\\项目空间';
const README = `${ROOT}\\README.md`;

function makeLoadFile(): PreviewPanelProps['loadFile'] {
  return vi.fn<PreviewPanelProps['loadFile']>(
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

function setup(overrides: Partial<PreviewPanelProps> = {}) {
  const loadFile = overrides.loadFile ?? makeLoadFile();
  const rawUrl = overrides.rawUrl ?? vi.fn<PreviewPanelProps['rawUrl']>((_root, path) => path);
  const onClose = overrides.onClose ?? vi.fn<() => void>();
  const view = render(
    <PreviewPanel
      cwd={ROOT}
      selectedPath={README}
      loadFile={loadFile}
      rawUrl={rawUrl}
      theme="light"
      onClose={onClose}
      {...overrides}
    />,
  );
  return { ...view, loadFile, rawUrl, onClose };
}

beforeEach(() => {
  captured.props = null;
});

describe('PreviewPanel', () => {
  it('未选择文件时显示精确占位文案', () => {
    setup({ selectedPath: null });

    expect(screen.getByText('从左侧项目目录选择文件预览')).toBeTruthy();
    expect(captured.props).toBeNull();
  });

  it('选中文件时渲染预览内容并连接关闭回调', async () => {
    const user = userEvent.setup();
    const { onClose } = setup();

    expect(await screen.findByText('预览内容')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '关闭预览' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('折叠/展开按钮可访问名称正确并通知父级', async () => {
    const user = userEvent.setup();
    const onCollapsedChange = vi.fn<(collapsed: boolean) => void>();
    setup({ onCollapsedChange });

    await screen.findByText('预览内容');
    expect(onCollapsedChange).toHaveBeenLastCalledWith(false);
    await user.click(screen.getByRole('button', { name: '折叠预览面板' }));
    expect(onCollapsedChange).toHaveBeenLastCalledWith(true);
    expect(screen.getByRole('button', { name: '展开预览面板' })).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '展开预览面板' }));
    expect(onCollapsedChange).toHaveBeenLastCalledWith(false);
    expect(screen.getByRole('button', { name: '折叠预览面板' })).toBeTruthy();
  });

  it('折叠后保留已选文件与已加载预览，不重复请求文件', async () => {
    const user = userEvent.setup();
    const { loadFile } = setup();

    expect(await screen.findByText('预览内容')).toBeTruthy();
    expect(loadFile).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: '折叠预览面板' }));
    expect(screen.queryByRole('button', { name: '关闭预览' })).toBeNull();

    await user.click(screen.getByRole('button', { name: '展开预览面板' }));
    expect(screen.getByRole('button', { name: '关闭预览' })).toBeTruthy();
    expect(screen.getByText('预览内容')).toBeTruthy();
    expect(loadFile).toHaveBeenCalledTimes(1);
  });

  it('将当前主题传给 FilePreview', async () => {
    setup({ theme: 'dark' });

    await waitFor(() => expect(captured.props).not.toBeNull());
    expect(captured.props?.theme).toBe('dark');
    expect(screen.getByTestId('fake-preview').getAttribute('data-theme')).toBe('dark');
  });
});
