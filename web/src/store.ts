import { create } from 'zustand';
import type {
  AssistantBlock,
  BootstrapPayload,
  ChatItem,
  HistoryPage,
  PermissionRequest,
  ProjectGroup,
  QuestionRequest,
  ServerEvent,
  SessionStats,
  SessionSummary,
  SlashCommandInfo,
  SystemNoteItem,
} from '../../shared/types';
import type { WsStatus } from './ws';

export interface HistoryEntry {
  offset: number;
  total: number;
  hasMore: boolean;
  loading: boolean;
}

export interface AppStoreState {
  connection: WsStatus;
  sessions: SessionSummary[];
  projects: ProjectGroup[];
  selectedSessionId: string | null;
  filter: { query: string; kind: 'all' | 'running' | 'waiting' };
  showInternal: boolean;
  showArchived: boolean;
  claudeCodeVersion: string | null;
  messages: Record<string, ChatItem[]>;
  history: Record<string, HistoryEntry>;
  stats: Record<string, SessionStats>;
  commands: Record<string, SlashCommandInfo[]>;
  /** 每会话 conversation_reset 代际：用于丢弃 reset 前发出的迟到历史/统计响应。 */
  resetEpochs: Record<string, number>;
  /** 已加载历史页覆盖的条目 id（每会话）：用于把「更早已加载」与「直播尾部」分开合并。 */
  loadedHistoryIds: Record<string, ReadonlySet<string>>;
  streaming: Record<string, { messageId: string; blocks: AssistantBlock[] } | null>;
  pendingPermissions: Record<string, PermissionRequest>;
  pendingQuestions: Record<string, QuestionRequest>;
  externalConfirmed: Record<string, boolean>;
  setConnection(status: WsStatus): void;
  applyBootstrap(payload: BootstrapPayload): void;
  applySessions(sessions: SessionSummary[], projects: ProjectGroup[]): void;
  applyEvent(event: ServerEvent): void;
  selectSession(id: string | null): void;
  setFilter(patch: Partial<AppStoreState['filter']>): void;
  setScope(showInternal: boolean, showArchived: boolean): void;
  setHistory(sessionId: string, page: HistoryPage): void;
  prependHistory(sessionId: string, page: HistoryPage): void;
  mergeHistory(sessionId: string, page: HistoryPage): void;
  setStats(sessionId: string, stats: SessionStats): void;
  confirmExternal(sessionId: string): void;
}

/** 追加条目并按稳定 id 去重。 */
function appendItem(existing: ChatItem[] | undefined, item: ChatItem): ChatItem[] {
  if (existing === undefined) {
    return [item];
  }
  if (existing.some((current) => current.id === item.id)) {
    return existing;
  }
  return [...existing, item];
}

/** 仅更新已知会话（列表与项目分组同时合并），未知 id 保持原数组。 */
function mergeKnownSessions(
  list: SessionSummary[],
  sessionId: string,
  patch: (session: SessionSummary) => Partial<SessionSummary>,
): SessionSummary[] {
  let changed = false;
  const next = list.map((session) => {
    if (session.sessionId !== sessionId) {
      return session;
    }
    changed = true;
    return { ...session, ...patch(session) };
  });
  return changed ? next : list;
}

function mergeSessionInProjects(
  projects: ProjectGroup[],
  sessionId: string,
  patch: (session: SessionSummary) => Partial<SessionSummary>,
): ProjectGroup[] {
  let changed = false;
  const next = projects.map((project) => {
    const sessions = mergeKnownSessions(project.sessions, sessionId, patch);
    if (sessions === project.sessions) {
      return project;
    }
    changed = true;
    return { ...project, sessions };
  });
  return changed ? next : projects;
}

function isKnownSession(state: AppStoreState, sessionId: string): boolean {
  if (state.sessions.some((session) => session.sessionId === sessionId)) {
    return true;
  }
  return state.projects.some((project) =>
    project.sessions.some((session) => session.sessionId === sessionId),
  );
}

function historyEntry(page: HistoryPage): HistoryEntry {
  return { offset: page.offset, total: page.total, hasMore: page.hasMore, loading: false };
}

function deltaBlock(
  current: AssistantBlock | undefined,
  blockType: 'text' | 'thinking',
  text: string,
): AssistantBlock {
  if (blockType === 'text') {
    if (current !== undefined && current.type === 'text') {
      return { type: 'text', text: current.text + text };
    }
    return { type: 'text', text };
  }
  if (current !== undefined && current.type === 'thinking') {
    return { type: 'thinking', text: current.text + text };
  }
  return { type: 'thinking', text };
}

let errorSeq = 0;

function zeroStats(): SessionStats {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    totalInputTokens: 0,
    cacheHitRate: 0,
    toolCalls: 0,
  };
}

function nextErrorId(): string {
  errorSeq += 1;
  return `system-error-${Date.now()}-${errorSeq}`;
}

