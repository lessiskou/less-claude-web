import type { PermissionResult, PermissionUpdate } from '@anthropic-ai/claude-agent-sdk';
import type {
  PermissionDecision,
  PermissionOutcome,
  PermissionRequest,
  QuestionRequest,
  ServerEvent,
  ToolCallDetail,
} from '../shared/types';
import type { PermissionsPort, ToolPermissionParams } from './runtime/runtime';
import { deriveToolCallDetail, parseAskUserQuestionInput } from './sdk/mapping';

const ASK_USER_QUESTION_TOOL = 'AskUserQuestion';
const INVALID_QUESTION_MESSAGE = '无法解析问题请求。';
const DEFAULT_DENY_MESSAGE = '用户拒绝了此操作。';

export interface PermissionBrokerDeps {
  emit: (event: ServerEvent) => void;
  now?: () => number;
}

interface PendingEntryBase {
  dto: PermissionRequest | QuestionRequest;
  promise: Promise<PermissionResult | null>;
  resolve: (result: PermissionResult | null) => void;
  suggestions: PermissionUpdate[] | undefined;
  signalCleanup: () => void;
}

interface PendingPermissionEntry extends PendingEntryBase {
  kind: 'permission';
  dto: PermissionRequest;
}

interface PendingQuestionEntry extends PendingEntryBase {
  kind: 'question';
  dto: QuestionRequest;
  originalQuestions: unknown;
}

type PendingEntry = PendingPermissionEntry | PendingQuestionEntry;

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function pendingKey(sessionId: string, requestId: string): string {
  return `${sessionId}:${requestId}`;
}

function cloneToolDetail(detail: ToolCallDetail): ToolCallDetail {
  if (detail.kind === 'generic') {
    return { ...detail, input: { ...detail.input } };
  }
  return { ...detail };
}

export class PermissionBroker implements PermissionsPort {
  private readonly emit: (event: ServerEvent) => void;
  private readonly now: () => number;
  private readonly pending = new Map<string, PendingEntry>();

  constructor(deps: PermissionBrokerDeps) {
    this.emit = deps.emit;
    this.now = deps.now ?? (() => Date.now());
  }

  handleToolPermission(params: ToolPermissionParams): Promise<PermissionResult | null> {
    const key = pendingKey(params.sessionId, params.requestId);
    const existing = this.pending.get(key);
    if (existing !== undefined) {
      return existing.promise;
    }
    if (params.signal.aborted) {
      return Promise.resolve(null);
    }
    if (params.toolName === ASK_USER_QUESTION_TOOL) {
      return this.createQuestionEntry(params, key);
    }
    return this.createPermissionEntry(params, key);
  }

  cancelForSession(sessionId: string): void {
    const targets: Array<[string, PendingEntry]> = [];
    for (const [key, entry] of this.pending) {
      if (entry.dto.sessionId === sessionId) {
        targets.push([key, entry]);
      }
    }
    for (const [key, entry] of targets) {
      this.cancelEntry(key, entry);
    }
  }

  resolvePermission(input: {
    sessionId: string;
    requestId: string;
    decision: PermissionDecision;
  }): boolean {
    const key = pendingKey(input.sessionId, input.requestId);
    const entry = this.pending.get(key);
    if (entry === undefined || entry.kind !== 'permission') {
      return false;
    }
    this.pending.delete(key);
    entry.signalCleanup();

    const decision = input.decision;
    let result: PermissionResult;
    let outcome: PermissionOutcome;
    if (decision.decision === 'allow') {
      result = { behavior: 'allow' };
      outcome = 'allow';
    } else if (decision.decision === 'allow_session') {
      const suggestions = entry.suggestions;
      if (suggestions !== undefined && suggestions.length > 0) {
        result = { behavior: 'allow', updatedPermissions: suggestions };
        outcome = 'allow_session';
      } else {
        result = { behavior: 'allow' };
        outcome = 'allow';
      }
    } else {
      result = {
        behavior: 'deny',
        message: decision.message?.trim() || DEFAULT_DENY_MESSAGE,
      };
      outcome = 'deny';
    }

    this.emitEvent({
      type: 'permission_resolved',
      sessionId: input.sessionId,
      requestId: input.requestId,
      outcome,
    });
    entry.resolve(result);
    return true;
  }

