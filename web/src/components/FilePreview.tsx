import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { X } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { Components } from 'react-markdown';
import {
  bundledLanguages,
  createHighlighter,
  type BundledLanguage,
  type Highlighter,
} from 'shiki';
import type { FilePreviewResponse } from '../../../shared/types';
import { formatBytes } from '../format';
import type { Theme } from '../theme';

export interface FilePreviewProps {
  root: string;
  path: string;
  theme: Theme;
  loadFile(root: string, path: string): Promise<FilePreviewResponse>;
  rawUrl(root: string, path: string): string;
  highlight?: (code: string, language: string | undefined, theme: Theme) => Promise<string>;
  onClose(): void;
}

type TextPreview = Extract<FilePreviewResponse, { kind: 'text' }>;

type PreviewState =
  | { status: 'loading' }
  | { status: 'loaded'; data: FilePreviewResponse }
  | { status: 'error'; message: string };

/** 超过此体积的文本不做语法高亮（原始代码仍可阅读）。 */
const HIGHLIGHT_LIMIT_BYTES = 200 * 1024;
const TRUNCATED_NOTICE = '文件超过 1 MB，仅显示前 1 MB';
const PLAIN_LANGUAGES = new Set(['text', 'plaintext', 'txt', 'ansi']);

// Shiki 懒加载单例：首个文本预览才创建，语言按需加载；失败后允许下次重试。
let highlighterPromise: Promise<Highlighter> | null = null;

function getHighlighter(): Promise<Highlighter> {
  if (highlighterPromise === null) {
    highlighterPromise = createHighlighter({
      themes: ['github-light', 'github-dark'],
      langs: [],
    }).catch((error: unknown) => {
      highlighterPromise = null;
      throw error;
    });
  }
  return highlighterPromise;
}

async function defaultHighlight(
  code: string,
  language: string | undefined,
  theme: Theme,
): Promise<string> {
  if (language === undefined || language.length === 0) {
    throw new Error('缺少高亮语言');
  }
  const highlighter = await getHighlighter();
  const lang = language as BundledLanguage;
  await highlighter.loadLanguage(lang);
  return highlighter.codeToHtml(code, {
    lang,
    theme: theme === 'dark' ? 'github-dark' : 'github-light',
  });
}

function messageOf(error: unknown): string {
  return error instanceof Error && error.message.length > 0 ? error.message : '未知错误';
}

function baseName(path: string): string {
  const parts = path.split(/[\\/]+/).filter((part) => part.length > 0);
  return parts.at(-1) ?? path;
}

function isMarkdownText(data: TextPreview, path: string): boolean {
  return data.language === 'markdown' || /\.(md|markdown)$/i.test(path);
}

function shouldHighlight(data: TextPreview): boolean {
  if (data.size > HIGHLIGHT_LIMIT_BYTES) {
    return false;
  }
  if (data.language === undefined) {
    return false;
  }
  const language = data.language.toLowerCase();
  if (PLAIN_LANGUAGES.has(language)) {
    return false;
  }
  // 未注册的语言不尝试加载语法，避免无谓的加载失败。
  return Object.prototype.hasOwnProperty.call(bundledLanguages, language);
}

/** react-markdown 会把 hast 节点塞进 props；剥离后再落到 DOM。 */
function stripNode<T extends { node?: unknown }>(props: T): Omit<T, 'node'> {
  const { node, ...rest } = props;
  void node;
  return rest;
}

