import { useEffect, useRef, useState } from 'react';
import type { SessionSummary } from '../../shared/types';
import { fetchBootstrap, fetchDirs, fetchMessages } from './api';
import { useAppStore, type AppStoreState } from './store';
import { WsClient } from './ws';
import EmptyState from './components/EmptyState';
import NewSessionDialog, { type CreateSessionInput } from './components/NewSessionDialog';
import Sidebar from './components/Sidebar';

const SCOPE_STORAGE_KEY = 'lcw.scope';

interface StoredScope {
  showInternal: boolean;
  showArchived: boolean;
}

/** 浏览器范围偏好持久化（服务端状态不保存 UI 范围）。损坏时回退默认。 */
function loadScope(): StoredScope {
  try {
    const raw = localStorage.getItem(SCOPE_STORAGE_KEY);
    if (raw !== null) {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed === 'object' && parsed !== null) {
        const record = parsed as Record<string, unknown>;
        return {
          showInternal: record.showInternal === true,
          showArchived: record.showArchived === true,
        };
      }
    }
  } catch {
    // 忽略损坏的存储内容。
  }
  return { showInternal: false, showArchived: false };
}

function saveScope(scope: StoredScope): void {
  try {
    localStorage.setItem(SCOPE_STORAGE_KEY, JSON.stringify(scope));
  } catch {
    // 存储不可用时静默降级。
  }
}

function scopeParams(showInternal: boolean, showArchived: boolean): {
  scope: 'default' | 'all';
  includeArchived: boolean;
} {
  return { scope: showInternal ? 'all' : 'default', includeArchived: showArchived };
}

function baseName(cwd: string): string {
  const parts = cwd.split(/[\\/]+/).filter((part) => part.length > 0);
  return parts.length > 0 ? parts[parts.length - 1]! : cwd;
}

