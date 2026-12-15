import { useState, type CSSProperties } from 'react';
import type { AssistantBlock, ToolResultItem } from '../../../shared/types';

export type ToolUseBlock = Extract<AssistantBlock, { type: 'tool_use' }>;

export interface ToolCardProps {
  block: ToolUseBlock;
  result?: ToolResultItem;
}

type ToolStatus = 'running' | 'done' | 'error';

const STATUS_TEXT: Record<ToolStatus, string> = {
  running: '运行中',
  done: '完成',
  error: '出错',
};

const STATUS_COLOR: Record<ToolStatus, string> = {
  running: 'var(--warn)',
  done: 'var(--ok)',
  error: 'var(--err)',
};

/** 头部一行摘要：Bash 取命令、Edit/Write/Read 取路径，其余留空。畸形 input 返回空摘要。 */
function oneLineSummary(block: ToolUseBlock): string {
  const { name } = block;
  const input: unknown = block.input;
  // 畸形 payload（input 为 null/undefined/非对象）不摘要，且绝不抛错。
  if (input === null || typeof input !== 'object') {
    return '';
  }
  const fields = input as Record<string, unknown>;
  if (name === 'Bash' && typeof fields.command === 'string') {
    return fields.command;
  }
  if (
    (name === 'Edit' || name === 'Write' || name === 'Read') &&
    typeof fields.filePath === 'string'
  ) {
    return fields.filePath;
  }
  return '';
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

const cardStyle: CSSProperties = {
  background: 'var(--raised)',
  border: '1px solid var(--line)',
  borderRadius: 6,
  overflow: 'hidden',
};

const bodySectionStyle: CSSProperties = {
  borderTop: '1px solid var(--line)',
  padding: '8px 10px',
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
};

const preStyle: CSSProperties = {
  margin: 0,
  padding: '6px 8px',
  background: 'var(--bg)',
  border: '1px solid var(--line)',
  borderRadius: 4,
  fontSize: 12,
  lineHeight: 1.5,
  overflow: 'auto',
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-word',
  color: 'var(--text-dim)',
  maxHeight: 260,
};

/** 工具调用卡：名称 + 一行摘要 + 状态徽标，展开后显示输入 JSON 与结果。 */
export default function ToolCard({ block, result }: ToolCardProps) {
  const [expanded, setExpanded] = useState(false);

  const status: ToolStatus =
    result === undefined ? 'running' : result.isError ? 'error' : 'done';
  const summary = oneLineSummary(block);

  return (
    <div style={cardStyle}>
      <div
        className="flex items-center gap-2"
        style={{ padding: '6px 10px', background: 'var(--panel)' }}
      >
        <span
          className="truncate"
          style={{
            fontFamily: 'var(--mono)',
            fontSize: 12,
            fontWeight: 600,
            color: 'var(--accent)',
          }}
        >
          {block.name}
        </span>
        {summary.length > 0 && (
          <span
            className="min-w-0 flex-1 truncate"
            style={{ fontFamily: 'var(--mono)', fontSize: 12, color: 'var(--muted)' }}
            title={summary}
          >
            {summary}
          </span>
        )}
        {summary.length === 0 && <span className="flex-1" />}
        <span
          style={{
            flex: 'none',
            fontSize: 11,
            color: STATUS_COLOR[status],
            border: `1px solid ${STATUS_COLOR[status]}`,
            borderRadius: 3,
            padding: '0 5px',
            lineHeight: '16px',
          }}
        >
          {STATUS_TEXT[status]}
        </span>
        <button
          type="button"
          aria-label={expanded ? '收起详情' : '展开详情'}
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className="rounded"
          style={{
            flex: 'none',
            background: 'transparent',
            border: '1px solid var(--line)',
            color: 'var(--muted)',
            fontSize: 11,
            padding: '0 6px',
            lineHeight: '16px',
            cursor: 'pointer',
          }}
        >
          {expanded ? '收起' : '详情'}
        </button>
      </div>

      {expanded && (
        <div>
          <div style={bodySectionStyle}>
            <span style={{ fontSize: 11, color: 'var(--faint)' }}>输入</span>
            <pre style={preStyle}>{safeJson(block.input)}</pre>
          </div>
          {result !== undefined && (
            <div style={{ ...bodySectionStyle, borderTop: '1px solid var(--line)' }}>
              <span style={{ fontSize: 11, color: 'var(--faint)' }}>结果</span>
              <pre
                style={{
                  ...preStyle,
                  color: result.isError ? 'var(--err)' : 'var(--text-dim)',
                  borderColor: result.isError ? 'var(--err)' : 'var(--line)',
                }}
              >
                {result.content}
              </pre>
              {result.truncated && (
                <span style={{ fontSize: 11, color: 'var(--warn)' }}>
                  结果已截断，仅显示前段内容。
                </span>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
