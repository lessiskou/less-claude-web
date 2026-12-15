import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { FilePreviewResponse } from '../../../shared/types';
import FilePreview, { type FilePreviewProps } from './FilePreview';

const ROOT = 'C:\\项目';
const CODE_PATH = `${ROOT}\\src\\main.ts`;
const MARKDOWN_PATH = `${ROOT}\\README.md`;
const IMAGE_PATH = `${ROOT}\\assets\\logo.png`;
const BINARY_PATH = `${ROOT}\\bin\\app.exe`;
const RAW_URL = '/api/fs/file?root=C%3A%5C%E9%A1%B9%E7%9B%AE&path=logo.png&raw=1';

const TEXT_CONTENT = 'const a = 1;\nconst b = 2;';

type TextPreview = Extract<FilePreviewResponse, { kind: 'text' }>;
type Highlight = NonNullable<FilePreviewProps['highlight']>;

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function textPreview(overrides: Partial<TextPreview> = {}): TextPreview {
  return {
    kind: 'text',
    path: CODE_PATH,
    size: 128,
    content: TEXT_CONTENT,
    truncated: false,
    language: 'typescript',
    ...overrides,
  };
}

function fakeHighlight(): Highlight {
  return vi.fn<Highlight>(
    async (code: string) => `<span data-hl="1">${escapeHtml(code)}</span>`,
  );
}

function renderPreview(
  load: FilePreviewResponse,
  overrides: Partial<FilePreviewProps> = {},
) {
  const loadFile =
    overrides.loadFile ?? vi.fn<FilePreviewProps['loadFile']>(async () => load);
  const highlight = overrides.highlight ?? fakeHighlight();
  const rawUrl =
    overrides.rawUrl ?? vi.fn<FilePreviewProps['rawUrl']>(() => RAW_URL);
  const onClose = overrides.onClose ?? vi.fn<FilePreviewProps['onClose']>();
  const props: FilePreviewProps = {
    root: ROOT,
    path: CODE_PATH,
    theme: 'light',
    loadFile,
    rawUrl,
    highlight,
    onClose,
    ...overrides,
  };
  const view = render(<FilePreview {...props} />);
  return { ...view, loadFile, highlight, rawUrl, onClose, props };
}

