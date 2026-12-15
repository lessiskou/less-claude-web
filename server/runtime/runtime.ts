import type {
  PermissionResult,
  PermissionUpdate,
  SDKAssistantMessage,
  SDKCommandsChangedMessage,
  SDKCompactBoundaryMessage,
  SDKConversationResetMessage,
  SDKInformationalMessage,
  SDKLocalCommandOutputMessage,
  SDKMessage,
  SDKPartialAssistantMessage,
  SDKResultMessage,
  SDKSystemMessage,
  SDKUserMessage,
  SlashCommand,
} from '@anthropic-ai/claude-agent-sdk';
import type {
  AssistantItem,
  ManagedStatus,
  PermissionMode,
  SlashCommandInfo,
  SystemNoteItem,
  ToolResultItem,
  TurnResultItem,
  UserItem,
} from '../../shared/types';
import type {
  CanUseToolAsk,
  CanUseToolHandler,
  RuntimeQueryHandle,
  RuntimeQueryOptions,
  SdkAdapter,
} from '../sdk/adapter';
import {
  mapSlashCommands,
  mapStreamEvent,
  normalizeAssistantMessage,
  normalizeToolResults,
  normalizeTurnResult,
} from '../sdk/mapping';
import { AsyncPromptQueue } from './prompt-queue';

export interface ToolPermissionParams {
  sessionId: string;
  toolName: string;
  input: Record<string, unknown>;
  requestId: string;
  toolUseId: string;
  signal: AbortSignal;
  suggestions?: PermissionUpdate[];
  blockedPath?: string;
  decisionReason?: string;
  title?: string;
  displayName?: string;
  description?: string;
  defaultToNo?: boolean;
}

export interface PermissionsPort {
  handleToolPermission(params: ToolPermissionParams): Promise<PermissionResult | null>;
  cancelForSession(sessionId: string): void;
}

export interface RuntimeState {
  status: ManagedStatus;
  model?: string;
  permissionMode: PermissionMode;
  queuedCount: number;
  runtimeActive: boolean;
}

export interface RuntimeCallbacks {
  onState(state: RuntimeState): void;
  onUserMessage(item: UserItem): void;
  onAssistant(item: AssistantItem): void;
  onStreamDelta(delta: {
    messageId: string;
    blockIndex: number;
    blockType: 'text' | 'thinking';
    text: string;
  }): void;
  onToolResult(item: ToolResultItem): void;
  onResult(item: TurnResultItem): void;
  onError(message: string, retryable: boolean): void;
  onCommands(commands: SlashCommandInfo[]): void;
  onSystemNote(item: SystemNoteItem): void;
  onConversationReset(newConversationId: string): void;
}

export interface SessionRuntimeOptions {
  sessionId: string;
  cwd: string;
  resume?: string;
  model?: string;
  permissionMode: PermissionMode;
  sdk: Pick<SdkAdapter, 'startQuery'>;
  permissions: PermissionsPort;
  callbacks: RuntimeCallbacks;
  now?: () => number;
}

interface QueuedPrompt {
  text: string;
  clientMessageId: string;
}

const RELEASE_TIMEOUT_MS = 5000;
const UNEXPECTED_END_MESSAGE = 'SDK 会话进程意外结束';
const START_FAILURE_HINT =
  '。请检查本地代理与 ~/.claude/settings.json，并运行 claude -p "hi" 自检。';

function buildPromptMessage(text: string, clientMessageId: string): SDKUserMessage {
  return {
    type: 'user',
    uuid: clientMessageId as SDKUserMessage['uuid'],
    message: { role: 'user', content: text },
    parent_tool_use_id: null,
  };
}

function isSubagentMessage(msg: { parent_tool_use_id: string | null }): boolean {
  return msg.parent_tool_use_id !== null && msg.parent_tool_use_id !== undefined;
}

export class SessionRuntime {
  readonly sessionId: string;
  readonly cwd: string;

  private readonly resume: string | undefined;
  private readonly sdk: Pick<SdkAdapter, 'startQuery'>;
  private readonly permissions: PermissionsPort;
  private readonly callbacks: RuntimeCallbacks;
  private readonly now: () => number;
  private readonly inputQueue = new AsyncPromptQueue<SDKUserMessage>();
  private readonly abortController = new AbortController();
  private readonly pending: QueuedPrompt[] = [];

