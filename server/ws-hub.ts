import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  PERMISSION_MODES,
  type BootstrapPayload,
  type ClientMessage,
  type PermissionDecision,
  type PermissionMode,
  type ServerEvent,
} from '../shared/types';
import type { PermissionBroker } from './permissions';
import type { RuntimeManager } from './runtime/manager';
import type { SessionCatalog } from './session-catalog';

export interface WsHubDeps {
  catalog: SessionCatalog;
  manager: RuntimeManager;
  permissions: PermissionBroker;
  buildBootstrap: (params: {
    scope: 'default' | 'all';
    includeArchived: boolean;
  }) => Promise<BootstrapPayload>;
}

interface ClientRecord {
  id: string;
  send: (event: ServerEvent) => void;
  scope: 'default' | 'all';
  includeArchived: boolean;
  subscribedSessionId: string | null;
}

type ErrorCode = 'handoff_blocked' | 'runtime_error' | 'unknown_session' | 'bad_request';

const BAD_REQUEST_MESSAGE = '请求格式无效。';
const UNKNOWN_SESSION_MESSAGE = '未知会话。';
const HANDOFF_BLOCKED_MESSAGE = '会话正在运行或等待审批，先在网页处理后再交接。';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PERMISSION_MODE_SET: ReadonlySet<string> = new Set(PERMISSION_MODES);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isPermissionMode(value: unknown): value is PermissionMode {
  return typeof value === 'string' && PERMISSION_MODE_SET.has(value);
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

function isPermissionDecision(value: unknown): value is PermissionDecision {
  if (!isRecord(value)) {
    return false;
  }
  if (value.decision === 'allow' || value.decision === 'allow_session') {
    return true;
  }
  if (value.decision === 'deny') {
    return value.message === undefined || typeof value.message === 'string';
  }
  return false;
}

function isAnswersRecord(value: unknown): value is Record<string, string> {
  if (!isRecord(value)) {
    return false;
  }
  return Object.values(value).every((answer) => typeof answer === 'string');
}

function sessionIdOf(value: unknown): string | undefined {
  return isRecord(value) && typeof value.sessionId === 'string' ? value.sessionId : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function isExistingDirectory(cwd: string): Promise<boolean> {
  if (!path.isAbsolute(cwd)) {
    return false;
  }
  try {
    const stat = await fs.stat(cwd);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

interface CreateSessionInput {
  sessionId: string;
  cwd: string;
  prompt: string;
  clientMessageId: string;
  model?: string;
  permissionMode?: PermissionMode;
}

export class WsHub {
  private readonly deps: WsHubDeps;
  private readonly clients = new Map<string, ClientRecord>();

  constructor(deps: WsHubDeps) {
    this.deps = deps;
  }

  async addClient(send: (event: ServerEvent) => void): Promise<string> {
    const id = randomUUID();
    const client: ClientRecord = {
      id,
      send,
      scope: 'default',
      includeArchived: false,
      subscribedSessionId: null,
    };
    this.clients.set(id, client);
    this.deps.manager.setClientCount(this.clients.size);
    try {
      const payload = await this.deps.buildBootstrap({ scope: 'default', includeArchived: false });
      this.sendTo(id, { type: 'bootstrap', payload });
    } catch (error) {
      this.sendError(client, 'runtime_error', errorMessage(error));
    }
    return id;
  }

  removeClient(clientId: string): void {
    if (!this.clients.delete(clientId)) {
      return;
    }
    this.deps.manager.setClientCount(this.clients.size);
  }

  sendTo(clientId: string, event: ServerEvent): void {
    const client = this.clients.get(clientId);
    if (client === undefined) {
      return;
    }
    try {
      client.send(event);
    } catch {
      // A broken socket must not break broadcasts or later deliveries.
    }
  }

  broadcast(event: ServerEvent): void {
    for (const clientId of [...this.clients.keys()]) {
      this.sendTo(clientId, event);
    }
  }

  broadcastSessions(): void {
    for (const client of this.clients.values()) {
      this.sendTo(client.id, this.sessionsUpdatedEvent(client));
    }
  }

  getClientCount(): number {
    return this.clients.size;
  }

  async handleMessage(clientId: string, message: ClientMessage): Promise<void> {
    const client = this.clients.get(clientId);
    if (client === undefined) {
      return;
    }
    const raw: unknown = message;
    try {
      await this.dispatch(client, raw);
    } catch (error) {
      // App-level failures become targeted errors; sockets stay open.
      this.sendError(client, 'runtime_error', errorMessage(error), sessionIdOf(raw));
    }
  }

  private async dispatch(client: ClientRecord, raw: unknown): Promise<void> {
    if (!isRecord(raw) || typeof raw.type !== 'string') {
      this.sendBadRequest(client);
      return;
    }

    switch (raw.type) {
      case 'subscribe': {
        if (!isNonEmptyString(raw.sessionId)) {
          this.sendBadRequest(client);
          return;
        }
        this.handleSubscribe(client, raw.sessionId);
        return;
      }
      case 'prompt': {
        if (
          !isNonEmptyString(raw.sessionId) ||
          !isNonEmptyString(raw.text) ||
          !isNonEmptyString(raw.clientMessageId)
        ) {
          this.sendBadRequest(client);
          return;
        }
        await this.handlePrompt(client, raw.sessionId, raw.text, raw.clientMessageId);
        return;
      }
      case 'create_session': {
        const sessionId = raw.sessionId;
        const cwd = raw.cwd;
        const prompt = raw.prompt;
        const clientMessageId = raw.clientMessageId;
        if (
          !isUuid(sessionId) ||
          !isNonEmptyString(cwd) ||
          !isNonEmptyString(prompt) ||
          !isNonEmptyString(clientMessageId)
        ) {
          this.sendBadRequest(client);
          return;
        }
        const model = raw.model;
        if (model !== undefined && typeof model !== 'string') {
          this.sendBadRequest(client);
          return;
        }
        const permissionMode = raw.permissionMode;
        if (permissionMode !== undefined && !isPermissionMode(permissionMode)) {
          this.sendBadRequest(client);
          return;
        }
        if (!(await isExistingDirectory(cwd))) {
          this.sendBadRequest(client);
          return;
        }
        const input: CreateSessionInput = { sessionId, cwd, prompt, clientMessageId };
        if (model !== undefined) {
          input.model = model;
        }
        if (permissionMode !== undefined) {
          input.permissionMode = permissionMode;
        }
        await this.handleCreateSession(client, input);
        return;
      }
      case 'interrupt': {
        if (!isNonEmptyString(raw.sessionId)) {
          this.sendBadRequest(client);
          return;
        }
        await this.handleInterrupt(raw.sessionId);
        return;
      }
      case 'release_session': {
        if (!isNonEmptyString(raw.sessionId)) {
          this.sendBadRequest(client);
          return;
        }
        await this.handleReleaseSession(client, raw.sessionId);
        return;
      }
      case 'permission_response': {
        const sessionId = raw.sessionId;
        const requestId = raw.requestId;
        if (!isNonEmptyString(sessionId) || !isNonEmptyString(requestId)) {
          this.sendBadRequest(client);
          return;
        }
        if (!isPermissionDecision(raw.decision)) {
          this.sendBadRequest(client);
          return;
        }
        // Unknown or late responses are ignored: another client may have won.
        this.deps.permissions.resolvePermission({ sessionId, requestId, decision: raw.decision });
        return;
      }
      case 'question_answer': {
        const sessionId = raw.sessionId;
        const requestId = raw.requestId;
        if (!isNonEmptyString(sessionId) || !isNonEmptyString(requestId)) {
          this.sendBadRequest(client);
          return;
        }
        if (!isAnswersRecord(raw.answers)) {
          this.sendBadRequest(client);
          return;
        }
        this.deps.permissions.resolveQuestion({ sessionId, requestId, answers: raw.answers });
        return;
      }
      case 'set_model': {
        if (!isNonEmptyString(raw.sessionId)) {
          this.sendBadRequest(client);
          return;
        }
        const model = raw.model;
        if (model !== null && typeof model !== 'string') {
          this.sendBadRequest(client);
          return;
        }
        await this.deps.manager.setModel(raw.sessionId, model);
        return;
      }
      case 'set_permission_mode': {
        if (!isNonEmptyString(raw.sessionId) || !isPermissionMode(raw.mode)) {
          this.sendBadRequest(client);
          return;
        }
        await this.deps.manager.setPermissionMode(raw.sessionId, raw.mode);
        return;
      }
      case 'refresh_sessions': {
        const scope = raw.scope;
        if (scope !== 'default' && scope !== 'all') {
          this.sendBadRequest(client);
          return;
        }
        if (typeof raw.includeArchived !== 'boolean') {
          this.sendBadRequest(client);
          return;
        }
        await this.handleRefreshSessions(client, scope, raw.includeArchived);
        return;
      }
      default:
        this.sendBadRequest(client);
    }
  }

  private handleSubscribe(client: ClientRecord, sessionId: string): void {
    client.subscribedSessionId = sessionId;
    const info = this.deps.manager.getInfo(sessionId);
    if (info !== null) {
      const event: Extract<ServerEvent, { type: 'session_state' }> = {
        type: 'session_state',
        sessionId,
        status: info.status,
        permissionMode: info.permissionMode,
        runtimeActive: info.runtimeActive,
        queuedCount: info.queuedCount,
      };
      if (info.model !== undefined) {
        event.model = info.model;
      }
      this.sendTo(client.id, event);
    }
    for (const request of this.deps.permissions.getPendingPermissions()) {
      if (request.sessionId === sessionId) {
        this.sendTo(client.id, { type: 'permission_request', sessionId, request });
      }
    }
    for (const request of this.deps.permissions.getPendingQuestions()) {
      if (request.sessionId === sessionId) {
        this.sendTo(client.id, { type: 'question_request', sessionId, request });
      }
    }
    const summary = this.deps.catalog.findSession(sessionId);
    const cwd = info?.cwd ?? summary?.cwd;
    const commands =
      this.deps.manager.getCommands(sessionId) ??
      (cwd !== undefined && cwd.length > 0
        ? this.deps.manager.getCommandsForCwd(cwd)
        : undefined);
    if (commands !== undefined) {
      this.sendTo(client.id, { type: 'commands_updated', sessionId, commands });
    }
  }

  private async handlePrompt(
    client: ClientRecord,
    sessionId: string,
    text: string,
    clientMessageId: string,
  ): Promise<void> {
    const summary = this.deps.catalog.findSession(sessionId);
    const runtime = this.deps.manager.getInfo(sessionId);
    const cwd = summary?.cwd ?? runtime?.cwd;
    if (cwd === undefined || cwd.length === 0) {
      this.sendError(client, 'unknown_session', UNKNOWN_SESSION_MESSAGE, sessionId);
      return;
    }
    await this.deps.manager.sendPrompt({ sessionId, cwd, text, clientMessageId });
    await this.deps.catalog.refresh();
    this.broadcastSessions();
  }

  private async handleCreateSession(
    client: ClientRecord,
    input: CreateSessionInput,
  ): Promise<void> {
    if (
      this.deps.manager.getInfo(input.sessionId) !== null ||
      this.deps.catalog.findSession(input.sessionId) !== undefined
    ) {
      this.sendBadRequest(client);
      return;
    }
    try {
      await this.deps.manager.createSession(input);
    } catch {
      this.sendBadRequest(client);
      return;
    }
    await this.deps.catalog.refresh();
    this.broadcastSessions();
  }

  private async handleInterrupt(sessionId: string): Promise<void> {
    if (this.deps.manager.getInfo(sessionId) === null) {
      return;
    }
    await this.deps.manager.interrupt(sessionId);
  }

  private async handleReleaseSession(client: ClientRecord, sessionId: string): Promise<void> {
    if (this.deps.manager.getInfo(sessionId) === null) {
      return;
    }
    const result = await this.deps.manager.releaseForHandoff(sessionId);
    if (!result.ok && result.reason === 'busy') {
      this.sendError(client, 'handoff_blocked', HANDOFF_BLOCKED_MESSAGE, sessionId);
    }
  }

  private async handleRefreshSessions(
    client: ClientRecord,
    scope: 'default' | 'all',
    includeArchived: boolean,
  ): Promise<void> {
    client.scope = scope;
    client.includeArchived = includeArchived;
    await this.deps.catalog.refresh();
    this.sendTo(client.id, this.sessionsUpdatedEvent(client));
  }

  private sessionsUpdatedEvent(
    client: ClientRecord,
  ): Extract<ServerEvent, { type: 'sessions_updated' }> {
    const query = { scope: client.scope, includeArchived: client.includeArchived };
    return {
      type: 'sessions_updated',
      sessions: this.deps.catalog.getSessions(query),
      projects: this.deps.catalog.getProjects(query),
    };
  }

  private sendBadRequest(client: ClientRecord): void {
    this.sendError(client, 'bad_request', BAD_REQUEST_MESSAGE);
  }

  private sendError(
    client: ClientRecord,
    code: ErrorCode,
    message: string,
    sessionId?: string,
  ): void {
    const event: Extract<ServerEvent, { type: 'error' }> = { type: 'error', message, code };
    if (sessionId !== undefined) {
      event.sessionId = sessionId;
    }
    this.sendTo(client.id, event);
  }
}
