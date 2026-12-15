import { useState, type CSSProperties } from 'react';
import type {
  PermissionDecision,
  PermissionRequest,
  ToolCallDetail,
} from '../../../shared/types';

export interface PermissionCardProps {
  request: PermissionRequest;
  onRespond(decision: PermissionDecision): void;
}

/** JSON 序列化绝不抛错（畸形输入 / BigInt / 循环引用回退为字符串）。 */
function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

const cardStyle: CSSProperties = {
  background: 'var(--raised)',
  border: '1px solid var(--line-strong)',
  borderLeft: '3px solid var(--warn)',
  borderRadius: 6,
  overflow: 'hidden',
};

const headerStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  padding: '7px 10px',
  background: 'var(--panel)',
  borderBottom: '1px solid var(--line)',
};

const chipStyle: CSSProperties = {
  flex: 'none',
  fontSize: 11,
  lineHeight: '16px',
  padding: '0 6px',
  borderRadius: 3,
  border: '1px solid var(--warn)',
  background: 'rgba(224, 164, 88, 0.10)',
  color: 'var(--warn)',
};

const toolStyle: CSSProperties = {
  flex: 'none',
  fontFamily: 'var(--mono)',
  fontSize: 12.5,
  fontWeight: 600,
  color: 'var(--accent)',
};

const titleStyle: CSSProperties = {
  minWidth: 0,
  flex: 1,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  fontSize: 12.5,
  color: 'var(--text-dim)',
};

const bodyStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  padding: '9px 12px',
};

const labelStyle: CSSProperties = {
  fontSize: 11,
  color: 'var(--faint)',
};

const descriptionStyle: CSSProperties = {
  margin: 0,
  fontSize: 12.5,
  lineHeight: 1.6,
  color: 'var(--text-dim)',
};

const preStyle: CSSProperties = {
  margin: 0,
  padding: '6px 8px',
  background: 'var(--bg)',
  border: '1px solid var(--line)',
  borderRadius: 4,
  fontFamily: 'var(--mono)',
  fontSize: 12,
  lineHeight: 1.5,
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-word',
  color: 'var(--text-dim)',
  maxHeight: 180,
  overflow: 'auto',
};

const pathStyle: CSSProperties = {
  fontFamily: 'var(--mono)',
  fontSize: 12,
  color: 'var(--text-dim)',
  wordBreak: 'break-all',
};

const noteStyle: CSSProperties = {
  fontSize: 11.5,
  lineHeight: 1.5,
  color: 'var(--warn)',
  borderLeft: '2px solid rgba(224, 164, 88, 0.55)',
  paddingLeft: 8,
};

const blockedStyle: CSSProperties = {
  ...noteStyle,
  color: 'var(--err)',
  borderLeftColor: 'rgba(224, 108, 117, 0.55)',
};

const footerStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  padding: '9px 12px',
  background: 'var(--panel)',
  borderTop: '1px solid var(--line)',
};

const reasonInputStyle: CSSProperties = {
  flex: 1,
  minWidth: 0,
  background: 'var(--bg)',
  color: 'var(--text)',
  border: '1px solid var(--line)',
  borderRadius: 4,
  padding: '5px 8px',
  fontSize: 12.5,
};

const buttonBase: CSSProperties = {
  flex: 'none',
  borderRadius: 4,
  padding: '5px 11px',
  fontSize: 12.5,
  cursor: 'pointer',
  border: '1px solid var(--line-strong)',
};

const allowButtonStyle: CSSProperties = {
  ...buttonBase,
  background: 'var(--accent-soft)',
  color: 'var(--accent)',
};

const sessionButtonStyle: CSSProperties = {
  ...buttonBase,
  background: 'transparent',
  color: 'var(--text-dim)',
  borderColor: 'var(--line-strong)',
};

const denyButtonStyle: CSSProperties = {
  ...buttonBase,
  background: 'transparent',
  color: 'var(--err)',
  borderColor: 'rgba(224, 108, 117, 0.55)',
};

