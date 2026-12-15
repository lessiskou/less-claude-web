import { useState, type CSSProperties } from 'react';
import { ChevronDown, ChevronRight, Moon, Plus, Sun } from 'lucide-react';
import type {
  ProjectGroup,
  SessionSource,
  SessionStatus,
  SessionSummary,
} from '../../../shared/types';
import type { AppStoreState } from '../store';
import { relativeTime } from '../format';
import type { Theme } from '../theme';

export interface SidebarProps {
  sessions: SessionSummary[];
  projects: ProjectGroup[];
  selectedSessionId: string | null;
  filter: AppStoreState['filter'];
  showInternal: boolean;
  showArchived: boolean;
  waitingCount: number;
  notificationsEnabled: boolean;
  /** Notification.permission === 'denied'；默认 false（可选，旧调用无需改）。 */
  notificationsDenied?: boolean;
  theme: Theme;
  claudeCodeVersion: string | null;
  onSelect(sessionId: string): void;
  onNewSession(cwd: string): void;
  onRefreshSessions(): void;
  onFilterChange(patch: Partial<AppStoreState['filter']>): void;
  onScopeChange(showInternal: boolean, showArchived: boolean): void;
  onEnableNotifications(): void;
  onToggleTheme(): void;
}

const SOURCE_LABEL: Record<SessionSource, string> = {
  web: '网页',
  external: '外部',
  internal: '内部',
};

const FILTER_KINDS: { kind: AppStoreState['filter']['kind']; label: string }[] = [
  { kind: 'all', label: '全部' },
  { kind: 'running', label: '运行中' },
  { kind: 'waiting', label: '等待审批' },
];

/** 按 kind 与 query（title/summary/firstPrompt/cwd/分支，忽略大小写）过滤会话。 */
export function filterSessions(
  sessions: SessionSummary[],
  filter: AppStoreState['filter'],
): SessionSummary[] {
  const query = filter.query.trim().toLowerCase();
  return sessions.filter((item) => {
    if (filter.kind === 'running' && item.status !== 'running') {
      return false;
    }
    if (filter.kind === 'waiting' && item.status !== 'waiting_permission') {
      return false;
    }
    if (query.length === 0) {
      return true;
    }
    return [item.title, item.summary, item.firstPrompt, item.cwd, item.gitBranch].some((field) =>
      (field ?? '').toLowerCase().includes(query),
    );
  });
}

function baseName(cwd: string): string {
  const parts = cwd.split(/[\\/]+/).filter((part) => part.length > 0);
  return parts.length > 0 ? parts[parts.length - 1]! : cwd;
}