  private statusValue: ManagedStatus = 'idle';
  private modelValue: string | undefined;
  private permissionModeValue: PermissionMode;
  private runtimeActiveValue = false;
  private lastActivityAtValue: number;
  private startPromise: Promise<void> | null = null;
  private query: RuntimeQueryHandle | null = null;
  private iteratorTask: Promise<void> | null = null;
  private releasePromise: Promise<void> | null = null;
  private released = false;
  private iteratorEnded = false;
  private turnRunning = false;
  private interruptRequested = false;
  private suppressNextResult = false;
  private pendingPermissionCount = 0;
  private currentMessageId: string | undefined;
  private expectedSessionId: string;
  private terminalCommandNames: ReadonlySet<string> = new Set();
  private rawCommands: SlashCommand[] | null = null;
  private systemNoteSeq = 0;

  constructor(options: SessionRuntimeOptions) {
    this.sessionId = options.sessionId;
    this.cwd = options.cwd;
    this.resume = options.resume;
    this.modelValue = options.model;
    this.permissionModeValue = options.permissionMode;
    this.sdk = options.sdk;
    this.permissions = options.permissions;
    this.callbacks = options.callbacks;
    this.now = options.now ?? (() => Date.now());
    this.lastActivityAtValue = this.now();
    this.expectedSessionId = options.resume ?? options.sessionId;
  }

  get status(): ManagedStatus {
    return this.statusValue;
  }

  get model(): string | undefined {
    return this.modelValue;
  }

  get permissionMode(): PermissionMode {
    return this.permissionModeValue;
  }

  get queuedCount(): number {
    return this.pending.length;
  }

  get runtimeActive(): boolean {
    return this.runtimeActiveValue;
  }

  get lastActivityAt(): number {
    return this.lastActivityAtValue;
  }

  async sendPrompt(text: string, clientMessageId: string): Promise<{ queued: boolean }> {
    if (this.released) {
      return { queued: false };
    }
    this.touch();
    this.invoke(() => this.callbacks.onUserMessage({ kind: 'user', id: clientMessageId, text }));

    if (this.statusValue === 'running' || this.statusValue === 'waiting_permission') {
      this.pending.push({ text, clientMessageId });
      this.emitState();
      return { queued: true };
    }

    if (this.startPromise === null && this.query === null && !this.iteratorEnded) {
      this.statusValue = 'running';
      this.turnRunning = true;
      this.touch();
      this.startPromise = this.performStart({ text, clientMessageId });
      await this.startPromise;
      return { queued: false };
    }

    if (this.query === null || this.iteratorEnded) {
      return { queued: false };
    }

    try {
      this.inputQueue.push(buildPromptMessage(text, clientMessageId));
    } catch {
      return { queued: false };
    }
    this.turnRunning = true;
    this.statusValue = 'running';
    this.emitState();
    return { queued: false };
  }

  async interrupt(): Promise<void> {
    this.touch();
    const hadPending = this.pending.length > 0;
    this.pending.length = 0;
    if (hadPending) {
      this.emitState();
    }
    this.permissions.cancelForSession(this.sessionId);

    const handle = this.query;
    const hasActiveTurn =
      this.turnRunning ||
      this.statusValue === 'running' ||
      this.statusValue === 'waiting_permission';
    if (handle === null || !hasActiveTurn) {
      return;
    }

    this.interruptRequested = true;
    try {
      await handle.interrupt();
    } catch {
      this.interruptRequested = false;
      this.suppressNextResult = true;
      this.turnRunning = false;
      this.statusValue = 'idle';
      this.invoke(() => this.callbacks.onResult(this.createInterruptedResult()));
      this.emitState();
    }
  }

  async release(): Promise<void> {
    if (this.releasePromise === null) {
      this.releasePromise = this.doRelease();
    }
    return this.releasePromise;
  }

  async setModel(model: string | null): Promise<void> {
    const next = model === null ? undefined : model;
    const handle = this.query;
    if (handle !== null && this.runtimeActiveValue) {
      await handle.setModel(next);
    }
    this.modelValue = next;
    this.emitState();
  }