/** markdown 预览沿用 MessageList 的安静排版；不开启 raw HTML。 */
const markdownComponents: Components = {
  a: (props) => (
    <a
      {...stripNode(props)}
      target="_blank"
      rel="noopener noreferrer"
      style={{ color: 'var(--accent)', textDecoration: 'underline' }}
    />
  ),
  p: (props) => <p {...stripNode(props)} style={{ margin: '0 0 8px' }} />,
  ul: (props) => (
    <ul {...stripNode(props)} style={{ margin: '0 0 8px', paddingLeft: 20, listStyle: 'disc' }} />
  ),
  ol: (props) => <ol {...stripNode(props)} style={{ margin: '0 0 8px', paddingLeft: 20 }} />,
  li: (props) => <li {...stripNode(props)} style={{ margin: '2px 0' }} />,
  h1: (props) => (
    <h1 {...stripNode(props)} style={{ margin: '12px 0 6px', fontSize: 17, fontWeight: 650 }} />
  ),
  h2: (props) => (
    <h2 {...stripNode(props)} style={{ margin: '12px 0 6px', fontSize: 15.5, fontWeight: 650 }} />
  ),
  h3: (props) => (
    <h3 {...stripNode(props)} style={{ margin: '10px 0 4px', fontSize: 14, fontWeight: 650 }} />
  ),
  blockquote: (props) => (
    <blockquote
      {...stripNode(props)}
      style={{
        margin: '0 0 8px',
        paddingLeft: 10,
        borderLeft: '2px solid var(--line-strong)',
        color: 'var(--muted)',
      }}
    />
  ),
  code: (props) => (
    <code
      {...stripNode(props)}
      style={{
        fontFamily: 'var(--mono)',
        fontSize: 12.5,
        background: 'var(--bg)',
        border: '1px solid var(--line)',
        borderRadius: 3,
        padding: '0 4px',
      }}
    />
  ),
  pre: (props) => (
    <pre
      {...stripNode(props)}
      style={{
        margin: '0 0 8px',
        padding: '8px 10px',
        background: 'var(--bg)',
        border: '1px solid var(--line)',
        borderRadius: 4,
        overflow: 'auto',
        fontSize: 12.5,
        lineHeight: 1.55,
      }}
    />
  ),
  table: (props) => (
    <table
      {...stripNode(props)}
      style={{
        margin: '0 0 8px',
        borderCollapse: 'collapse',
        fontSize: 12.5,
        display: 'block',
        overflow: 'auto',
      }}
    />
  ),
  th: (props) => (
    <th
      {...stripNode(props)}
      style={{
        border: '1px solid var(--line)',
        padding: '3px 8px',
        background: 'var(--raised)',
        textAlign: 'left',
      }}
    />
  ),
  td: (props) => (
    <td {...stripNode(props)} style={{ border: '1px solid var(--line)', padding: '3px 8px' }} />
  ),
};

const gutterStyle: CSSProperties = {
  margin: 0,
  flex: 'none',
  padding: '0 8px 0 4px',
  textAlign: 'right',
  color: 'var(--faint)',
  background: 'var(--bg)',
  borderRight: '1px solid var(--line)',
  fontFamily: 'var(--mono)',
  fontSize: 12,
  lineHeight: 1.55,
  userSelect: 'none',
};

/** 源码视图：行号 gutter + 高亮 HTML（唯一允许 innerHTML 的位置）。 */
function SourceView({ content, highlighted }: { content: string; highlighted: string | null }) {
  const lineCount = content.split('\n').length;
  const lineNumbers = Array.from({ length: lineCount }, (_, index) => index + 1).join('\n');
  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', width: '100%', minWidth: 0 }}>
      <pre
        data-testid="file-line-numbers"
        aria-hidden="true"
        style={{
          ...gutterStyle,
          minWidth: `${String(lineCount).length + 1}ch`,
          // Shiki 的 <pre> 带 1em 默认外边距；gutter 用同样的顶部偏移保持行对齐。
          paddingTop: highlighted === null ? 0 : 12,
        }}
      >
        {lineNumbers}
      </pre>
      {highlighted === null ? (
        <pre
          style={{
            margin: 0,
            padding: '0 10px',
            flex: '1 1 0',
            minWidth: 0,
            overflowX: 'auto',
            color: 'var(--text)',
            fontSize: 12,
            lineHeight: 1.55,
            whiteSpace: 'pre',
          }}
        >
          {content}
        </pre>
      ) : (
        <div
          style={{
            flex: '1 1 0',
            minWidth: 0,
            padding: '0 10px',
            overflowX: 'auto',
            fontSize: 12,
            lineHeight: 1.55,
          }}
          dangerouslySetInnerHTML={{ __html: highlighted }}
        />
      )}
    </div>
  );
}

function toggleStyle(active: boolean): CSSProperties {
  return {
    background: active ? 'var(--accent-soft)' : 'transparent',
    border: `1px solid ${active ? 'var(--line-strong)' : 'var(--line)'}`,
    borderRadius: 3,
    color: active ? 'var(--accent)' : 'var(--muted)',
    cursor: 'pointer',
    font: 'inherit',
    fontSize: 11.5,
    lineHeight: '18px',
    padding: '0 6px',
  };
}