describe('FilePreview', () => {
  it('文本文件渲染注入的高亮 HTML 与逐行行号', async () => {
    const { highlight, container } = renderPreview(textPreview());

    expect(await screen.findByTestId('file-line-numbers')).toBeTruthy();
    expect(screen.getByTestId('file-line-numbers').textContent).toBe('1\n2');

    await waitFor(() => {
      expect(highlight).toHaveBeenCalledWith(TEXT_CONTENT, 'typescript', 'light');
      expect(container.querySelector('[data-hl="1"]')).not.toBeNull();
    });
    expect(container.querySelector('[data-hl="1"]')?.textContent).toBe(TEXT_CONTENT);
  });

  it('截断的文本显示 1 MB 截断提示', async () => {
    renderPreview(
      textPreview({
        size: 1_048_577,
        content: 'partial content',
        truncated: true,
      }),
    );

    expect(await screen.findByText('文件超过 1 MB，仅显示前 1 MB')).toBeTruthy();
  });

  it('markdown 默认渲染预览，看源码 / 看预览可切换', async () => {
    const user = userEvent.setup();
    const { container } = renderPreview(
      textPreview({
        path: MARKDOWN_PATH,
        language: 'markdown',
        content: '# 标题\n\n**粗体**',
      }),
      { path: MARKDOWN_PATH },
    );

    expect(await screen.findByRole('heading', { name: '标题' })).toBeTruthy();
    expect(screen.getByText('粗体')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '看源码' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: '标题' })).toBeNull());
    expect(container.textContent).toContain('# 标题');
    expect(screen.getByTestId('file-line-numbers').textContent).toBe('1\n2\n3');
    expect(screen.getByRole('button', { name: '看源码' }).getAttribute('aria-pressed')).toBe(
      'true',
    );

    await user.click(screen.getByRole('button', { name: '看预览' }));
    expect(await screen.findByRole('heading', { name: '标题' })).toBeTruthy();
  });

  it('图片用 rawUrl 渲染 img，alt 为文件名', async () => {
    const rawUrl = vi.fn<FilePreviewProps['rawUrl']>(() => RAW_URL);
    renderPreview(
      { kind: 'image', path: IMAGE_PATH, size: 2_048, mime: 'image/png' },
      { path: IMAGE_PATH, rawUrl },
    );

    const image = await screen.findByRole('img');
    expect(image.getAttribute('src')).toBe(RAW_URL);
    expect(image.getAttribute('alt')).toBe('logo.png');
    expect(rawUrl).toHaveBeenCalledWith(ROOT, IMAGE_PATH);
    expect(screen.queryByText('无法预览')).toBeNull();
  });

  it('二进制文件显示体积 / MIME 与无法预览，不渲染图片', async () => {
    renderPreview(
      {
        kind: 'binary',
        path: BINARY_PATH,
        size: 2_048,
        mime: 'application/octet-stream',
        message: '无法预览二进制文件',
      },
      { path: BINARY_PATH },
    );

    expect(await screen.findByText('无法预览')).toBeTruthy();
    expect(screen.getByText(/2\.0 KB/)).toBeTruthy();
    expect(screen.getByText('application/octet-stream')).toBeTruthy();
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('超过 200 KB 的文本跳过高亮，按纯文本显示', async () => {
    const highlight = fakeHighlight();
    renderPreview(
      textPreview({ size: 200 * 1024 + 1, content: 'const big = true;' }),
      { highlight },
    );

    expect(await screen.findByText('const big = true;')).toBeTruthy();
    expect(highlight).not.toHaveBeenCalled();
  });

  it('未知语言跳过高亮，按纯文本显示', async () => {
    const highlight = fakeHighlight();
    renderPreview(textPreview({ language: undefined, content: 'plain words' }), { highlight });

    expect(await screen.findByText('plain words')).toBeTruthy();
    expect(highlight).not.toHaveBeenCalled();
  });

  it('无法识别的语言字符串同样跳过高亮', async () => {
    const highlight = fakeHighlight();
    renderPreview(
      textPreview({ language: 'not-a-real-language', content: 'unknown language' }),
      { highlight },
    );

    expect(await screen.findByText('unknown language')).toBeTruthy();
    expect(highlight).not.toHaveBeenCalled();
  });

  it('高亮失败时回退为纯文本', async () => {
    const highlight = vi.fn<Highlight>(async () => {
      throw new Error('没有该语言的语法');
    });
    const { container } = renderPreview(textPreview(), { highlight });

    expect(await screen.findByText(/const a = 1;/)).toBeTruthy();
    expect(container.querySelector('[data-hl="1"]')).toBeNull();
  });

  it('关闭按钮调用 onClose', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn<FilePreviewProps['onClose']>();
    renderPreview(textPreview(), { onClose });

    await user.click(screen.getByRole('button', { name: '关闭预览' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('读取失败时显示中文错误信息', async () => {
    const loadFile = vi.fn<FilePreviewProps['loadFile']>(async () => {
      throw new Error('文件或目录不存在。');
    });
    renderPreview(textPreview(), { loadFile });

    expect(await screen.findByText(/文件或目录不存在/)).toBeTruthy();
  });

  it('主题切换后重新高亮并传入当前主题', async () => {
    const highlight = fakeHighlight();
    const { rerender, ...rest } = renderPreview(textPreview(), { highlight });

    await waitFor(() => {
      expect(highlight).toHaveBeenLastCalledWith(TEXT_CONTENT, 'typescript', 'light');
    });

    rerender(
      <FilePreview
        {...rest.props}
        theme="dark"
        highlight={highlight}
        loadFile={rest.loadFile}
        rawUrl={rest.rawUrl}
        onClose={rest.onClose}
      />,
    );

    await waitFor(() => {
      expect(highlight).toHaveBeenCalledTimes(2);
      expect(highlight).toHaveBeenLastCalledWith(TEXT_CONTENT, 'typescript', 'dark');
    });
  });
});
