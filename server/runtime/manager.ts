import type {
  ManagedStatus,
  PermissionMode,
  ServerEvent,
  SessionStatus,
  SlashCommandInfo,
} from '../../shared/types';
import {
  IDLE_RELEASE_MS,
  NO_CLIENT_RELEASE_MS,
  SWEEP_INTERVAL_MS,
  WARM_RUNTIME_LIMIT,
} from '../config';
import type { SdkAdapter } from '../sdk/adapter';
import type { RuntimeSessionLite } from '../session-catalog';
import type { StateStore } from '../state-store';
import {
  SessionRuntime,
  type PermissionsPort,
  type RuntimeCallbacks,
  type RuntimeState,
  type SessionRuntimeOptions,
} from './runtime';

export interface RuntimeInfo extends RuntimeSessionLite {
  model?: string;
  lastReleasedAt?: number;
}

export interface RuntimeManagerDeps {
  sdk: Pick<SdkAdapter, 'startQuery'>;
  state: Pick<StateStore, 'isWebSession' | 'getPreferences' | 'addWebSession' | 'setPreferences'>;
  permissions: PermissionsPort;
  emit: (event: ServerEvent) => void;
  now?: () => number;
}

interface RuntimeEntry {
  runtime: SessionRuntime;
  titleHint?: string;
}

interface CreateRuntimeInput {
  sessionId: string;
  cwd: string;
  resume?: string;
  model?: string;
  permissionMode: PermissionMode;
  titleHint?: string;
}

interface ManagerOptions {
  idleReleaseMs?: number;
  warmLimit?: number;
  noClientReleaseMs?: number;
  sweepIntervalMs?: number;
}

const TITLE_HINT_LENGTH = 80;
const BYPASS_REQUIRES_RUNTIME_MESSAGE =
  '请先发送一条消息建立运行时，再选择 bypassPermissions。';

function nonEmptyString(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  return value.trim().length > 0 ? value : undefined;
}

function buildTitleHint(prompt: string): string | undefined {
  const firstLine = prompt.split(/\r?\n/, 1)[0]?.trim() ?? '';
  if (firstLine.length === 0) return undefined;
  return firstLine.slice(0, TITLE_HINT_LENGTH);
}

function unrefTimer(timer: unknown): void {
  const candidate = timer as { unref?: () => void };
  if (typeof candidate.unref === 'function') {
    candidate.unref();
  }
}

function cwdCacheKey(cwd: string): string {
  return process.platform === 'win32' ? cwd.toLowerCase() : cwd;
}

export class RuntimeManager {
  private readonly deps: RuntimeManagerDeps;
  private readonly now: () => number;
  private readonly idleReleaseMs: number;
  private readonly warmLimit: number;
  private readonly noClientReleaseMs: number;
  private readonly sweepIntervalMs: number;
  private readonly runtimes = new Map<string, RuntimeEntry>();
  private readonly locks = new Map<string, Promise<void>>();
  private readonly commandsBySession = new Map<string, SlashCommandInfo[]>();
  private readonly commandsByCwd = new Map<string, SlashCommandInfo[]>();
  private readonly conversationAliases = new Map<string, string>();
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  private noClientTimer: ReturnType<typeof setTimeout> | null = null;
  private clientCount = 0;
  private closed = false;

  constructor(deps: RuntimeManagerDeps, options: ManagerOptions = {}) {
    this.deps = deps;
    this.now = deps.now ?? (() => Date.now());
    this.idleReleaseMs = options.idleReleaseMs ?? IDLE_RELEASE_MS;
    this.warmLimit = options.warmLimit ?? WARM_RUNTIME_LIMIT;
    this.noClientReleaseMs = options.noClientReleaseMs ?? NO_CLIENT_RELEASE_MS;
    this.sweepIntervalMs = options.sweepIntervalMs ?? SWEEP_INTERVAL_MS;

    if (this.sweepIntervalMs > 0) {
      const timer = setInterval(() => {
        void this.sweep(this.now()).catch(() => undefined);
      }, this.sweepIntervalMs);
      unrefTimer(timer);
      this.sweepTimer = timer;
    }
  }