/** 详细信息按 ToolCallDetail 种类结构化展示；所有字符串均为文本节点。 */
function Detail({ detail }: { detail: ToolCallDetail }) {
  switch (detail.kind) {
    case 'bash': {
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {typeof detail.description === 'string' && detail.description.length > 0 && (
            <span style={{ fontSize: 12, color: 'var(--muted)' }}>{detail.description}</span>
          )}
          <span style={labelStyle}>命令</span>
          <pre style={preStyle}>{detail.command}</pre>
        </div>
      );
    }
    case 'edit': {
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={labelStyle}>
            文件：<span style={pathStyle}>{detail.filePath}</span>
          </span>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={labelStyle}>旧</span>
              <pre
                style={{
                  ...preStyle,
                  borderColor: 'rgba(224, 108, 117, 0.45)',
                  background: 'rgba(224, 108, 117, 0.07)',
                }}
              >
                {detail.oldText}
              </pre>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={labelStyle}>新</span>
              <pre
                style={{
                  ...preStyle,
                  borderColor: 'rgba(91, 185, 140, 0.45)',
                  background: 'rgba(91, 185, 140, 0.07)',
                }}
              >
                {detail.newText}
              </pre>
            </div>
          </div>
        </div>
      );
    }
    case 'write': {
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={labelStyle}>
            文件：<span style={pathStyle}>{detail.filePath}</span>
          </span>
          <pre style={preStyle}>{detail.contentPreview}</pre>
          {detail.truncated && (
            <span style={{ fontSize: 11, color: 'var(--warn)' }}>内容已截断，仅显示前段。</span>
          )}
        </div>
      );
    }
    case 'read': {
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={labelStyle}>文件</span>
          <span style={pathStyle}>{detail.filePath}</span>
        </div>
      );
    }
    case 'plan': {
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={labelStyle}>计划</span>
          <pre style={preStyle}>{detail.plan}</pre>
        </div>
      );
    }
    case 'generic': {
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ fontSize: 12.5, color: 'var(--text-dim)' }}>{detail.summary}</span>
          <span style={labelStyle}>输入</span>
          <pre style={preStyle}>{safeJson(detail.input)}</pre>
        </div>
      );
    }
    default: {
      return null;
    }
  }
}

/** 权限审批卡：工具、参数详情、拒绝理由与三种决定。 */
export default function PermissionCard({ request, onRespond }: PermissionCardProps) {
  const [denialReason, setDenialReason] = useState('');

  const handleDeny = (): void => {
    const message = denialReason.trim();
    onRespond(message.length > 0 ? { decision: 'deny', message } : { decision: 'deny' });
  };

  return (
    <article aria-label={`权限请求：${request.toolName}`} style={cardStyle}>
      <header style={headerStyle}>
        <span style={chipStyle}>待审批</span>
        <span className="mono" style={toolStyle}>
          {request.toolName}
        </span>
        {request.title !== undefined && request.title.length > 0 && (
          <span style={titleStyle} title={request.title}>
            {request.title}
          </span>
        )}
      </header>

      <div style={bodyStyle}>
        {request.description !== undefined && request.description.length > 0 && (
          <p style={descriptionStyle}>{request.description}</p>
        )}
        {request.decisionReason !== undefined && request.decisionReason.length > 0 && (
          <div style={noteStyle}>决策原因：{request.decisionReason}</div>
        )}
        {request.blockedPath !== undefined && request.blockedPath.length > 0 && (
          <div style={blockedStyle}>
            被阻止的路径：<span style={pathStyle}>{request.blockedPath}</span>
          </div>
        )}
        <Detail detail={request.detail} />
      </div>

      <footer style={footerStyle}>
        <input
          type="text"
          aria-label="拒绝原因（可选）"
          placeholder="拒绝原因（可选）"
          value={denialReason}
          onChange={(event) => setDenialReason(event.target.value)}
          style={reasonInputStyle}
        />
        <button
          type="button"
          onClick={() => onRespond({ decision: 'allow' })}
          style={allowButtonStyle}
        >
          允许一次
        </button>
        {request.canAllowForSession && (
          <button
            type="button"
            onClick={() => onRespond({ decision: 'allow_session' })}
            style={sessionButtonStyle}
          >
            本会话允许
          </button>
        )}
        <button type="button" onClick={handleDeny} style={denyButtonStyle}>
          拒绝
        </button>
      </footer>
    </article>
  );
}
