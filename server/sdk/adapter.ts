import {
  getSessionInfo as sdkGetSessionInfo,
  getSessionMessages as sdkGetSessionMessages,
  listSessions as sdkListSessions,
  query as sdkQuery,
  type CanUseTool,
  type Options,
  type PermissionResult,
  type PermissionUpdate,
  type Query,
  type SDKMessage,
  type SDKSessionInfo,
  type SDKUserMessage,
  type SessionMessage,
  type SlashCommand,
} from '@anthropic-ai/claude-agent-sdk';
import type { PermissionMode } from '../../shared/types';

export interface CanUseToolAsk {
  requestId: string;
  toolUseID: string;
  signal: AbortSignal;
  suggestions?: PermissionUpdate[];
  blockedPath?: string;
  decisionReason?: string;
  title?: string;
  displayName?: string;
  description?: string;
  defaultToNo?: boolean;
}

export type CanUseToolHandler = (
  toolName: string,
  input: Record<string, unknown>,
  ask: CanUseToolAsk,
) => Promise<PermissionResult | null>;

export interface RuntimeQueryOptions {
  cwd: string;
  resume?: string;
  sessionId?: string;
  model?: string;
  permissionMode: PermissionMode;
  canUseTool: CanUseToolHandler;
  abortController: AbortController;
}

export interface RuntimeQueryInput {
  prompt: AsyncIterable<SDKUserMessage>;
  options: RuntimeQueryOptions;
}

export interface RuntimeQueryHandle extends AsyncIterable<SDKMessage> {
  interrupt(): Promise<unknown>;
  setModel(model?: string): Promise<void>;
  setPermissionMode(mode: PermissionMode): Promise<{ mode?: PermissionMode } | undefined>;
  supportedCommands?(): Promise<SlashCommand[]>;
}

export interface SdkAdapter {
  startQuery(input: RuntimeQueryInput): RuntimeQueryHandle;
  listSessions(opts?: { includeProgrammatic?: boolean }): Promise<SDKSessionInfo[]>;
  getSessionInfo(sessionId: string): Promise<SDKSessionInfo | undefined>;
  getSessionMessages(
    sessionId: string,
    opts?: { limit?: number; offset?: number },
  ): Promise<SessionMessage[]>;
}

export interface SdkBindings {
  query?: typeof sdkQuery;
  listSessions?: typeof sdkListSessions;
  getSessionInfo?: typeof sdkGetSessionInfo;
  getSessionMessages?: typeof sdkGetSessionMessages;
}

function wrapCanUseTool(handler: CanUseToolHandler): CanUseTool {
  return async (toolName, input, sdkOptions) => {
    const ask: CanUseToolAsk = {
      requestId: sdkOptions.requestId,
      toolUseID: sdkOptions.toolUseID,
      signal: sdkOptions.signal,
      ...(sdkOptions.suggestions !== undefined ? { suggestions: sdkOptions.suggestions } : {}),
      ...(sdkOptions.blockedPath !== undefined ? { blockedPath: sdkOptions.blockedPath } : {}),
      ...(sdkOptions.decisionReason !== undefined
        ? { decisionReason: sdkOptions.decisionReason }
        : {}),
      ...(sdkOptions.title !== undefined ? { title: sdkOptions.title } : {}),
      ...(sdkOptions.displayName !== undefined ? { displayName: sdkOptions.displayName } : {}),
      ...(sdkOptions.description !== undefined ? { description: sdkOptions.description } : {}),
      ...(sdkOptions.defaultToNo !== undefined ? { defaultToNo: sdkOptions.defaultToNo } : {}),
    };
    return handler(toolName, input, ask);
  };
}

function buildQueryOptions(opts: RuntimeQueryOptions): Options {
  const options: Options = {
    cwd: opts.cwd,
    permissionMode: opts.permissionMode,
    includePartialMessages: true,
    systemPrompt: { type: 'preset', preset: 'claude_code' },
    canUseTool: wrapCanUseTool(opts.canUseTool),
    abortController: opts.abortController,
    allowDangerouslySkipPermissions: true,
  };
  if (opts.resume !== undefined) {
    options.resume = opts.resume;
  }
  if (opts.sessionId !== undefined) {
    options.sessionId = opts.sessionId;
  }
  if (opts.model !== undefined) {
    options.model = opts.model;
  }
  // settingSources intentionally omitted: inherit user settings/proxy auth.
  return options;
}

export function createSdkAdapter(bindings: SdkBindings = {}): SdkAdapter {
  const queryFn = bindings.query ?? sdkQuery;
  const listSessionsFn = bindings.listSessions ?? sdkListSessions;
  const getSessionInfoFn = bindings.getSessionInfo ?? sdkGetSessionInfo;
  const getSessionMessagesFn = bindings.getSessionMessages ?? sdkGetSessionMessages;

  return {
    startQuery(input: RuntimeQueryInput): RuntimeQueryHandle {
      const queryResult: Query = queryFn({
        prompt: input.prompt,
        options: buildQueryOptions(input.options),
      });
      return queryResult;
    },
    listSessions(opts?: { includeProgrammatic?: boolean }): Promise<SDKSessionInfo[]> {
      return listSessionsFn(opts);
    },
    getSessionInfo(sessionId: string): Promise<SDKSessionInfo | undefined> {
      return getSessionInfoFn(sessionId);
    },
    getSessionMessages(
      sessionId: string,
      opts?: { limit?: number; offset?: number },
    ): Promise<SessionMessage[]> {
      return getSessionMessagesFn(sessionId, opts);
    },
  };
}