  resolveQuestion(input: {
    sessionId: string;
    requestId: string;
    answers: Record<string, string>;
  }): boolean {
    const key = pendingKey(input.sessionId, input.requestId);
    const entry = this.pending.get(key);
    if (entry === undefined || entry.kind !== 'question') {
      return false;
    }
    this.pending.delete(key);
    entry.signalCleanup();

    this.emitEvent({
      type: 'permission_resolved',
      sessionId: input.sessionId,
      requestId: input.requestId,
      outcome: 'allow',
    });
    entry.resolve({
      behavior: 'allow',
      updatedInput: { questions: entry.originalQuestions, answers: input.answers },
    });
    return true;
  }

  getPendingPermissions(): PermissionRequest[] {
    const requests: PermissionRequest[] = [];
    for (const entry of this.pending.values()) {
      if (entry.kind === 'permission') {
        requests.push({ ...entry.dto, detail: cloneToolDetail(entry.dto.detail) });
      }
    }
    return requests;
  }

  getPendingQuestions(): QuestionRequest[] {
    const requests: QuestionRequest[] = [];
    for (const entry of this.pending.values()) {
      if (entry.kind === 'question') {
        requests.push({
          ...entry.dto,
          questions: entry.dto.questions.map((question) => ({
            ...question,
            options: question.options.map((option) => ({ ...option })),
          })),
        });
      }
    }
    return requests;
  }

  private createPermissionEntry(
    params: ToolPermissionParams,
    key: string,
  ): Promise<PermissionResult | null> {
    const suggestions = params.suggestions;
    const request: PermissionRequest = {
      requestId: params.requestId,
      sessionId: params.sessionId,
      toolUseId: params.toolUseId,
      toolName: params.toolName,
      canAllowForSession: (suggestions?.length ?? 0) > 0,
      detail: deriveToolCallDetail(params.toolName, params.input),
      createdAt: this.now(),
    };
    if (params.title !== undefined) {
      request.title = params.title;
    }
    if (params.description !== undefined) {
      request.description = params.description;
    }
    if (params.decisionReason !== undefined) {
      request.decisionReason = params.decisionReason;
    }
    if (params.blockedPath !== undefined) {
      request.blockedPath = params.blockedPath;
    }

    const deferred = createDeferred<PermissionResult | null>();
    const entry: PendingPermissionEntry = {
      kind: 'permission',
      dto: request,
      promise: deferred.promise,
      resolve: deferred.resolve,
      suggestions,
      signalCleanup: () => undefined,
    };
    this.trackPending(key, entry, params.signal);
    this.emitEvent({ type: 'permission_request', sessionId: params.sessionId, request });
    return entry.promise;
  }

  private createQuestionEntry(
    params: ToolPermissionParams,
    key: string,
  ): Promise<PermissionResult | null> {
    const questions = parseAskUserQuestionInput(params.input);
    if (questions === null) {
      return Promise.resolve({ behavior: 'deny', message: INVALID_QUESTION_MESSAGE });
    }

    const request: QuestionRequest = {
      requestId: params.requestId,
      sessionId: params.sessionId,
      toolUseId: params.toolUseId,
      questions,
      createdAt: this.now(),
    };
    const deferred = createDeferred<PermissionResult | null>();
    const entry: PendingQuestionEntry = {
      kind: 'question',
      dto: request,
      promise: deferred.promise,
      resolve: deferred.resolve,
      suggestions: undefined,
      originalQuestions: params.input.questions,
      signalCleanup: () => undefined,
    };
    this.trackPending(key, entry, params.signal);
    this.emitEvent({ type: 'question_request', sessionId: params.sessionId, request });
    return entry.promise;
  }

  private trackPending(key: string, entry: PendingEntry, signal: AbortSignal): void {
    const onAbort = (): void => {
      this.cancelEntry(key, entry);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    entry.signalCleanup = () => {
      signal.removeEventListener('abort', onAbort);
    };
    this.pending.set(key, entry);
  }

  private cancelEntry(key: string, entry: PendingEntry): void {
    if (this.pending.get(key) !== entry) {
      return;
    }
    this.pending.delete(key);
    entry.signalCleanup();
    this.emitEvent({
      type: 'permission_resolved',
      sessionId: entry.dto.sessionId,
      requestId: entry.dto.requestId,
      outcome: 'cancelled',
    });
    entry.resolve(null);
  }

  private emitEvent(event: ServerEvent): void {
    try {
      this.emit(event);
    } catch {
      // A failing broadcaster must not strand pending permission promises.
    }
  }
}
