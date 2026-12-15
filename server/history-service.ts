import type { SessionMessage } from '@anthropic-ai/claude-agent-sdk';
import { HISTORY_PAGE_SIZE, type ChatItem, type HistoryPage, type SessionStats } from '../shared/types';
import type { SdkAdapter } from './sdk/adapter';
import { normalizeHistoryMessages } from './sdk/mapping';
import { computeSessionStats } from './sdk/stats';

export interface HistoryServiceDeps {
  sdk: Pick<SdkAdapter, 'getSessionMessages'>;
  pageSize?: number;
  resolveConversationId?: (sessionId: string) => string;
}

const MIN_PAGE_SIZE = 1;
const MAX_PAGE_SIZE = 500;

function emptyStats(): SessionStats {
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

function emptyPage(): HistoryPage {
  return { items: [], offset: 0, total: 0, hasMore: false, stats: emptyStats() };
}

function clampLimit(requested: number | undefined, fallback: number): number {
  const raw = requested === undefined || Number.isNaN(requested) ? fallback : requested;
  if (Number.isNaN(raw)) {
    return HISTORY_PAGE_SIZE;
  }
  if (!Number.isFinite(raw)) {
    return raw > 0 ? MAX_PAGE_SIZE : MIN_PAGE_SIZE;
  }
  return Math.min(MAX_PAGE_SIZE, Math.max(MIN_PAGE_SIZE, Math.trunc(raw)));
}

function resolveOffset(requested: number | undefined, total: number, limit: number): number {
  if (requested === undefined || Number.isNaN(requested)) {
    return Math.max(0, total - limit);
  }
  if (!Number.isFinite(requested)) {
    return requested > 0 ? total : 0;
  }
  return Math.min(total, Math.max(0, Math.trunc(requested)));
}

export class HistoryService {
  private readonly deps: HistoryServiceDeps;
  private readonly defaultLimit: number;

  constructor(deps: HistoryServiceDeps) {
    this.deps = deps;
    this.defaultLimit = clampLimit(deps.pageSize, HISTORY_PAGE_SIZE);
  }

  private resolveId(sessionId: string): string {
    return this.deps.resolveConversationId?.(sessionId) ?? sessionId;
  }

  async getPage(
    sessionId: string,
    opts?: { limit?: number; offset?: number },
  ): Promise<HistoryPage> {
    let raw: SessionMessage[];
    try {
      // Read the whole transcript first; the SDK's offset/limit would page raw
      // transcript entries rather than normalized chat items.
      raw = await this.deps.sdk.getSessionMessages(this.resolveId(sessionId));
    } catch {
      return emptyPage();
    }

    let items: ChatItem[];
    try {
      items = normalizeHistoryMessages(raw);
    } catch {
      return emptyPage();
    }

    const total = items.length;
    const limit = clampLimit(opts?.limit, this.defaultLimit);
    const offset = resolveOffset(opts?.offset, total, limit);

    return {
      items: items.slice(offset, offset + limit),
      offset,
      total,
      hasMore: offset > 0,
      stats: computeSessionStats(raw),
    };
  }

  async getStats(sessionId: string): Promise<SessionStats> {
    let raw: SessionMessage[];
    try {
      raw = await this.deps.sdk.getSessionMessages(this.resolveId(sessionId));
    } catch {
      return emptyStats();
    }
    return computeSessionStats(raw);
  }
}