  getInfo(sessionId: string): RuntimeInfo | null {
    const entry = this.runtimes.get(sessionId);
    if (entry === undefined) return null;
    return this.buildLite(sessionId, entry);
  }

  getCommands(sessionId: string): SlashCommandInfo[] | undefined {
    return this.commandsBySession.get(sessionId);
  }

  getCommandsForCwd(cwd: string): SlashCommandInfo[] | undefined {
    return this.commandsByCwd.get(cwdCacheKey(cwd));
  }

  resolveConversationId(sessionId: string): string {
    return this.conversationAliases.get(sessionId) ?? sessionId;
  }

  listRuntimeSessions(): RuntimeSessionLite[] {
    const sessions: RuntimeSessionLite[] = [];
    for (const [sessionId, entry] of this.runtimes) {
      sessions.push(this.buildLite(sessionId, entry));
    }
    return sessions;
  }

  getActiveCwds(): string[] {
    const seen = new Set<string>();
    const cwds: string[] = [];
    for (const entry of this.runtimes.values()) {
      if (!entry.runtime.runtimeActive) continue;
      const cwd = entry.runtime.cwd;
      const key = process.platform === 'win32' ? cwd.toLowerCase() : cwd;
      if (seen.has(key)) continue;
      seen.add(key);
      cwds.push(cwd);
    }
    return cwds;
  }

  async createSession(input: {
    sessionId: string;
    cwd: string;
    prompt: string;
    clientMessageId: string;
    model?: string;
    permissionMode?: PermissionMode;
  }): Promise<void> {
    await this.withLock(input.sessionId, async () => {
      if (this.runtimes.has(input.sessionId)) {
        throw new Error(`会话 ${input.sessionId} 的运行时已存在。`);
      }

      await this.deps.state.addWebSession(input.sessionId);

      const model = nonEmptyString(input.model);
      const permissionMode: PermissionMode = input.permissionMode ?? 'default';
      const prefPatch: { model?: string; permissionMode?: PermissionMode } = {};
      if (model !== undefined) prefPatch.model = model;
      if (input.permissionMode !== undefined) prefPatch.permissionMode = input.permissionMode;
      if (prefPatch.model !== undefined || prefPatch.permissionMode !== undefined) {
        await this.deps.state.setPreferences(input.sessionId, prefPatch);
      }

      const runtime = this.createRuntime({
        sessionId: input.sessionId,
        cwd: input.cwd,
        model,
        permissionMode,
        titleHint: buildTitleHint(input.prompt),
      });
      await this.sendToRuntime(input.sessionId, runtime, input.prompt, input.clientMessageId);
    });
    await this.enforceWarmLimit();
  }

  async sendPrompt(input: {
    sessionId: string;
    cwd: string;
    text: string;
    clientMessageId: string;
  }): Promise<void> {
    const created = await this.withLock(input.sessionId, async () => {
      const existing = this.runtimes.get(input.sessionId);
      if (existing !== undefined) {
        const runtime = existing.runtime;
        if (runtime.status !== 'error' && runtime.runtimeActive) {
          await this.sendToRuntime(input.sessionId, runtime, input.text, input.clientMessageId);
          return false;
        }
        await this.releaseRuntime(input.sessionId);
      }

      if (!this.deps.state.isWebSession(input.sessionId)) {
        await this.deps.state.addWebSession(input.sessionId);
      }
      const prefs = this.deps.state.getPreferences(input.sessionId);
      const model = nonEmptyString(prefs?.model);
      const permissionMode: PermissionMode = prefs?.permissionMode ?? 'default';
      const runtime = this.createRuntime({
        sessionId: input.sessionId,
        cwd: input.cwd,
        resume: this.resolveConversationId(input.sessionId),
        model,
        permissionMode,
      });
      await this.sendToRuntime(input.sessionId, runtime, input.text, input.clientMessageId);
      return true;
    });

    if (created) {
      await this.enforceWarmLimit();
    }
  }