  async setPermissionMode(mode: PermissionMode): Promise<void> {
    const handle = this.query;
    if (handle !== null && this.runtimeActiveValue) {
      await handle.setPermissionMode(mode);
    }
    this.permissionModeValue = mode;
    this.emitState();
  }

  private buildQueryOptions(): RuntimeQueryOptions {
    const options: RuntimeQueryOptions = {
      cwd: this.cwd,
      permissionMode: this.permissionModeValue,
      canUseTool: this.handleCanUseTool,
      abortController: this.abortController,
    };
    if (this.resume !== undefined) {
      options.resume = this.resume;
    } else {
      options.sessionId = this.sessionId;
    }
    if (this.modelValue !== undefined) {
      options.model = this.modelValue;
    }
    return options;
  }

  private async performStart(first: QueuedPrompt): Promise<void> {
    try {
      const handle = this.sdk.startQuery({
        prompt: this.inputQueue,
        options: this.buildQueryOptions(),
      });
      this.query = handle;
      this.runtimeActiveValue = true;
      this.inputQueue.push(buildPromptMessage(first.text, first.clientMessageId));
      this.emitState();
      this.loadSupportedCommands(handle);
      this.iteratorTask = this.consumeIterator(handle);
    } catch (error) {
      this.handleStartFailure(error);
    }
  }

  private handleStartFailure(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    this.statusValue = 'error';
    this.turnRunning = false;
    this.runtimeActiveValue = false;
    this.iteratorEnded = true;
    this.pending.length = 0;
    this.inputQueue.close();
    this.permissions.cancelForSession(this.sessionId);
    this.invoke(() =>
      this.callbacks.onError(`无法启动 SDK 会话：${message}${START_FAILURE_HINT}`, true),
    );
    this.emitState();
  }

  private async doRelease(): Promise<void> {
    this.released = true;
    this.pending.length = 0;
    this.inputQueue.close();
    await this.waitForIterator(RELEASE_TIMEOUT_MS);
    this.abortController.abort();
    this.runtimeActiveValue = false;
    this.turnRunning = false;
    this.statusValue = 'idle';
  }