/** 按 cwd 分组；组内与组间均按 lastModified 降序。known 提供服务端的 key/name。 */
export function groupProjects(
  sessions: SessionSummary[],
  known: ProjectGroup[] = [],
): ProjectGroup[] {
  const knownByCwd = new Map<string, ProjectGroup>();
  for (const project of known) {
    if (project.cwd !== undefined && project.cwd.length > 0 && !knownByCwd.has(project.cwd)) {
      knownByCwd.set(project.cwd, project);
    }
  }

  const buckets = new Map<string, SessionSummary[]>();
  for (const item of sessions) {
    const cwd = item.cwd ?? '';
    const bucket = buckets.get(cwd);
    if (bucket === undefined) {
      buckets.set(cwd, [item]);
    } else {
      bucket.push(item);
    }
  }

  const groups: ProjectGroup[] = [];
  for (const [cwd, items] of buckets) {
    items.sort((a, b) => b.lastModified - a.lastModified);
    const meta = cwd.length > 0 ? knownByCwd.get(cwd) : undefined;
    groups.push({
      key: meta?.key ?? cwd,
      name: meta?.name ?? (cwd.length > 0 ? baseName(cwd) : '未指定目录'),
      cwd: cwd.length > 0 ? cwd : undefined,
      sessions: items,
    });
  }
  groups.sort((a, b) => (b.sessions[0]?.lastModified ?? 0) - (a.sessions[0]?.lastModified ?? 0));
  return groups;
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

const rowBaseStyle: CSSProperties = {
  display: 'flex',
  width: '100%',
  gap: 8,
  padding: '7px 12px',
  background: 'transparent',
  border: 'none',
  borderBottom: '1px solid var(--line)',
  color: 'var(--text)',
  textAlign: 'left',
  cursor: 'pointer',
  font: 'inherit',
  transition: 'background-color 120ms ease',
};

const chipStyle: CSSProperties = {
  flex: 'none',
  fontSize: 11,
  lineHeight: '16px',
  padding: '0 5px',
  borderRadius: 3,
  border: '1px solid var(--line)',
  background: 'var(--bg)',
  color: 'var(--muted)',
};

export default function Sidebar(props: SidebarProps) {
  const {
    sessions,
    projects,
    selectedSessionId,
    filter,
    showInternal,
    showArchived,
    waitingCount,
    notificationsEnabled,
    notificationsDenied = false,
    theme,
    claudeCodeVersion,
    onSelect,
    onNewSession,
    onRefreshSessions,
    onFilterChange,
    onScopeChange,
    onEnableNotifications,
    onToggleTheme,
  } = props;
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());

  const visible = filterSessions(sessions, filter);
  const groups = groupProjects(visible, projects);
  const runningCount = sessions.filter((item) => item.status === 'running').length;

  // 三态通知按钮：开启审批通知 → 通知已开启 / 通知被浏览器拒绝。
  const notificationLabel = notificationsEnabled
    ? '通知已开启'
    : notificationsDenied
      ? '通知被浏览器拒绝'
      : '开启审批通知';
  // aria-label 逐步状态化；未开启时保留「开启通知」，旧测试按此名点击仍可用。
  const notificationAriaLabel = notificationsEnabled
    ? '通知已开启'
    : notificationsDenied
      ? '通知被浏览器拒绝'
      : '开启通知';

  const toggleGroup = (key: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        flex: 1,
        minHeight: 0,
        minWidth: 0,
      }}
    >
      <header className="pane-head">
        <span className="font-medium">会话</span>
        <span className="ml-auto flex items-center gap-2 text-[12px]">
          <span style={{ color: 'var(--ok)' }}>{runningCount} 运行中</span>
          <span style={{ color: 'var(--warn)' }}>{waitingCount} 等待审批</span>
        </span>
      </header>

      <div className="flex gap-2" style={{ padding: '10px 12px', borderBottom: '1px solid var(--line)' }}>
        <input
          type="search"
          aria-label="搜索会话"
          placeholder="搜索会话…"
          value={filter.query}
          onChange={(event) => onFilterChange({ query: event.target.value })}
          className="w-full rounded px-2 py-1 text-[13px]"
          style={{ background: 'var(--bg)', color: 'var(--text)', border: '1px solid var(--line)' }}
        />
      </div>

      <div
        className="flex items-center gap-1.5"
        style={{ padding: '8px 12px', borderBottom: '1px solid var(--line)' }}
      >
        {FILTER_KINDS.map((entry) => {
          const active = filter.kind === entry.kind;
          return (
            <button
              key={entry.kind}
              type="button"
              aria-pressed={active}
              onClick={() => onFilterChange({ kind: entry.kind })}
              className="rounded px-2 py-0.5 text-[12px]"
              style={{
                background: active ? 'var(--accent-soft)' : 'transparent',
                border: `1px solid ${active ? 'var(--line-strong)' : 'var(--line)'}`,
                color: active ? 'var(--accent)' : 'var(--muted)',
                cursor: 'pointer',
              }}
            >
              {entry.label}
            </button>
          );
        })}
        <button
          type="button"
          onClick={onRefreshSessions}
          className="ml-auto rounded px-2 py-0.5 text-[12px]"
          style={{
            background: 'transparent',
            border: '1px solid var(--line)',
            color: 'var(--muted)',
            cursor: 'pointer',
          }}
        >
          刷新
        </button>
      </div>

      <div
        className="flex items-center gap-4"
        style={{ padding: '6px 12px', borderBottom: '1px solid var(--line)', fontSize: 12 }}
      >
        <label className="flex cursor-pointer items-center gap-1.5" style={{ color: 'var(--muted)' }}>
          <input
            type="checkbox"
            checked={showInternal}
            onChange={(event) => onScopeChange(event.target.checked, showArchived)}
          />
          显示内部会话
        </label>
        <label className="flex cursor-pointer items-center gap-1.5" style={{ color: 'var(--muted)' }}>
          <input
            type="checkbox"
            checked={showArchived}
            onChange={(event) => onScopeChange(showInternal, event.target.checked)}
          />
          显示已归档
        </label>
      </div>

      <div style={{ padding: '6px 12px', borderBottom: '1px solid var(--line)' }}>
        <button
          type="button"
          aria-label={notificationAriaLabel}
          aria-pressed={notificationsEnabled}
          title="有会话等待审批时发送浏览器通知"
          onClick={onEnableNotifications}
          className="w-full rounded px-2 py-0.5 text-left text-[11.5px]"
          style={{
            background: notificationsEnabled ? 'var(--accent-soft)' : 'transparent',
            border: `1px solid ${
              notificationsDenied
                ? 'var(--err-border)'
                : notificationsEnabled
                  ? 'var(--line-strong)'
                  : 'var(--line)'
            }`,
            color: notificationsDenied
              ? 'var(--err)'
              : notificationsEnabled
                ? 'var(--accent)'
                : 'var(--muted)',
            cursor: 'pointer',
          }}
        >
          {notificationLabel}
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        {groups.length === 0 ? (
          <p style={{ padding: '16px 12px', color: 'var(--faint)', fontSize: 13 }}>
            没有匹配的会话
          </p>
        ) : (
          groups.map((group) => {
            const isCollapsed = collapsed.has(group.key);
            return (
              <section key={group.key} aria-label={`项目 ${group.name}`}>
                <div
                  className="flex items-center gap-1"
                  style={{ padding: '6px 8px', background: 'var(--raised)' }}
                >
                  <button
                    type="button"
                    aria-label={isCollapsed ? `展开 ${group.name}` : `折叠 ${group.name}`}
                    onClick={() => toggleGroup(group.key)}
                    className="flex items-center rounded p-1"
                    style={{
                      background: 'transparent',
                      border: 'none',
                      color: 'var(--muted)',
                      cursor: 'pointer',
                    }}
                  >
                    {isCollapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const latest = group.sessions[0];
                      if (latest !== undefined) {
                        onSelect(latest.sessionId);
                      }
                    }}
                    className="min-w-0 flex-1 truncate rounded px-1 py-0.5 text-left text-[12px]"
                    style={{
                      background: 'transparent',
                      border: 'none',
                      color: 'var(--text-dim)',
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    {group.name}
                  </button>
                  <span
                    aria-label={`${group.name} 会话数 ${group.sessions.length}`}
                    className="rounded px-1.5 text-[11px]"
                    style={{ background: 'var(--line)', color: 'var(--faint)' }}
                  >
                    {group.sessions.length}
                  </span>
                  {group.cwd !== undefined && group.cwd.length > 0 && (
                    <button
                      type="button"
                      aria-label={`在 ${group.name} 新建会话`}
                      title={`在 ${group.name} 新建会话`}
                      onClick={() => onNewSession(group.cwd!)}
                      className="flex items-center rounded p-1"
                      style={{
                        background: 'transparent',
                        border: 'none',
                        color: 'var(--muted)',
                        cursor: 'pointer',
                      }}
                    >
                      <Plus size={14} />
                    </button>
                  )}
                </div>
                {!isCollapsed &&
                  group.sessions.map((item) => {
                    const selected = item.sessionId === selectedSessionId;
                    return (
                      <button
                        key={item.sessionId}
                        type="button"
                        aria-current={selected ? 'true' : undefined}
                        onClick={() => onSelect(item.sessionId)}
                        onMouseEnter={(event) => {
                          if (!selected) {
                            event.currentTarget.style.background = 'var(--raised)';
                          }
                        }}
                        onMouseLeave={(event) => {
                          if (!selected) {
                            event.currentTarget.style.background = 'transparent';
                          }
                        }}
                        style={{
                          ...rowBaseStyle,
                          background: selected ? 'var(--accent-soft)' : 'transparent',
                        }}
                      >
                        <span style={{ paddingTop: 4 }}>
                          <StatusDot status={item.status} />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1.5">
                            <span
                              className="min-w-0 flex-1 truncate text-[13px]"
                              style={{ fontWeight: selected ? 600 : 400 }}
                            >
                              {item.title}
                            </span>
                            <span style={chipStyle}>{SOURCE_LABEL[item.source]}</span>
                            {item.queuedCount > 0 && (
                              <span
                                style={{
                                  ...chipStyle,
                                  color: 'var(--warn)',
                                  borderColor: 'var(--warn)',
                                }}
                              >
                                已排队 {item.queuedCount}
                              </span>
                            )}
                          </span>
                          <span
                            className="mt-0.5 flex items-center gap-2 text-[11px]"
                            style={{ color: 'var(--faint)' }}
                          >
                            {item.gitBranch !== undefined && item.gitBranch.length > 0 && (
                              <span className="mono truncate">{item.gitBranch}</span>
                            )}
                            <span style={{ flex: 'none' }}>{relativeTime(item.lastModified)}</span>
                          </span>
                        </span>
                      </button>
                    );
                  })}
              </section>
            );
          })
        )}
      </div>

      <footer
        className="flex items-center gap-2"
        style={{ padding: '8px 12px', borderTop: '1px solid var(--line)' }}
      >
        <span
          className="min-w-0 flex-1 truncate text-[11.5px]"
          style={{ color: 'var(--faint)' }}
          title={
            claudeCodeVersion !== null ? `Claude Code ${claudeCodeVersion}` : 'Claude Code 版本未知'
          }
        >
          {claudeCodeVersion !== null
            ? `Claude Code ${claudeCodeVersion}`
            : 'Claude Code 版本未知'}
        </span>
        <button
          type="button"
          aria-label={theme === 'light' ? '切换到深色主题' : '切换到浅色主题'}
          title={theme === 'light' ? '切换到深色主题' : '切换到浅色主题'}
          onClick={onToggleTheme}
          className="flex items-center gap-1.5 rounded px-2 py-1 text-[12px]"
          style={{
            background: 'transparent',
            border: '1px solid var(--line)',
            color: 'var(--muted)',
            cursor: 'pointer',
          }}
        >
          {theme === 'light' ? <Moon size={13} /> : <Sun size={13} />}
          {theme === 'light' ? '深色' : '浅色'}
        </button>
      </footer>
    </div>
  );
}
