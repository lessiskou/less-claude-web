import path from 'node:path';
import type { SDKSessionInfo } from '@anthropic-ai/claude-agent-sdk';
import type {
  ManagedStatus,
  PermissionMode,
  ProjectGroup,
  SessionSource,
  SessionStatus,
  SessionSummary,
} from '../shared/types';
import type { SdkAdapter } from './sdk/adapter';
import type { StateStore } from './state-store';

export interface RuntimeSessionLite {
  sessionId: string;
  cwd: string;
  status: ManagedStatus;
  /** 运行时是否持有活动查询；出错但查询已结束的运行时为 false。 */
  runtimeActive: boolean;
  model?: string;
  permissionMode: PermissionMode;
  queuedCount: number;
  lastActivityAt: number;
  titleHint?: string;
}

export interface SessionCatalogDeps {
  sdk: Pick<SdkAdapter, 'listSessions' | 'getSessionInfo'>;
  state: Pick<StateStore, 'listWebSessionIds' | 'isWebSession' | 'getPreferences'>;
  runtimeSessions: () => RuntimeSessionLite[];
  now?: () => number;
}

export interface SessionCatalogQuery {
  scope: 'default' | 'all';
  includeArchived: boolean;
}

interface CachedSession {
  info: SDKSessionInfo;
  interactive: boolean;
  listedInProgrammatic: boolean;
}

const DEFAULT_TITLE = '(无标题)';
const UNKNOWN_PROJECT_KEY = 'unknown';
const UNKNOWN_PROJECT_NAME = '未知目录';

function nonEmpty(value: string | undefined): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

function projectNameFromCwd(cwd: string): string {
  const base = path.win32.basename(cwd);
  return base.length > 0 ? base : cwd;
}

function compareSummaries(a: SessionSummary, b: SessionSummary): number {
  if (b.lastModified !== a.lastModified) {
    return b.lastModified - a.lastModified;
  }
  if (a.sessionId === b.sessionId) {
    return 0;
  }
  return a.sessionId < b.sessionId ? -1 : 1;
}

function runtimeMapOf(runtimeSessions: RuntimeSessionLite[]): Map<string, RuntimeSessionLite> {
  const map = new Map<string, RuntimeSessionLite>();
  for (const runtime of runtimeSessions) {
    map.set(runtime.sessionId, runtime);
  }
  return map;
}

export class SessionCatalog {
  private readonly deps: SessionCatalogDeps;
  private entries = new Map<string, CachedSession>();

  constructor(deps: SessionCatalogDeps) {
    this.deps = deps;
  }

  async refresh(): Promise<void> {
    const [interactiveList, programmaticList] = await Promise.all([
      this.deps.sdk.listSessions({ includeProgrammatic: false }),
      this.deps.sdk.listSessions({ includeProgrammatic: true }),
    ]);

    const interactiveIds = new Set(interactiveList.map((info) => info.sessionId));
    const listedIds = new Set<string>();
    const next = new Map<string, CachedSession>();

    for (const info of interactiveList) {
      listedIds.add(info.sessionId);
      next.set(info.sessionId, {
        info,
        interactive: true,
        listedInProgrammatic: false,
      });
    }

    for (const info of programmaticList) {
      listedIds.add(info.sessionId);
      next.set(info.sessionId, {
        info,
        interactive: interactiveIds.has(info.sessionId),
        listedInProgrammatic: true,
      });
    }

    const missingWebIds = this.deps.state
      .listWebSessionIds()
      .filter((sessionId) => !listedIds.has(sessionId));
    const fetchedInfos = await Promise.all(
      missingWebIds.map(async (sessionId): Promise<SDKSessionInfo | undefined> => {
        try {
          return await this.deps.sdk.getSessionInfo(sessionId);
        } catch {
          return undefined;
        }
      }),
    );

    for (const info of fetchedInfos) {
      if (info === undefined || next.has(info.sessionId)) {
        continue;
      }
      next.set(info.sessionId, {
        info,
        interactive: false,
        listedInProgrammatic: false,
      });
    }

    this.entries = next;
  }

  getSessions(opts: SessionCatalogQuery): SessionSummary[] {
    const summaries = this.collectSummaries(runtimeMapOf(this.deps.runtimeSessions()));
    const filtered = summaries.filter((summary) => {
      if (summary.archived === true && !opts.includeArchived) {
        return false;
      }
      if (opts.scope === 'default' && summary.source === 'internal') {
        return false;
      }
      return true;
    });
    filtered.sort(compareSummaries);
    return filtered;
  }

  getProjects(opts: SessionCatalogQuery): ProjectGroup[] {
    const sessions = this.getSessions(opts);
    const groups = new Map<string, ProjectGroup>();

    for (const session of sessions) {
      const cwd = nonEmpty(session.cwd);
      const key = cwd ?? UNKNOWN_PROJECT_KEY;
      let group = groups.get(key);
      if (group === undefined) {
        group =
          cwd !== undefined
            ? { key, name: projectNameFromCwd(cwd), cwd, sessions: [] }
            : { key, name: UNKNOWN_PROJECT_NAME, sessions: [] };
        groups.set(key, group);
      }
      group.sessions.push(session);
    }

    return [...groups.values()];
  }

