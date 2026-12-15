import { useEffect, useMemo, useRef, useState } from 'react';
import {
  HISTORY_PAGE_SIZE,
  type PermissionDecision,
  type PermissionRequest,
  type QuestionRequest,
  type SessionSummary,
} from '../../shared/types';
import { fetchBootstrap, fetchMessages, fetchSessionStats } from './api';
// 文件适配器按需经命名空间访问：只有选中会话、渲染文件面板后才会真正调用。
import * as fileApi from './api';
import { FALLBACK_COMMANDS } from './commands';
import { useAppStore, type AppStoreState } from './store';
import { WsClient } from './ws';
import Composer from './components/Composer';
import EmptyState from './components/EmptyState';
import MessageList from './components/MessageList';
import NewSessionDialog, { type CreateSessionInput } from './components/NewSessionDialog';
import PendingRequests from './components/PendingRequests';
import PreviewPanel from './components/PreviewPanel';
import ProjectFilesPanel from './components/ProjectFilesPanel';
import SessionHeader from './components/SessionHeader';
import SessionStatsBar from './components/SessionStatsBar';
import Sidebar from './components/Sidebar';
import { usePermissionNotifications } from './components/useNotifications';
import { applyTheme, loadTheme, saveTheme, type Theme } from './theme';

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
  const claudeCodeVersion = useAppStore((state) => state.claudeCodeVersion);
  const messages = useAppStore((state) => state.messages);
  const streaming = useAppStore((state) => state.streaming);
  const history = useAppStore((state) => state.history);
  const stats = useAppStore((state) => state.stats);
  const commands = useAppStore((state) => state.commands);
  const externalConfirmed = useAppStore((state) => state.externalConfirmed);
  const connection = useAppStore((state) => state.connection);
  const pendingPermissions = useAppStore((state) => state.pendingPermissions);
  const pendingQuestions = useAppStore((state) => state.pendingQuestions);

  const [dialogCwd, setDialogCwd] = useState<string | null>(null);
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);
  const [filesCollapsed, setFilesCollapsed] = useState(false);
  const [theme, setTheme] = useState<Theme>(() => loadTheme());
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [notificationPermission, setNotificationPermission] = useState<
    NotificationPermission | null
  >(() => (typeof Notification === 'undefined' ? null : Notification.permission));
  const wsRef = useRef<WsClient | null>(null);
  const statsSeqRef = useRef(0);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  // 切换会话时清空右侧预览，避免显示上一会话的文件。
  useEffect(() => {
    setSelectedFilePath(null);
  }, [selectedSessionId]);

  const handleToggleTheme = (): void => {
    const next: Theme = theme === 'light' ? 'dark' : 'light';
    saveTheme(next);
    setTheme(next);
  };

  const resetEpochOf = (sessionId: string): number =>
    useAppStore.getState().resetEpochs[sessionId] ?? 0;

  const refreshStats = (sessionId: string): void => {
    const seq = statsSeqRef.current + 1;
    statsSeqRef.current = seq;
    const epoch = resetEpochOf(sessionId);
    void (async () => {
      try {
        const next = await fetchSessionStats(sessionId);
        const state = useAppStore.getState();
        if (
          statsSeqRef.current !== seq ||
          state.selectedSessionId !== sessionId ||
          resetEpochOf(sessionId) !== epoch
        ) {
          return;
        }
        state.setStats(sessionId, next);
      } catch {
        // 统计刷新失败不打断对话，下次加载或回合结束时重试。
      }
    })();
  };

  // 待审批请求列表按创建时间升序；store 记录只在事件到达时变化，身份稳定。
  const pendingPermissionList = useMemo(
    () => Object.values(pendingPermissions).sort((a, b) => a.createdAt - b.createdAt),
    [pendingPermissions],
  );
  const pendingQuestionList = useMemo(
    () => Object.values(pendingQuestions).sort((a, b) => a.createdAt - b.createdAt),
    [pendingQuestions],
  );

  useEffect(() => {
    const initial = loadScope();
    useAppStore.getState().setScope(initial.showInternal, initial.showArchived);

    const client = new WsClient({
      onEvent: (event) => {
        useAppStore.getState().applyEvent(event);
        if (
          event.type === 'result' &&
          useAppStore.getState().selectedSessionId === event.sessionId
        ) {
          refreshStats(event.sessionId);
        }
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
              const epoch = resetEpochOf(selected);
              try {
                const page = await fetchMessages(selected);
                const current = useAppStore.getState();
                if (
                  (current.resetEpochs[selected] ?? 0) === epoch
                ) {
                  current.mergeHistory(selected, page);
                }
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

  /** 与 WS open 处理同序：先订阅（拿到实时事件）再拉历史并合并，直播消息不被覆盖。 */
  const loadSession = (sessionId: string): void => {
    wsRef.current?.send({ type: 'subscribe', sessionId });
    const epoch = resetEpochOf(sessionId);
    void (async () => {
      try {
        const page = await fetchMessages(sessionId);
        const current = useAppStore.getState();
        if ((current.resetEpochs[sessionId] ?? 0) === epoch) {
          current.mergeHistory(sessionId, page);
        }
      } catch {
        // 会话可能尚无历史（新建中或空会话）。
      }
    })();
  };

  const handleSelect = (sessionId: string): void => {
    statsSeqRef.current += 1;
    setSelectedFilePath(null);
    useAppStore.getState().selectSession(sessionId);
    loadSession(sessionId);
  };

  const handleLoadEarlier = (): void => {
    const state = useAppStore.getState();
    const sessionId = state.selectedSessionId;
    if (sessionId === null || loadingEarlier) {
      return;
    }
    const entry = state.history[sessionId];
    if (entry === undefined || !entry.hasMore) {
      return;
    }
    const offset = Math.max(0, entry.offset - HISTORY_PAGE_SIZE);
    const epoch = resetEpochOf(sessionId);
    setLoadingEarlier(true);
    void (async () => {
      try {
        const page = await fetchMessages(sessionId, { limit: HISTORY_PAGE_SIZE, offset });
        const current = useAppStore.getState();
        if ((current.resetEpochs[sessionId] ?? 0) === epoch) {
          current.prependHistory(sessionId, page);
        }
      } catch {
        // 保留 hasMore，按钮可重试。
      } finally {
        setLoadingEarlier(false);
      }
    })();
  };

  const handleSend = (text: string, clientMessageId: string): void => {
    const sessionId = useAppStore.getState().selectedSessionId;
    if (sessionId === null) {
      return;
    }
    wsRef.current?.send({ type: 'prompt', sessionId, text, clientMessageId });
  };

  const handleInterrupt = (): void => {
    const sessionId = useAppStore.getState().selectedSessionId;
    if (sessionId === null) {
      return;
    }
    wsRef.current?.send({ type: 'interrupt', sessionId });
  };

  const handleExternalConfirm = (): void => {
    const sessionId = useAppStore.getState().selectedSessionId;
    if (sessionId === null) {
      return;
    }
    useAppStore.getState().confirmExternal(sessionId);
  };

  const handlePermissionResponse = (
    request: PermissionRequest,
    decision: PermissionDecision,
  ): void => {
    wsRef.current?.send({
      type: 'permission_response',
      sessionId: request.sessionId,
      requestId: request.requestId,
      decision,
    });
  };

  const handleQuestionAnswer = (request: QuestionRequest, answers: Record<string, string>): void => {
    wsRef.current?.send({
      type: 'question_answer',
      sessionId: request.sessionId,
      requestId: request.requestId,
      answers,
    });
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
    if (typeof Notification === 'undefined' || typeof Notification.requestPermission !== 'function') {
      return;
    }
    // 只在用户点击侧栏按钮时申请权限，绝不自动弹窗。
    void Notification.requestPermission().then((permission) => {
      setNotificationPermission(permission);
    });
  };

  const notificationsEnabled = notificationPermission === 'granted';
  const notificationsDenied = notificationPermission === 'denied';

  // 全应用级：任一会话的待审批请求都可触发通知/标题计数；点击通知切到对应会话。
  usePermissionNotifications({
    permissions: pendingPermissionList,
    questions: pendingQuestionList,
    selectedSessionId,
    titleOf: (sessionId) =>
      sessions.find((session) => session.sessionId === sessionId)?.title ?? sessionId,
    onSelectSession: handleSelect,
  });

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
    setSelectedFilePath(null);
    state.selectSession(input.sessionId);
    wsRef.current?.send({ type: 'create_session', ...input });
    loadSession(input.sessionId);
    setDialogCwd(null);
  };

  const openDialog = (cwd: string): void => setDialogCwd(cwd);
  const selected = selectedSessionId
    ? sessions.find((item) => item.sessionId === selectedSessionId)
    : undefined;
  const selectedStats =
    selectedSessionId !== null ? stats[selectedSessionId] : undefined;

  const waitingCount = sessions.filter((item) => item.status === 'waiting_permission').length;

  // 只为选中会话收集待处理请求；按 requestId 去重的全局记录按 sessionId 过滤。
  const selectedPermissions =
    selectedSessionId === null
      ? []
      : pendingPermissionList.filter((request) => request.sessionId === selectedSessionId);
  const selectedQuestions =
    selectedSessionId === null
      ? []
      : pendingQuestionList.filter((request) => request.sessionId === selectedSessionId);

  return (
    <div
      className="app-shell"
      // 预览面板折叠时把右栏网格轨道收到窄条宽度，归还空间给会话区。
      style={
        filesCollapsed
          ? { gridTemplateColumns: '280px minmax(420px, 1fr) 44px', minWidth: 744 }
          : undefined
      }
    >
      {/* 左栏：上方项目 / 会话，下方项目目录树 */}
      <aside className="pane pane-side left-column">
        <Sidebar
          sessions={sessions}
          projects={projects}
          selectedSessionId={selectedSessionId}
          filter={filter}
          showInternal={showInternal}
          showArchived={showArchived}
          waitingCount={waitingCount}
          notificationsEnabled={notificationsEnabled}
          notificationsDenied={notificationsDenied}
          theme={theme}
          claudeCodeVersion={claudeCodeVersion}
          onSelect={handleSelect}
          onNewSession={openDialog}
          onRefreshSessions={handleRefreshSessions}
          onFilterChange={handleFilterChange}
          onScopeChange={handleScopeChange}
          onEnableNotifications={handleEnableNotifications}
          onToggleTheme={handleToggleTheme}
        />
        <ProjectFilesPanel
          key={selectedSessionId ?? 'none'}
          cwd={selected?.cwd ?? null}
          loadTree={fileApi.fetchTree}
          onOpenFile={setSelectedFilePath}
        />
      </aside>

      {/* 中栏：会话头 + 消息流 + 输入区 */}
      <main className="pane">
        {selected !== undefined ? (
          <>
            <SessionHeader
              session={selected}
              onSetModel={(model) => {
                wsRef.current?.send({ type: 'set_model', sessionId: selected.sessionId, model });
              }}
              onSetPermissionMode={(mode) => {
                wsRef.current?.send({
                  type: 'set_permission_mode',
                  sessionId: selected.sessionId,
                  mode,
                });
              }}
              onReleaseForHandoff={() => {
                wsRef.current?.send({ type: 'release_session', sessionId: selected.sessionId });
              }}
            />
            {selectedStats !== undefined && <SessionStatsBar stats={selectedStats} />}
          </>
        ) : (
          <header className="pane-head">
            <span className="status-dot is-idle" />
            <span className="font-medium">未选择会话</span>
            <span className="mono text-[12px]" style={{ color: 'var(--faint)' }}>
              路径 · 模型 · 权限模式
            </span>
          </header>
        )}

        {selectedSessionId === null ? (
          <EmptyState sessions={sessions} onSelect={handleSelect} />
        ) : (
          <>
            <MessageList
              sessionId={selectedSessionId}
              items={messages[selectedSessionId] ?? []}
              streaming={streaming[selectedSessionId] ?? null}
              loadingEarlier={loadingEarlier}
              hasMore={history[selectedSessionId]?.hasMore ?? false}
              onLoadEarlier={handleLoadEarlier}
            />
            {/* 权限请求 / 问题卡片：压在当前会话的输入区上方。 */}
            <PendingRequests
              sessionId={selectedSessionId}
              permissions={selectedPermissions}
              questions={selectedQuestions}
              onPermission={handlePermissionResponse}
              onQuestion={handleQuestionAnswer}
            />
          </>
        )}

        <footer className="pane-foot">
          {/* key 随会话切换重挂载：草稿、警告弹层与暂存文本不会跨会话残留，防止误发。 */}
          <Composer
            key={selectedSessionId ?? 'none'}
            session={selected ?? null}
            disabled={connection !== 'open'}
            queuedCount={selected?.queuedCount ?? 0}
            externalConfirmed={
              selected !== undefined && externalConfirmed[selected.sessionId] === true
            }
            commands={
              selectedSessionId !== null
                ? commands[selectedSessionId] ?? FALLBACK_COMMANDS
                : FALLBACK_COMMANDS
            }
            mentionRoot={selected?.cwd ?? null}
            loadTree={fileApi.fetchTree}
            onSend={handleSend}
            onInterrupt={handleInterrupt}
            onExternalConfirm={handleExternalConfirm}
          />
        </footer>
      </main>

      {/* 右栏：整栏文件预览（可折叠为窄条） */}
      <aside
        className="pane pane-files"
        style={filesCollapsed ? { width: 44, minWidth: 0 } : undefined}
      >
        <PreviewPanel
          key={selectedSessionId ?? 'none'}
          cwd={selected?.cwd ?? null}
          selectedPath={selectedFilePath}
          loadFile={fileApi.fetchFile}
          rawUrl={fileApi.rawFileUrl}
          theme={theme}
          onClose={() => setSelectedFilePath(null)}
          onCollapsedChange={setFilesCollapsed}
        />
      </aside>

      <NewSessionDialog
        open={dialogCwd !== null}
        cwd={dialogCwd ?? ''}
        onCreate={handleCreate}
        onClose={() => setDialogCwd(null)}
      />
    </div>
  );
}