  async interrupt(sessionId: string): Promise<void> {
    await this.withLock(sessionId, async () => {
      const entry = this.runtimes.get(sessionId);
      if (entry === undefined) return;
      try {
        await entry.runtime.interrupt();
      } catch (error) {
        this.emitSdkError(sessionId, error);
      }
    });
  }

  async releaseForHandoff(sessionId: string): Promise<{ ok: boolean; reason?: 'busy' }> {
    return this.withLock<{ ok: boolean; reason?: 'busy' }>(sessionId, async () => {
      const entry = this.runtimes.get(sessionId);
      if (entry === undefined) return { ok: true };
      if (entry.runtime.status === 'running' || entry.runtime.status === 'waiting_permission') {
        return { ok: false, reason: 'busy' };
      }
      await this.releaseRuntime(sessionId);
      return { ok: true };
    });
  }

  async setModel(sessionId: string, model: string | null): Promise<void> {
    await this.withLock(sessionId, async () => {
      const entry = this.runtimes.get(sessionId);
      if (entry !== undefined) {
        try {
          await entry.runtime.setModel(model);
        } catch (error) {
          this.emitSdkError(sessionId, error);
        }
      }
      await this.deps.state.setPreferences(sessionId, { model });
      if (entry === undefined) {
        this.emitInactiveState(sessionId);
      }
    });
  }

  async setPermissionMode(sessionId: string, mode: PermissionMode): Promise<void> {
    await this.withLock(sessionId, async () => {
      const entry = this.runtimes.get(sessionId);
      if (
        mode === 'bypassPermissions' &&
        (entry === undefined || !entry.runtime.runtimeActive)
      ) {
        this.emit({
          type: 'error',
          sessionId,
          message: BYPASS_REQUIRES_RUNTIME_MESSAGE,
          code: 'runtime_error',
        });
        return;
      }

      if (entry !== undefined) {
        try {
          await entry.runtime.setPermissionMode(mode);
        } catch (error) {
          this.emitSdkError(sessionId, error);
        }
      }
      await this.deps.state.setPreferences(sessionId, { permissionMode: mode });
      if (entry === undefined) {
        this.emitInactiveState(sessionId);
      }
    });
  }

  setClientCount(count: number): void {
    this.clientCount = Math.max(0, count);
    if (this.closed) {
      this.clearNoClientTimer();
      return;
    }
    if (this.clientCount > 0) {
      this.clearNoClientTimer();
      return;
    }
    if (this.noClientTimer !== null) return;

    const timer = setTimeout(() => {
      this.noClientTimer = null;
      if (!this.closed && this.clientCount === 0) {
        void this.releaseAllIdle().catch(() => undefined);
      }
    }, this.noClientReleaseMs);
    unrefTimer(timer);
    this.noClientTimer = timer;
  }

  /**
   * 可释放的状态：idle 与 error（回合已结束，运行时不再持有活动回合）。
   * running / waiting_permission 有活动回合，绝不主动释放。
   */
  private isReleasableStatus(status: ManagedStatus): boolean {
    return status === 'idle' || status === 'error';
  }

  async releaseAllIdle(): Promise<void> {
    const candidates = [...this.runtimes.entries()].filter(([, entry]) =>
      this.isReleasableStatus(entry.runtime.status),
    );
    for (const [sessionId, entry] of candidates) {
      await this.withLock(sessionId, async () => {
        const current = this.runtimes.get(sessionId);
        if (current !== entry || !this.isReleasableStatus(current.runtime.status)) return;
        await this.releaseRuntime(sessionId);
      });
    }
  }

