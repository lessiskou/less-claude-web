import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { Components } from 'react-markdown';
import type {
  AssistantBlock,
  ChatItem,
  SystemNoteItem,
  ToolResultItem,
  TurnResultItem,
} from '../../../shared/types';
import { formatCost, formatDuration } from '../format';
import ToolCard, { type ToolUseBlock } from './ToolCard';

export interface MessageListProps {
  sessionId: string; items: ChatItem[];
  streaming: { messageId: string; blocks: AssistantBlock[] } | null;
  loadingEarlier: boolean; hasMore: boolean;
  onLoadEarlier(): void;
}

/** 距底 80px 内视为“贴底”，内容更新时才自动滚动。 */
const NEAR_BOTTOM_PX = 80;

const userBubbleStyle: CSSProperties = {
  alignSelf: 'flex-end',
  maxWidth: '78%',
  padding: '6px 12px',
  background: 'var(--accent-soft)',
  border: '1px solid var(--line-strong)',
  borderRadius: '10px 10px 2px 10px',
  fontSize: 13.5,
  lineHeight: 1.6,
  color: 'var(--text)',
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-word',
};

const assistantBlockStyle: CSSProperties = {
  fontSize: 13.5,
  lineHeight: 1.7,
  color: 'var(--text)',
};

const SYSTEM_LEVEL_COLOR: Record<SystemNoteItem['level'], string> = {
  info: 'var(--muted)',
  warning: 'var(--warn)',
  error: 'var(--err)',
};

/** react-markdown 会把 hast 节点塞进 props；剥离后再落到 DOM。 */
function stripNode<T extends { node?: unknown }>(props: T): Omit<T, 'node'> {
  const { node, ...rest } = props;
  void node;
  return rest;
}