/** 右栏预览：文本 / markdown / 图片 / 二进制；只读，不写入任何文件。 */
export default function FilePreview({
  root,
  path,
  theme,
  loadFile,
  rawUrl,
  highlight,
  onClose,
}: FilePreviewProps) {
  const [preview, setPreview] = useState<PreviewState>({ status: 'loading' });
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const [showSource, setShowSource] = useState(false);
  const loadFileRef = useRef(loadFile);
  loadFileRef.current = loadFile;
  const highlightRef = useRef(highlight);
  highlightRef.current = highlight;

  useEffect(() => {
    let active = true;
    setPreview({ status: 'loading' });
    setHighlighted(null);
    setShowSource(false);
    loadFileRef
      .current(root, path)
      .then((data) => {
        if (active) {
          setPreview({ status: 'loaded', data });
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setPreview({ status: 'error', message: messageOf(error) });
        }
      });
    return () => {
      active = false;
    };
  }, [root, path]);

  useEffect(() => {
    if (preview.status !== 'loaded' || preview.data.kind !== 'text') {
      setHighlighted(null);
      return;
    }
    const data = preview.data;
    if (!shouldHighlight(data)) {
      setHighlighted(null);
      return;
    }
    let active = true;
    const highlighter = highlightRef.current ?? defaultHighlight;
    highlighter(data.content, data.language, theme)
      .then((html) => {
        if (active) {
          setHighlighted(html);
        }
      })
      .catch(() => {
        // 语法未知或高亮器不可用：回退为纯文本。
        if (active) {
          setHighlighted(null);
        }
      });
    return () => {
      active = false;
    };
  }, [preview, theme]);

  const data = preview.status === 'loaded' ? preview.data : null;
  const isMarkdown = data !== null && data.kind === 'text' && isMarkdownText(data, path);

  let body: ReactNode;
  if (preview.status === 'loading') {
    body = <div style={{ color: 'var(--faint)', fontSize: 13 }}>加载中…</div>;
  } else if (preview.status === 'error') {
    body = (
      <div style={{ color: 'var(--err)', fontSize: 12.5, lineHeight: 1.6 }}>
        读取文件失败：{preview.message}
      </div>
    );
  } else if (data?.kind === 'image') {
    body = (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
        <img
          src={rawUrl(root, path)}
          alt={baseName(path)}
          style={{
            maxWidth: '100%',
            objectFit: 'contain',
            background: 'var(--bg)',
            border: '1px solid var(--line)',
            borderRadius: 4,
            display: 'block',
          }}
        />
        <span style={{ color: 'var(--faint)', fontSize: 11.5 }}>
          {formatBytes(data.size)} · <span className="mono">{data.mime}</span>
        </span>
      </div>
    );
  } else if (data?.kind === 'binary') {
    body = (
      <div>
        <div style={{ color: 'var(--faint)', fontSize: 11.5 }}>
          <span>{formatBytes(data.size)}</span> · <span className="mono">{data.mime}</span>
        </div>
        <div
          style={{
            borderLeft: '2px solid var(--warn)',
            padding: '4px 10px',
            marginTop: 8,
            background: 'var(--panel)',
            color: 'var(--warn)',
            fontSize: 12.5,
            lineHeight: 1.6,
          }}
        >
          无法预览
        </div>
      </div>
    );
  } else if (data?.kind === 'text') {
    body = (
      <>
        {data.truncated && (
          <div
            style={{
              borderLeft: '2px solid var(--warn)',
              padding: '4px 10px',
              marginBottom: 8,
              background: 'var(--panel)',
              color: 'var(--warn)',
              fontSize: 11.5,
              lineHeight: 1.6,
            }}
          >
            {TRUNCATED_NOTICE}
          </div>
        )}
        {isMarkdown && !showSource ? (
          <div style={{ fontSize: 13, lineHeight: 1.7, color: 'var(--text)', wordBreak: 'break-word' }}>
            <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
              {data.content}
            </ReactMarkdown>
          </div>
        ) : (
          <SourceView content={data.content} highlighted={highlighted} />
        )}
      </>
    );
  } else {
    body = null;
  }

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        flex: '1 1 58%',
        minHeight: 0,
      }}
    >
      <header className="pane-head" style={{ borderTop: '1px solid var(--line)' }}>
        <span
          className="mono min-w-0 truncate text-[12px]"
          title={path}
          style={{ color: 'var(--text-dim)' }}
        >
          {baseName(path)}
        </span>
        <span className="ml-auto flex flex-none items-center gap-1">
          {isMarkdown && (
            <>
              <button
                type="button"
                aria-pressed={showSource}
                onClick={() => setShowSource(true)}
                style={toggleStyle(showSource)}
              >
                看源码
              </button>
              <button
                type="button"
                aria-pressed={!showSource}
                onClick={() => setShowSource(false)}
                style={toggleStyle(!showSource)}
              >
                看预览
              </button>
            </>
          )}
          <button
            type="button"
            aria-label="关闭预览"
            title="关闭预览"
            onClick={onClose}
            className="flex items-center rounded p-1"
            style={{
              background: 'transparent',
              border: 'none',
              color: 'var(--muted)',
              cursor: 'pointer',
            }}
          >
            <X size={14} />
          </button>
        </span>
      </header>
      <div className="pane-body" style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
        {body}
      </div>
    </div>
  );
}
