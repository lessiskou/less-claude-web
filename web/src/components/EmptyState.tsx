import type { SessionStatus, SessionSummary } from '../../../shared/types';
import { relativeTime } from '../format';

export interface EmptyStateProps {
  sessions: SessionSummary[];
  onSelect(sessionId: string): void;
  onNewSession(): void;
}

/** 状态点：绿=running、琥珀=waiting_permission、灰=idle、红=error、空心=external。 */
function StatusDot({ status }: { status: SessionStatus }) {
  if (status === 'external') {
    return (
      <span
        aria-hidden="true"
        className="status-dot"
        style={{ background: 'transparent', border: '1.5px solid var(--muted)' }}
      />
    );
  }
  const className =
    status === 'running'
      ? 'status-dot is-running'
      : status === 'waiting_permission'
        ? 'status-dot is-waiting'
        : status === 'error'
          ? 'status-dot is-error'
          : 'status-dot is-idle';
  return <span aria-hidden="true" className={className} />;
}

/** 无选中会话时的中栏空状态：计数 + 最近 5 条 + 快捷新建。 */
export default function EmptyState({ sessions, onSelect, onNewSession }: EmptyStateProps) {
  const runningCount = sessions.filter((item) => item.status === 'running').length;
  const waitingCount = sessions.filter((item) => item.status === 'waiting_permission').length;
  const recent = [...sessions]
    .sort((a, b) => b.lastModified - a.lastModified)
    .slice(0, 5);

  return (
    <div
      className="min-h-0 flex-1 overflow-auto"
      style={{ padding: '20px 16px', display: 'flex', flexDirection: 'column', gap: 16 }}
    >
      <div>
        <h2 style={{ margin: 0, fontSize: 14, fontWeight: 600, color: 'var(--text)' }}>
          选择一个会话，或新建一个会话
        </h2>
        <div className="mt-1 flex gap-3 text-[12px]">
          <span style={{ color: 'var(--ok)' }}>{runningCount} 运行中</span>
          <span style={{ color: 'var(--warn)' }}>{waitingCount} 等待审批</span>
        </div>
      </div>

      <section aria-label="最近会话">
        <div className="mb-1.5 text-[11px]" style={{ color: 'var(--faint)' }}>
          最近
        </div>
        {recent.length === 0 ? (
          <p style={{ margin: 0, color: 'var(--faint)', fontSize: 13 }}>
            暂无会话。点击下方按钮创建第一个会话。
          </p>
        ) : (
          <div style={{ border: '1px solid var(--line)', borderRadius: 4, overflow: 'hidden' }}>
            {recent.map((item, index) => (
              <button
                key={item.sessionId}
                type="button"
                onClick={() => onSelect(item.sessionId)}
                className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left"
                style={{
                  background: 'transparent',
                  border: 'none',
                  borderBottom:
                    index === recent.length - 1 ? 'none' : '1px solid var(--line)',
                  color: 'var(--text)',
                  cursor: 'pointer',
                  font: 'inherit',
                  fontSize: 13,
                }}
              >
                <StatusDot status={item.status} />
                <span className="min-w-0 flex-1 truncate">{item.title}</span>
                <span className="flex-none text-[11px]" style={{ color: 'var(--faint)' }}>
                  {relativeTime(item.lastModified)}
                </span>
              </button>
            ))}
          </div>
        )}
      </section>

      <div>
        <button
          type="button"
          onClick={onNewSession}
          className="rounded px-3 py-1.5 text-[13px]"
          style={{
            background: 'var(--accent-soft)',
            border: '1px solid var(--line-strong)',
            color: 'var(--accent)',
            cursor: 'pointer',
          }}
        >
          新建会话
        </button>
      </div>
    </div>
  );
}