  async sweep(now: number): Promise<void> {
    const candidates = [...this.runtimes.entries()].filter(
      ([, entry]) =>
        this.isReleasableStatus(entry.runtime.status) &&
        now - entry.runtime.lastActivityAt >= this.idleReleaseMs,
    );
    for (const [sessionId, entry] of candidates) {
      await this.withLock(sessionId, async () => {
        const current = this.runtimes.get(sessionId);
        if (current !== entry) return;
        if (!this.isReleasableStatus(current.runtime.status)) return;
        if (now - current.runtime.lastActivityAt < this.idleReleaseMs) return;
        await this.releaseRuntime(sessionId);
      });
    }
  }

  async shutdown(): Promise<void> {
    this.closed = true;
    if (this.sweepTimer !== null) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
    this.clearNoClientTimer();
    const ids = [...this.runtimes.keys()];
    await Promise.all(ids.map((sessionId) => this.releaseRuntime(sessionId)));
  }

  private createRuntime(input: CreateRuntimeInput): SessionRuntime {
    const callbacks: RuntimeCallbacks = {
      onState: (state) => {
        this.emitRuntimeState(input.sessionId, state);
      },
      onUserMessage: (item) => {
        this.emit({ type: 'user_message', sessionId: input.sessionId, item });
      },
      onAssistant: (item) => {
        this.emit({ type: 'assistant_message', sessionId: input.sessionId, item });
      },
      onStreamDelta: (delta) => {
        this.emit({
          type: 'stream_delta',
          sessionId: input.sessionId,
          messageId: delta.messageId,
          blockIndex: delta.blockIndex,
          blockType: delta.blockType,
          text: delta.text,
        });
      },
      onToolResult: (item) => {
        this.emit({ type: 'tool_result', sessionId: input.sessionId, item });
      },
      onResult: (item) => {
        this.emit({ type: 'result', sessionId: input.sessionId, item });
      },
      onError: (message) => {
        this.emit({
          type: 'error',
          sessionId: input.sessionId,
          message,
          code: 'runtime_error',
        });
      },
      onCommands: (commands) => {
        this.commandsBySession.set(input.sessionId, commands);
        this.commandsByCwd.set(cwdCacheKey(input.cwd), commands);
        this.emit({ type: 'commands_updated', sessionId: input.sessionId, commands });
      },
      onSystemNote: (item) => {
        this.emit({ type: 'system_note', sessionId: input.sessionId, item });
      },
      onConversationReset: (newConversationId) => {
        this.conversationAliases.set(input.sessionId, newConversationId);
        this.emit({
          type: 'conversation_reset',
          sessionId: input.sessionId,
          newConversationId,
        });
      },
    };

    const options: SessionRuntimeOptions = {
      sessionId: input.sessionId,
      cwd: input.cwd,
      permissionMode: input.permissionMode,
      sdk: this.deps.sdk,
      permissions: this.deps.permissions,
      callbacks,
      now: this.now,
    };
    if (input.resume !== undefined) options.resume = input.resume;
    if (input.model !== undefined) options.model = input.model;

    const runtime = new SessionRuntime(options);
    const entry: RuntimeEntry = { runtime };
    if (input.titleHint !== undefined) entry.titleHint = input.titleHint;
    this.runtimes.set(input.sessionId, entry);
    return runtime;
  }

  private buildLite(sessionId: string, entry: RuntimeEntry): RuntimeSessionLite {
    const runtime = entry.runtime;
    const lite: RuntimeSessionLite = {
      sessionId,
      cwd: runtime.cwd,
      status: runtime.status,
      // 出错但查询已结束的运行时报告 runtimeActive:false，与会话头/交接 UI 的判定一致。
      runtimeActive: runtime.runtimeActive,
      permissionMode: runtime.permissionMode,
      queuedCount: runtime.queuedCount,
      lastActivityAt: runtime.lastActivityAt,
    };
    if (runtime.model !== undefined) lite.model = runtime.model;
    if (entry.titleHint !== undefined) lite.titleHint = entry.titleHint;
    return lite;
  }