  private async waitForIterator(timeoutMs: number): Promise<void> {
    const task = this.iteratorTask;
    if (task === null) {
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        task,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
        }),
      ]);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }

  private async consumeIterator(handle: RuntimeQueryHandle): Promise<void> {
    try {
      for await (const message of handle) {
        this.handleMessage(message);
      }
    } catch {
      // A thrown iterator error is handled like an unexpected end below.
    } finally {
      this.iteratorEnded = true;
      this.runtimeActiveValue = false;
      this.turnRunning = false;
      if (!this.released) {
        this.statusValue = 'error';
        this.pending.length = 0;
        this.permissions.cancelForSession(this.sessionId);
        this.invoke(() => this.callbacks.onError(UNEXPECTED_END_MESSAGE, true));
        this.emitState();
      } else {
        this.statusValue = 'idle';
      }
    }
  }

  private loadSupportedCommands(handle: RuntimeQueryHandle): void {
    if (typeof handle.supportedCommands !== 'function') {
      return;
    }
    let probe: Promise<SlashCommand[]>;
    try {
      probe = Promise.resolve(handle.supportedCommands());
    } catch {
      return;
    }
    void probe
      .then((raw) => {
        if (this.released) {
          return;
        }
        this.rawCommands = Array.isArray(raw) ? raw : [];
        this.emitMappedCommands();
      })
      .catch(() => {
        // supportedCommands failure is non-fatal; init fallback may still supply names.
      });
  }

  private emitMappedCommands(): void {
    if (this.rawCommands === null) {
      return;
    }
    const commands = mapSlashCommands(this.rawCommands, this.terminalCommandNames);
    this.invoke(() => this.callbacks.onCommands(commands));
  }

  private handleMessage(message: SDKMessage): void {
    switch (message.type) {
      case 'system':
        this.handleSystemMessage(message);
        return;
      case 'conversation_reset':
        this.handleConversationReset(message as SDKConversationResetMessage);
        return;
      case 'assistant':
        this.handleAssistant(message);
        return;
      case 'user':
        this.handleUser(message);
        return;
      case 'result':
        this.handleResult(message);
        return;
      case 'stream_event':
        this.handleStreamEvent(message);
        return;
      default:
        return;
    }
  }

  private handleSystemMessage(message: SDKMessage): void {
    const subtype = (message as { subtype?: string }).subtype;
    switch (subtype) {
      case 'init':
        this.handleInit(message as SDKSystemMessage);
        return;
      case 'commands_changed':
        this.handleCommandsChanged(message as unknown as SDKCommandsChangedMessage);
        return;
      case 'local_command_output':
        this.handleLocalCommandOutput(message as unknown as SDKLocalCommandOutputMessage);
        return;
      case 'informational':
        this.handleInformational(message as unknown as SDKInformationalMessage);
        return;
      case 'compact_boundary':
        this.handleCompactBoundary(message as unknown as SDKCompactBoundaryMessage);
        return;
      default:
        return;
    }
  }

  private handleCommandsChanged(message: SDKCommandsChangedMessage): void {
    this.rawCommands = Array.isArray(message.commands) ? message.commands : [];
    this.emitMappedCommands();
  }

  private handleLocalCommandOutput(message: SDKLocalCommandOutputMessage): void {
    const item: SystemNoteItem = {
      kind: 'system',
      id: this.systemNoteId(message.uuid),
      text: typeof message.content === 'string' ? message.content : '',
      level: 'info',
    };
    this.invoke(() => this.callbacks.onSystemNote(item));
  }

  private handleInformational(message: SDKInformationalMessage): void {
    const item: SystemNoteItem = {
      kind: 'system',
      id: this.systemNoteId(message.uuid),
      text: typeof message.content === 'string' ? message.content : '',
      level: message.level === 'warning' ? 'warning' : 'info',
    };
    this.invoke(() => this.callbacks.onSystemNote(item));
  }

  private handleCompactBoundary(message: SDKCompactBoundaryMessage): void {
    const item: SystemNoteItem = {
      kind: 'system',
      id: this.systemNoteId(message.uuid),
      text: '上下文已压缩',
      level: 'info',
    };
    this.invoke(() => this.callbacks.onSystemNote(item));
  }

  private handleConversationReset(message: SDKConversationResetMessage): void {
    const newId = message.new_conversation_id;
    if (typeof newId !== 'string' || newId.length === 0) {
      return;
    }
    this.expectedSessionId = newId;
    this.invoke(() => this.callbacks.onConversationReset(newId));
  }

  private systemNoteId(uuid: unknown): string {
    if (typeof uuid === 'string' && uuid.length > 0) {
      return uuid;
    }
    this.systemNoteSeq += 1;
    return `system_note:${this.sessionId}:${this.systemNoteSeq}`;
  }

  private handleInit(init: SDKSystemMessage): void {
    this.modelValue = init.model;
    this.permissionModeValue = init.permissionMode;
    const terminal = Array.isArray(init.terminal_slash_commands)
      ? init.terminal_slash_commands.filter((name): name is string => typeof name === 'string')
      : [];
    this.terminalCommandNames = new Set(terminal);
    if (init.session_id !== this.expectedSessionId) {
      this.statusValue = 'error';
      this.invoke(() =>
        this.callbacks.onError(
          `SDK 会话 ID 不匹配：期望 ${this.expectedSessionId}，实际 ${init.session_id}。`,
          true,
        ),
      );
    }
    if (this.rawCommands !== null) {
      this.emitMappedCommands();
    } else if (Array.isArray(init.slash_commands) && init.slash_commands.length > 0) {
      const fallback: SlashCommandInfo[] = init.slash_commands
        .filter(
          (name): name is string =>
            typeof name === 'string' && !this.terminalCommandNames.has(name),
        )
        .map((name) => ({ name, description: '' }));
      this.invoke(() => this.callbacks.onCommands(fallback));
    }
    this.emitState();
  }

  private handleAssistant(message: SDKAssistantMessage): void {
    if (isSubagentMessage(message)) {
      return;
    }
    if (message.error !== undefined) {
      const errorCode: string = message.error;
      this.invoke(() => this.callbacks.onError(errorCode, true));
    }
    const item = normalizeAssistantMessage(message);
    this.invoke(() => this.callbacks.onAssistant(item));
  }

  private handleUser(message: SDKUserMessage): void {
    if (isSubagentMessage(message)) {
      return;
    }
    for (const item of normalizeToolResults(message)) {
      this.invoke(() => this.callbacks.onToolResult(item));
    }
  }

  private handleStreamEvent(message: SDKPartialAssistantMessage): void {
    if (isSubagentMessage(message)) {
      return;
    }
    const mapped = mapStreamEvent(message, this.currentMessageId);
    if (mapped.messageId !== null) {
      this.currentMessageId = mapped.messageId;
    }
    const messageId = mapped.messageId ?? this.currentMessageId ?? message.uuid ?? '';
    for (const delta of mapped.deltas) {
      this.invoke(() =>
        this.callbacks.onStreamDelta({
          messageId,
          blockIndex: delta.blockIndex,
          blockType: delta.blockType,
          text: delta.text,
        }),
      );
    }
  }

  private handleResult(message: SDKResultMessage): void {
    this.touch();
    if (this.suppressNextResult) {
      this.suppressNextResult = false;
      return;
    }
    const interrupted = this.interruptRequested;
    this.interruptRequested = false;
    const item = normalizeTurnResult(message, interrupted);
    this.turnRunning = false;
    this.invoke(() => this.callbacks.onResult(item));

    if (item.subtype === 'success' || item.subtype === 'interrupted') {
      this.statusValue = 'idle';
      this.emitState();
      this.deliverNextQueued();
      return;
    }

    this.pending.length = 0;
    this.statusValue = 'error';
    const joinedErrors = item.errors?.join('\n');
    const errorMessage =
      joinedErrors !== undefined && joinedErrors.length > 0 ? joinedErrors : '回合执行失败';
    this.invoke(() => this.callbacks.onError(errorMessage, true));
    this.emitState();
  }

  private deliverNextQueued(): void {
    if (this.released || this.iteratorEnded) {
      return;
    }
    if (this.statusValue !== 'idle' || this.pending.length === 0) {
      return;
    }
    const next = this.pending.shift();
    if (next === undefined) {
      return;
    }
    try {
      this.inputQueue.push(buildPromptMessage(next.text, next.clientMessageId));
    } catch {
      return;
    }
    this.turnRunning = true;
    this.statusValue = 'running';
    this.emitState();
  }

  private readonly handleCanUseTool: CanUseToolHandler = async (
    toolName: string,
    input: Record<string, unknown>,
    ask: CanUseToolAsk,
  ): Promise<PermissionResult | null> => {
    this.pendingPermissionCount += 1;
    if (this.statusValue !== 'waiting_permission') {
      this.statusValue = 'waiting_permission';
      this.emitState();
    } else {
      this.touch();
    }
    try {
      return await this.permissions.handleToolPermission({
        sessionId: this.sessionId,
        toolName,
        input,
        requestId: ask.requestId,
        toolUseId: ask.toolUseID,
        signal: ask.signal,
        suggestions: ask.suggestions,
        blockedPath: ask.blockedPath,
        decisionReason: ask.decisionReason,
        title: ask.title,
        displayName: ask.displayName,
        description: ask.description,
        defaultToNo: ask.defaultToNo,
      });
    } finally {
      this.pendingPermissionCount = Math.max(0, this.pendingPermissionCount - 1);
      if (
        this.pendingPermissionCount === 0 &&
        this.turnRunning &&
        !this.interruptRequested &&
        this.statusValue === 'waiting_permission'
      ) {
        this.statusValue = 'running';
        this.emitState();
      }
    }
  };

  private createInterruptedResult(): TurnResultItem {
    return {
      kind: 'turn_result',
      id: `interrupted:${this.sessionId}:${this.now()}`,
      subtype: 'interrupted',
      durationMs: 0,
      costUsd: 0,
      numTurns: 0,
    };
  }

  private touch(): void {
    this.lastActivityAtValue = this.now();
  }

  private emitState(): void {
    this.touch();
    const state: RuntimeState = {
      status: this.statusValue,
      permissionMode: this.permissionModeValue,
      queuedCount: this.pending.length,
      runtimeActive: this.runtimeActiveValue,
    };
    if (this.modelValue !== undefined) {
      state.model = this.modelValue;
    }
    this.invoke(() => this.callbacks.onState(state));
  }

  private invoke(callback: () => void): void {
    try {
      callback();
    } catch {
      // Callback failures must never break the runtime state machine or iterator loop.
    }
  }
}