  findSession(sessionId: string): SessionSummary | undefined {
    const runtimeMap = runtimeMapOf(this.deps.runtimeSessions());
    const runtime = runtimeMap.get(sessionId);
    const entry = this.entries.get(sessionId);
    if (entry !== undefined) {
      return this.summarizeEntry(entry, runtime);
    }
    if (runtime !== undefined) {
      return this.summarizeRuntimeOnly(runtime);
    }
    return undefined;
  }

  allowedRoots(): string[] {
    const roots: string[] = [];
    const seen = new Set<string>();
    const addRoot = (cwd: string | undefined): void => {
      const value = nonEmpty(cwd);
      if (value === undefined) {
        return;
      }
      const key = value.toLowerCase();
      if (seen.has(key)) {
        return;
      }
      seen.add(key);
      roots.push(value);
    };

    for (const entry of this.entries.values()) {
      addRoot(entry.info.cwd);
    }
    for (const runtime of this.deps.runtimeSessions()) {
      addRoot(runtime.cwd);
    }
    return roots;
  }

  private collectSummaries(
    runtimeMap: Map<string, RuntimeSessionLite>,
  ): SessionSummary[] {
    const summaries: SessionSummary[] = [];
    for (const entry of this.entries.values()) {
      summaries.push(this.summarizeEntry(entry, runtimeMap.get(entry.info.sessionId)));
    }
    for (const runtime of runtimeMap.values()) {
      if (!this.entries.has(runtime.sessionId)) {
        summaries.push(this.summarizeRuntimeOnly(runtime));
      }
    }
    return summaries;
  }

  private sourceOf(entry: CachedSession, isWeb: boolean): SessionSource {
    if (isWeb) {
      return 'web';
    }
    if (entry.listedInProgrammatic && !entry.interactive) {
      return 'internal';
    }
    return 'external';
  }

  private summarizeEntry(
    entry: CachedSession,
    runtime: RuntimeSessionLite | undefined,
  ): SessionSummary {
    const info = entry.info;
    const sessionId = info.sessionId;
    const isWeb = this.deps.state.isWebSession(sessionId);
    const prefs = this.deps.state.getPreferences(sessionId);
    const status: SessionStatus = runtime !== undefined ? runtime.status : isWeb ? 'idle' : 'external';
    const title =
      nonEmpty(info.customTitle) ??
      nonEmpty(info.summary) ??
      nonEmpty(info.firstPrompt) ??
      nonEmpty(runtime?.titleHint) ??
      DEFAULT_TITLE;

    const summary: SessionSummary = {
      sessionId,
      title,
      lastModified: info.lastModified,
      source: this.sourceOf(entry, isWeb),
      status,
      // 与 RuntimeManager 的判定一致：出错且查询已结束的运行时不算活跃，
      // 否则 UI 会放开 bypass/交接操作而被管理器拒绝。
      runtimeActive: runtime !== undefined ? runtime.runtimeActive : false,
      queuedCount: runtime !== undefined ? runtime.queuedCount : 0,
    };

    const summaryText = nonEmpty(info.summary);
    if (summaryText !== undefined) {
      summary.summary = summaryText;
    }
    const firstPrompt = nonEmpty(info.firstPrompt);
    if (firstPrompt !== undefined) {
      summary.firstPrompt = firstPrompt;
    }
    const cwd = nonEmpty(info.cwd);
    if (cwd !== undefined) {
      summary.cwd = cwd;
    }
    const gitBranch = nonEmpty(info.gitBranch);
    if (gitBranch !== undefined) {
      summary.gitBranch = gitBranch;
    }
    if (info.createdAt !== undefined) {
      summary.createdAt = info.createdAt;
    }
    if (info.archived !== undefined) {
      summary.archived = info.archived;
    }

    const model = runtime !== undefined ? nonEmpty(runtime.model) ?? prefs?.model : prefs?.model;
    if (nonEmpty(model) !== undefined) {
      summary.model = model;
    }
    const permissionMode = runtime !== undefined ? runtime.permissionMode : prefs?.permissionMode;
    if (permissionMode !== undefined) {
      summary.permissionMode = permissionMode;
    }

    return summary;
  }

  private summarizeRuntimeOnly(runtime: RuntimeSessionLite): SessionSummary {
    const isWeb = this.deps.state.isWebSession(runtime.sessionId);
    const summary: SessionSummary = {
      sessionId: runtime.sessionId,
      title: nonEmpty(runtime.titleHint) ?? DEFAULT_TITLE,
      lastModified: runtime.lastActivityAt,
      source: isWeb ? 'web' : 'external',
      status: runtime.status,
      permissionMode: runtime.permissionMode,
      runtimeActive: runtime.runtimeActive,
      queuedCount: runtime.queuedCount,
    };

    const cwd = nonEmpty(runtime.cwd);
    if (cwd !== undefined) {
      summary.cwd = cwd;
    }
    const model = nonEmpty(runtime.model);
    if (model !== undefined) {
      summary.model = model;
    }
    return summary;
  }
}