  private emitRuntimeState(sessionId: string, state: RuntimeState): void {
    const event: Extract<ServerEvent, { type: 'session_state' }> = {
      type: 'session_state',
      sessionId,
      status: state.status,
      permissionMode: state.permissionMode,
      runtimeActive: state.runtimeActive,
      queuedCount: state.queuedCount,
    };
    if (state.model !== undefined) event.model = state.model;
    this.emit(event);
  }

  private emitInactiveState(sessionId: string): void {
    const prefs = this.deps.state.getPreferences(sessionId);
    const status: SessionStatus = this.deps.state.isWebSession(sessionId) ? 'idle' : 'external';
    const event: Extract<ServerEvent, { type: 'session_state' }> = {
      type: 'session_state',
      sessionId,
      status,
      permissionMode: prefs?.permissionMode ?? 'default',
      runtimeActive: false,
      queuedCount: 0,
    };
    const model = nonEmptyString(prefs?.model);
    if (model !== undefined) event.model = model;
    this.emit(event);
  }

  private async sendToRuntime(
    sessionId: string,
    runtime: SessionRuntime,
    text: string,
    clientMessageId: string,
  ): Promise<void> {
    try {
      await runtime.sendPrompt(text, clientMessageId);
    } catch (error) {
      this.emitSdkError(sessionId, error);
    }
  }

  private async releaseRuntime(sessionId: string): Promise<void> {
    const entry = this.runtimes.get(sessionId);
    if (entry === undefined) return;
    const runtime = entry.runtime;
    try {
      await runtime.release();
    } catch {
      // Release failures must not prevent clearing the runtime entry.
    }
    if (this.runtimes.get(sessionId) !== entry) {
      return;
    }

    const isWeb = this.deps.state.isWebSession(sessionId);
    const prefs = this.deps.state.getPreferences(sessionId);
    const status: SessionStatus = isWeb ? 'idle' : 'external';
    const event: Extract<ServerEvent, { type: 'session_state' }> = {
      type: 'session_state',
      sessionId,
      status,
      permissionMode: prefs?.permissionMode ?? 'default',
      runtimeActive: false,
      queuedCount: 0,
    };
    const model = nonEmptyString(prefs?.model);
    if (model !== undefined) event.model = model;
    this.emit(event);
    this.runtimes.delete(sessionId);
  }

  private async enforceWarmLimit(): Promise<void> {
    while (this.runtimes.size > this.warmLimit) {
      let victimId: string | null = null;
      let victimActivity = Number.POSITIVE_INFINITY;
      for (const [sessionId, entry] of this.runtimes) {
        // 只跳过有活动回合的状态；出错（回合已结束）的运行时同样可被淘汰。
        if (entry.runtime.status === 'running' || entry.runtime.status === 'waiting_permission') {
          continue;
        }
        const activity = entry.runtime.lastActivityAt;
        if (victimId === null || activity < victimActivity) {
          victimId = sessionId;
          victimActivity = activity;
        }
      }
      if (victimId === null) return;
      const targetId = victimId;
      await this.withLock(targetId, async () => {
        const current = this.runtimes.get(targetId);
        if (
          current === undefined ||
          current.runtime.status === 'running' ||
          current.runtime.status === 'waiting_permission'
        ) {
          return;
        }
        await this.releaseRuntime(targetId);
      });
    }
  }

  private emitSdkError(sessionId: string, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    this.emit({
      type: 'error',
      sessionId,
      message,
      code: 'runtime_error',
    });
  }

  private emit(event: ServerEvent): void {
    try {
      this.deps.emit(event);
    } catch {
      // Listener failures must not break runtime management.
    }
  }

  private clearNoClientTimer(): void {
    if (this.noClientTimer !== null) {
      clearTimeout(this.noClientTimer);
      this.noClientTimer = null;
    }
  }

  private async withLock<T>(sessionId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(sessionId) ?? Promise.resolve();
    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    const tail = previous.then(() => gate);
    this.locks.set(sessionId, tail);
    await previous;
    try {
      return await task();
    } finally {
      releaseGate();
      if (this.locks.get(sessionId) === tail) {
        this.locks.delete(sessionId);
      }
    }
  }
}