export const useAppStore = create<AppStoreState>((set, get) => ({
  connection: 'closed',
  sessions: [],
  projects: [],
  selectedSessionId: null,
  filter: { query: '', kind: 'all' },
  showInternal: false,
  showArchived: false,
  claudeCodeVersion: null,
  messages: {},
  history: {},
  stats: {},
  commands: {},
  resetEpochs: {},
  loadedHistoryIds: {},
  streaming: {},
  pendingPermissions: {},
  pendingQuestions: {},
  externalConfirmed: {},

  setConnection: (status) => {
    set({ connection: status });
  },

  applyBootstrap: (payload) => {
    set({
      sessions: payload.sessions,
      projects: payload.projects,
      claudeCodeVersion: payload.claudeCodeVersion,
      pendingPermissions: Object.fromEntries(
        payload.pendingPermissions.map((request) => [request.requestId, request]),
      ),
      pendingQuestions: Object.fromEntries(
        payload.pendingQuestions.map((request) => [request.requestId, request]),
      ),
    });
  },

  applySessions: (sessions, projects) => {
    set({ sessions, projects });
  },

  applyEvent: (event) => {
    const state = get();
    switch (event.type) {
      case 'bootstrap': {
        get().applyBootstrap(event.payload);
        return;
      }

      case 'session_state': {
        if (!isKnownSession(state, event.sessionId)) {
          return;
        }
        const patch = (session: SessionSummary) => ({
          status: event.status,
          model: event.model !== undefined ? event.model : session.model,
          permissionMode: event.permissionMode !== undefined ? event.permissionMode : session.permissionMode,
          runtimeActive: event.runtimeActive,
          queuedCount: event.queuedCount,
        });
        set({
          sessions: mergeKnownSessions(state.sessions, event.sessionId, patch),
          projects: mergeSessionInProjects(state.projects, event.sessionId, patch),
        });
        return;
      }

      case 'user_message': {
        set({
          messages: {
            ...state.messages,
            [event.sessionId]: appendItem(state.messages[event.sessionId], event.item),
          },
        });
        return;
      }

      case 'assistant_message': {
        set({
          messages: {
            ...state.messages,
            [event.sessionId]: appendItem(state.messages[event.sessionId], event.item),
          },
          streaming: { ...state.streaming, [event.sessionId]: null },
        });
        return;
      }

      case 'tool_result': {
        set({
          messages: {
            ...state.messages,
            [event.sessionId]: appendItem(state.messages[event.sessionId], event.item),
          },
        });
        return;
      }

      case 'stream_delta': {
        const current = state.streaming[event.sessionId];
        const buffer =
          current !== null && current !== undefined && current.messageId === event.messageId
            ? current
            : { messageId: event.messageId, blocks: [] as AssistantBlock[] };
        const blocks = buffer.blocks.slice();
        while (blocks.length < event.blockIndex) {
          blocks.push({ type: 'text', text: '' });
        }
        blocks[event.blockIndex] = deltaBlock(blocks[event.blockIndex], event.blockType, event.text);
        set({
          streaming: {
            ...state.streaming,
            [event.sessionId]: { messageId: event.messageId, blocks },
          },
        });
        return;
      }

      case 'permission_request': {
        set({
          pendingPermissions: {
            ...state.pendingPermissions,
            [event.request.requestId]: event.request,
          },
        });
        return;
      }

      case 'question_request': {
        set({
          pendingQuestions: {
            ...state.pendingQuestions,
            [event.request.requestId]: event.request,
          },
        });
        return;
      }

      case 'permission_resolved': {
        const pendingPermissions = { ...state.pendingPermissions };
        delete pendingPermissions[event.requestId];
        const pendingQuestions = { ...state.pendingQuestions };
        delete pendingQuestions[event.requestId];
        set({ pendingPermissions, pendingQuestions });
        return;
      }

      case 'result': {
        const patch = () => ({
          status:
            event.item.subtype === 'success' || event.item.subtype === 'interrupted'
              ? ('idle' as const)
              : ('error' as const),
        });
        set({
          messages: {
            ...state.messages,
            [event.sessionId]: appendItem(state.messages[event.sessionId], event.item),
          },
          streaming: { ...state.streaming, [event.sessionId]: null },
          sessions: mergeKnownSessions(state.sessions, event.sessionId, patch),
          projects: mergeSessionInProjects(state.projects, event.sessionId, patch),
        });
        return;
      }

      case 'error': {
        const sessionId = event.sessionId;
        if (sessionId === undefined || sessionId.length === 0) {
          return;
        }
        const note: ChatItem = {
          kind: 'system',
          id: nextErrorId(),
          text: event.message,
          level: 'error',
        };
        const patch = () => ({ status: 'error' as const });
        const patchSessions =
          event.code === 'runtime_error'
            ? mergeKnownSessions(state.sessions, sessionId, patch)
            : state.sessions;
        const patchProjects =
          event.code === 'runtime_error'
            ? mergeSessionInProjects(state.projects, sessionId, patch)
            : state.projects;
        set({
          messages: {
            ...state.messages,
            [sessionId]: appendItem(state.messages[sessionId], note),
          },
          sessions: patchSessions,
          projects: patchProjects,
        });
        return;
      }

      case 'sessions_updated': {
        // 保留 selectedSessionId：仅替换列表。
        set({ sessions: event.sessions, projects: event.projects });
        return;
      }

      case 'commands_updated': {
        set({
          commands: { ...state.commands, [event.sessionId]: event.commands },
        });
        return;
      }

      case 'system_note': {
        set({
          messages: {
            ...state.messages,
            [event.sessionId]: appendItem(state.messages[event.sessionId], event.item),
          },
        });
        return;
      }

      case 'conversation_reset': {
        const note: SystemNoteItem = {
          kind: 'system',
          id: `conversation-reset:${event.newConversationId}`,
          text: '会话已清空',
          level: 'info',
        };
        const history = { ...state.history };
        delete history[event.sessionId];
        const loadedHistoryIds = { ...state.loadedHistoryIds };
        delete loadedHistoryIds[event.sessionId];
        set({
          messages: { ...state.messages, [event.sessionId]: [note] },
          streaming: { ...state.streaming, [event.sessionId]: null },
          history,
          loadedHistoryIds,
          stats: { ...state.stats, [event.sessionId]: zeroStats() },
          resetEpochs: {
            ...state.resetEpochs,
            [event.sessionId]: (state.resetEpochs[event.sessionId] ?? 0) + 1,
          },
        });
        return;
      }

      default: {
        // 未知事件类型静默忽略，绝不抛错。
        return;
      }
    }
  },

  selectSession: (id) => {
    set({ selectedSessionId: id });
  },

  setFilter: (patch) => {
    set({ filter: { ...get().filter, ...patch } });
  },

  setScope: (showInternal, showArchived) => {
    set({ showInternal, showArchived });
  },

  setHistory: (sessionId, page) => {
    set((state) => ({
      messages: { ...state.messages, [sessionId]: page.items },
      history: { ...state.history, [sessionId]: historyEntry(page) },
      stats: { ...state.stats, [sessionId]: page.stats },
      // 全新窗口：更早的已加载记录一并作废。
      loadedHistoryIds: {
        ...state.loadedHistoryIds,
        [sessionId]: new Set(page.items.map((item) => item.id)),
      },
    }));
  },

  prependHistory: (sessionId, page) => {
    set((state) => {
      const existing = state.messages[sessionId] ?? [];
      const existingIds = new Set(existing.map((item) => item.id));
      const fresh = page.items.filter((item) => !existingIds.has(item.id));
      const loaded = new Set(state.loadedHistoryIds[sessionId] ?? []);
      // 整页 id 记入已加载窗口：直播流里已出现的同 id 条目此后也按历史窗口归位。
      for (const item of page.items) {
        loaded.add(item.id);
      }
      return {
        messages: { ...state.messages, [sessionId]: [...fresh, ...existing] },
        history: { ...state.history, [sessionId]: historyEntry(page) },
        stats: { ...state.stats, [sessionId]: page.stats },
        loadedHistoryIds: { ...state.loadedHistoryIds, [sessionId]: loaded },
      };
    });
  },

  mergeHistory: (sessionId, page) => {
    set((state) => {
      const existing = state.messages[sessionId] ?? [];
      // 最新页去重后作为基准窗口。
      const pageItems: ChatItem[] = [];
      const pageIds = new Set<string>();
      for (const item of page.items) {
        if (!pageIds.has(item.id)) {
          pageIds.add(item.id);
          pageItems.push(item);
        }
      }
      // 既有条目二分：已加载历史窗口里的旧条目排在最新页之前，
      // 直播尾部保持在最新页之后——重选或重连不会把时间顺序搅乱。
      const loaded = state.loadedHistoryIds[sessionId] ?? new Set<string>();
      const olderLoaded: ChatItem[] = [];
      const liveItems: ChatItem[] = [];
      const seen = new Set(pageIds);
      for (const item of existing) {
        if (seen.has(item.id)) {
          continue;
        }
        seen.add(item.id);
        if (loaded.has(item.id)) {
          olderLoaded.push(item);
        } else {
          liveItems.push(item);
        }
      }
      // 已加载过更早分页时保留其下界：加载更早按钮不因重选而重现。
      const prevOffset = state.history[sessionId]?.offset;
      const offset =
        olderLoaded.length > 0 ? Math.min(page.offset, prevOffset ?? page.offset) : page.offset;
      return {
        messages: { ...state.messages, [sessionId]: [...olderLoaded, ...pageItems, ...liveItems] },
        history: {
          ...state.history,
          [sessionId]: { offset, total: page.total, hasMore: offset > 0, loading: false },
        },
        stats: { ...state.stats, [sessionId]: page.stats },
        loadedHistoryIds: {
          ...state.loadedHistoryIds,
          [sessionId]: new Set([...loaded, ...pageIds]),
        },
        // 重连/重选拉历史完成即清空残留流式缓冲，避免陈旧流式气泡挂在旧消息上。
        streaming: { ...state.streaming, [sessionId]: null },
      };
    });
  },

  confirmExternal: (sessionId) => {
    set((state) => ({
      externalConfirmed: { ...state.externalConfirmed, [sessionId]: true },
    }));
  },

  setStats: (sessionId, stats) => {
    set((state) => ({
      stats: { ...state.stats, [sessionId]: stats },
    }));
  },
}));