/** markdown 元素级样式：仪表盘主题的安静排版，链接一律新标签打开。 */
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
  h4: (props) => (
    <h4 {...stripNode(props)} style={{ margin: '10px 0 4px', fontSize: 13.5, fontWeight: 650 }} />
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

/** 折叠的思考过程：React 控制 <details> 开合，浏览器与 jsdom 行为一致。 */
function ThinkingBlock({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <details
      open={open}
      onClick={(event) => {
        const target = event.target as HTMLElement | null;
        if (target !== null && target.closest('summary') !== null) {
          event.preventDefault();
          setOpen((value) => !value);
        }
      }}
      style={{
        border: '1px solid var(--line)',
        borderRadius: 4,
        padding: '4px 8px',
        background: 'var(--panel)',
        maxWidth: '84ch',
        fontSize: 12,
        color: 'var(--faint)',
      }}
    >
      <summary style={{ cursor: 'pointer', fontSize: 11.5, userSelect: 'none' }}>思考过程</summary>
      <div
        style={{
          marginTop: 4,
          fontSize: 12.5,
          lineHeight: 1.65,
          color: 'var(--muted)',
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-word',
        }}
      >
        {text}
      </div>
    </details>
  );
}

/** 未配对的工具结果：独立小卡。 */
function OrphanResultCard({ result }: { result: ToolResultItem }) {
  return (
    <div
      style={{
        border: `1px solid ${result.isError ? 'var(--err)' : 'var(--line)'}`,
        borderRadius: 6,
        padding: '6px 10px',
        background: 'var(--raised)',
        maxWidth: '84ch',
      }}
    >
      <div style={{ fontSize: 11, color: 'var(--faint)', marginBottom: 2 }}>工具结果</div>
      <pre
        style={{
          margin: 0,
          fontFamily: 'var(--mono)',
          fontSize: 12,
          lineHeight: 1.55,
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-word',
          color: result.isError ? 'var(--err)' : 'var(--text-dim)',
        }}
      >
        {result.content}
      </pre>
      {result.truncated && (
        <div style={{ fontSize: 11, color: 'var(--warn)', marginTop: 2 }}>
          结果已截断，仅显示前段内容。
        </div>
      )}
    </div>
  );
}

function systemNoteStyle(level: SystemNoteItem['level']): CSSProperties {
  return {
    borderLeft: `2px solid ${SYSTEM_LEVEL_COLOR[level]}`,
    padding: '4px 10px',
    background: 'var(--panel)',
    color:
      level === 'error' ? 'var(--err)' : level === 'warning' ? 'var(--warn)' : 'var(--muted)',
    maxWidth: '84ch',
    fontSize: 12.5,
    lineHeight: 1.6,
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
  };
}

function turnFooter(item: TurnResultItem): string {
  const stats = `耗时 ${formatDuration(item.durationMs)} · 费用 ${formatCost(item.costUsd)} · 轮次 ${item.numTurns}`;
  return item.subtype === 'interrupted' ? `已打断 · ${stats}` : stats;
}

function isToolUseLike(block: unknown): block is ToolUseBlock {
  if (block === null || typeof block !== 'object') {
    return false;
  }
  const candidate = block as Partial<ToolUseBlock>;
  return (
    candidate.type === 'tool_use' &&
    typeof candidate.toolUseId === 'string' &&
    typeof candidate.name === 'string'
  );
}

function isToolResultLike(item: unknown): item is ToolResultItem {
  if (item === null || typeof item !== 'object') {
    return false;
  }
  const candidate = item as Partial<ToolResultItem>;
  return (
    candidate.kind === 'tool_result' &&
    typeof candidate.toolUseId === 'string' &&
    typeof candidate.content === 'string'
  );
}

/** 逐块渲染助手内容（保持时间顺序），工具卡带入配对结果。 */
function renderBlocks(
  blocks: AssistantBlock[],
  resultByToolUse: Map<string, ToolResultItem>,
): ReactNode {
  return blocks.map((block, index) => {
    if (block === null || typeof block !== 'object') {
      return null;
    }
    if (block.type === 'text') {
      if (typeof block.text !== 'string') {
        return null;
      }
      return (
        <div key={index} style={assistantBlockStyle}>
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
            {block.text}
          </ReactMarkdown>
        </div>
      );
    }
    if (block.type === 'thinking') {
      if (typeof block.text !== 'string') {
        return null;
      }
      return <ThinkingBlock key={index} text={block.text} />;
    }
    if (isToolUseLike(block)) {
      return (
        <ToolCard
          key={index}
          block={block}
          result={resultByToolUse.get(block.toolUseId)}
        />
      );
    }
    return null;
  });
}

/** 消息流：用户气泡 / 助手 markdown / 思考折叠 / 工具卡 / 系统备注 / 回合脚注。 */
export default function MessageList({
  sessionId,
  items,
  streaming,
  loadingEarlier,
  hasMore,
  onLoadEarlier,
}: MessageListProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const nearBottomRef = useRef(true);

  // 切换会话时回到该会话的底部：上翻状态属于上一个会话，不跨会话继承。
  useEffect(() => {
    nearBottomRef.current = true;
    const element = containerRef.current;
    if (element === null) {
      return;
    }
    try {
      element.scrollTop = element.scrollHeight;
    } catch {
      // 不支持滚动的环境（jsdom）：忽略。
    }
  }, [sessionId]);

  // 贴底时内容更新自动滚动；用户上翻后不打扰。
  useEffect(() => {
    const element = containerRef.current;
    if (element === null || !nearBottomRef.current) {
      return;
    }
    try {
      element.scrollTop = element.scrollHeight;
    } catch {
      // 不支持滚动的环境（jsdom）：忽略。
    }
  }, [items, streaming]);

  const handleScroll = (): void => {
    const element = containerRef.current;
    if (element === null) {
      return;
    }
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
    nearBottomRef.current = distance <= NEAR_BOTTOM_PX;
  };

  // 工具结果按 toolUseId 配对进工具卡；未配对的每个 toolUseId 只渲染第一条。
  const pairedToolUseIds = new Set<string>();
  const resultByToolUse = new Map<string, ToolResultItem>();
  const orphanIndexes = new Set<number>();
  const seenOrphanToolUseIds = new Set<string>();
  // 第一遍：收集全部 tool_use，保证结果出现在调用之前也能正确配对。
  items.forEach((item) => {
    if (item === null || typeof item !== 'object') {
      return;
    }
    if (item.kind === 'assistant' && Array.isArray(item.blocks)) {
      for (const block of item.blocks) {
        if (isToolUseLike(block)) {
          pairedToolUseIds.add(block.toolUseId);
        }
      }
    }
  });
  // 第二遍：结果入图；未配对的每个 toolUseId 只渲染第一条。
  items.forEach((item, index) => {
    if (isToolResultLike(item)) {
      if (!resultByToolUse.has(item.toolUseId)) {
        resultByToolUse.set(item.toolUseId, item);
      }
      if (!pairedToolUseIds.has(item.toolUseId) && !seenOrphanToolUseIds.has(item.toolUseId)) {
        seenOrphanToolUseIds.add(item.toolUseId);
        orphanIndexes.add(index);
      }
    }
  });

  const renderItem = (item: ChatItem, index: number): ReactNode => {
    if (item === null || typeof item !== 'object') {
      return null;
    }
    switch (item.kind) {
      case 'user': {
        if (typeof item.text !== 'string') {
          return null;
        }
        return (
          <div key={`${sessionId}:${typeof item.id === 'string' ? item.id : index}`} style={userBubbleStyle}>
            {item.text}
          </div>
        );
      }
      case 'assistant': {
        if (!Array.isArray(item.blocks)) {
          return null;
        }
        return (
          <div
            key={`${sessionId}:${typeof item.id === 'string' ? item.id : index}`}
            style={{ display: 'flex', flexDirection: 'column', gap: 6, maxWidth: '84ch' }}
          >
            {renderBlocks(item.blocks, resultByToolUse)}
          </div>
        );
      }
      case 'tool_result': {
        if (!isToolResultLike(item) || !orphanIndexes.has(index)) {
          return null;
        }
        return <OrphanResultCard key={`${sessionId}:${index}`} result={item} />;
      }
      case 'system': {
        if (typeof item.text !== 'string') {
          return null;
        }
        const level =
          item.level === 'info' || item.level === 'warning' || item.level === 'error'
            ? item.level
            : 'info';
        return (
          <div key={`${sessionId}:${typeof item.id === 'string' ? item.id : index}`} style={systemNoteStyle(level)}>
            {item.text}
          </div>
        );
      }
      case 'turn_result': {
        if (
          typeof item.durationMs !== 'number' ||
          typeof item.costUsd !== 'number' ||
          typeof item.numTurns !== 'number'
        ) {
          return null;
        }
        return (
          <div
            key={`${sessionId}:${typeof item.id === 'string' ? item.id : index}`}
            style={{
              borderTop: '1px solid var(--line)',
              paddingTop: 6,
              fontSize: 11.5,
              color: 'var(--faint)',
              maxWidth: '84ch',
            }}
          >
            {turnFooter(item)}
          </div>
        );
      }
      default:
        return null;
    }
  };

  const showTopLoad = hasMore || loadingEarlier;

  return (
    <div
      ref={containerRef}
      onScroll={handleScroll}
      className="min-h-0 flex-1 overflow-auto"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
        padding: '14px 16px 18px',
      }}
    >
      {showTopLoad && (
        <div className="flex justify-center" style={{ paddingBottom: 2 }}>
          <button
            type="button"
            onClick={onLoadEarlier}
            disabled={loadingEarlier}
            className="rounded px-3 py-1 text-[12px]"
            style={{
              background: 'var(--raised)',
              border: '1px solid var(--line)',
              color: loadingEarlier ? 'var(--faint)' : 'var(--muted)',
              cursor: loadingEarlier ? 'default' : 'pointer',
            }}
          >
            {loadingEarlier ? '加载中…' : '加载更早'}
          </button>
        </div>
      )}

      {items.map((item, index) => renderItem(item, index))}

      {streaming !== null && Array.isArray(streaming.blocks) && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxWidth: '84ch' }}>
          {renderBlocks(streaming.blocks, resultByToolUse)}
        </div>
      )}
    </div>
  );
}