export default function App() {
  const sessions = useAppStore((state) => state.sessions);
  const projects = useAppStore((state) => state.projects);
  const selectedSessionId = useAppStore((state) => state.selectedSessionId);
  const filter = useAppStore((state) => state.filter);
  const showInternal = useAppStore((state) => state.showInternal);
  const showArchived = useAppStore((state) => state.showArchived);

  const [dialogOpen, setDialogOpen] = useState(false);
  const wsRef = useRef<WsClient | null>(null);

  useEffect(() => {
    const initial = loadScope();
    useAppStore.getState().setScope(initial.showInternal, initial.showArchived);

    const client = new WsClient({
      onEvent: (event) => {
        useAppStore.getState().applyEvent(event);
      },
      onStatus: (status) => {
        useAppStore.getState().setConnection(status);
        if (status === 'open') {
          // 每次打开（含重连）都是服务端的新客户端（记录初始 scope=default）：
          // 先上报已恢复的范围，使后续按客户端范围广播的 sessions_updated 不丢内部/归档会话。
          const scopeState = useAppStore.getState();
          client.send({
            type: 'refresh_sessions',
            scope: scopeState.showInternal ? 'all' : 'default',
            includeArchived: scopeState.showArchived,
          });
          // 重拉 bootstrap；选中会话先订阅（拿到实时事件）再拉历史并合并，
          // 避免快照到订阅落地之间到达的消息被整体替换掉。
          void (async () => {
            const state = useAppStore.getState();
            try {
              const payload = await fetchBootstrap(
                state.showInternal ? 'all' : 'default',
                state.showArchived,
              );
              useAppStore.getState().applyBootstrap(payload);
            } catch {
              // 等待下次刷新或重连。
            }
            const selected = useAppStore.getState().selectedSessionId;
            if (selected !== null) {
              client.send({ type: 'subscribe', sessionId: selected });
              try {
                const page = await fetchMessages(selected);
                useAppStore.getState().mergeHistory(selected, page);
              } catch {
                // 会话可能尚无历史。
              }
            }
          })();
        }
      },
    });
    wsRef.current = client;
    client.connect();

    return () => {
      client.close();
      wsRef.current = null;
    };
  }, []);

  const handleSelect = (sessionId: string): void => {
    useAppStore.getState().selectSession(sessionId);
  };

  const handleFilterChange = (patch: Partial<AppStoreState['filter']>): void => {
    useAppStore.getState().setFilter(patch);
  };

  const handleScopeChange = (nextInternal: boolean, nextArchived: boolean): void => {
    useAppStore.getState().setScope(nextInternal, nextArchived);
    saveScope({ showInternal: nextInternal, showArchived: nextArchived });
    wsRef.current?.send({
      type: 'refresh_sessions',
      ...scopeParams(nextInternal, nextArchived),
    });
  };

  const handleRefreshSessions = (): void => {
    const state = useAppStore.getState();
    wsRef.current?.send({
      type: 'refresh_sessions',
      ...scopeParams(state.showInternal, state.showArchived),
    });
  };

  const handleEnableNotifications = (): void => {
    if (typeof Notification !== 'undefined' && typeof Notification.requestPermission === 'function') {
      void Notification.requestPermission();
    }
  };

  const notificationsEnabled =
    typeof Notification !== 'undefined' && Notification.permission === 'granted';

  const handleCreate = (input: CreateSessionInput): void => {
    const state = useAppStore.getState();
    const summary: SessionSummary = {
      sessionId: input.sessionId,
      title: input.prompt.slice(0, 40),
      cwd: input.cwd,
      lastModified: Date.now(),
      source: 'web',
      status: 'running',
      runtimeActive: true,
      queuedCount: 0,
    };

    let matched = false;
    const nextProjects = state.projects.map((project) => {
      if (project.cwd === input.cwd) {
        matched = true;
        return { ...project, sessions: [summary, ...project.sessions] };
      }
      return project;
    });
    if (!matched) {
      nextProjects.unshift({
        key: input.cwd,
        name: baseName(input.cwd),
        cwd: input.cwd,
        sessions: [summary],
      });
    }
    state.applySessions([summary, ...state.sessions], nextProjects);
    state.selectSession(input.sessionId);
    wsRef.current?.send({ type: 'create_session', ...input });
    setDialogOpen(false);
  };

  const openDialog = (): void => setDialogOpen(true);
  const selected = selectedSessionId
    ? sessions.find((item) => item.sessionId === selectedSessionId)
    : undefined;

  const waitingCount = sessions.filter((item) => item.status === 'waiting_permission').length;

  return (
    <div className="app-shell">
      {/* 左栏：项目 / 会话 */}
      <Sidebar
        sessions={sessions}
        projects={projects}
        selectedSessionId={selectedSessionId}
        filter={filter}
        showInternal={showInternal}
        showArchived={showArchived}
        waitingCount={waitingCount}
        notificationsEnabled={notificationsEnabled}
        onSelect={handleSelect}
        onNewSession={openDialog}
        onRefreshSessions={handleRefreshSessions}
        onFilterChange={handleFilterChange}
        onScopeChange={handleScopeChange}
        onEnableNotifications={handleEnableNotifications}
      />

      {/* 中栏：会话头 + 消息流 + 输入区 */}
      <main className="pane">
        <header className="pane-head">
          <span
            className={
              selected === undefined
                ? 'status-dot is-idle'
                : selected.status === 'running'
                  ? 'status-dot is-running'
                  : selected.status === 'waiting_permission'
                    ? 'status-dot is-waiting'
                    : selected.status === 'error'
                      ? 'status-dot is-error'
                      : selected.status === 'external'
                        ? 'status-dot'
                        : 'status-dot is-idle'
            }
            style={
              selected?.status === 'external'
                ? { background: 'transparent', border: '1.5px solid var(--muted)' }
                : undefined
            }
          />
          <span className="font-medium">
            {selected === undefined ? '未选择会话' : selected.title}
          </span>
          {selected?.cwd !== undefined && (
            <span className="mono truncate text-[12px]" style={{ color: 'var(--faint)' }}>
              {selected.cwd}
            </span>
          )}
          {selected === undefined && (
            <span className="mono text-[12px]" style={{ color: 'var(--faint)' }}>
              路径 · 模型 · 权限模式
            </span>
          )}
        </header>

        {selectedSessionId === null ? (
          <EmptyState sessions={sessions} onSelect={handleSelect} onNewSession={openDialog} />
        ) : (
          <div
            className="pane-body flex flex-col items-center justify-center gap-2 text-center"
            style={{ color: 'var(--muted)' }}
          >
            <p>会话已选择。</p>
            <p className="text-[13px]" style={{ color: 'var(--faint)' }}>
              消息流（用户 / 助手 / 工具卡 / 权限卡）将在这里显示。
            </p>
          </div>
        )}

        <footer className="pane-foot flex items-end gap-2">
          <textarea
            rows={2}
            placeholder="输入消息，Enter 发送，Shift+Enter 换行"
            aria-label="消息输入框"
            className="w-full resize-none rounded px-2 py-1 text-[13px]"
            style={{ background: 'var(--bg)', color: 'var(--text)', border: '1px solid var(--line)' }}
          />
          <button
            type="button"
            disabled
            className="rounded px-3 py-1 text-[13px]"
            style={{ background: 'var(--accent-soft)', color: 'var(--accent)', border: '1px solid var(--line-strong)' }}
          >
            发送
          </button>
          <button
            type="button"
            disabled
            className="rounded px-3 py-1 text-[13px]"
            style={{ background: 'transparent', color: 'var(--muted)', border: '1px solid var(--line)' }}
          >
            打断
          </button>
        </footer>
      </main>

      {/* 右栏：文件树 + 预览 */}
      <aside className="pane pane-files">
        <header className="pane-head">文件树</header>
        <div className="pane-body flex flex-col gap-3" style={{ fontSize: 13 }}>
          <div className="flex flex-col gap-2">
            <div className="placeholder-line" style={{ width: '60%' }} />
            <div className="placeholder-line" style={{ width: '80%' }} />
            <div className="placeholder-line" style={{ width: '45%' }} />
          </div>
          <p style={{ color: 'var(--faint)' }}>选择会话后浏览项目文件（只读）。</p>
        </div>
        <div className="pane-head" style={{ borderTop: '1px solid var(--line)', borderBottom: 'none' }}>
          预览
        </div>
        <div className="pane-body" style={{ color: 'var(--faint)', fontSize: 13 }}>
          文件内容将显示在这里。
        </div>
      </aside>

      <NewSessionDialog
        open={dialogOpen}
        browseDirs={fetchDirs}
        onCreate={handleCreate}
        onClose={() => setDialogOpen(false)}
      />
    </div>
  );
}
