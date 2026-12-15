// Frozen shared protocol types for the Claude Code local web cockpit.
// Names and shapes are consumed by every later task; do not change them.

export const PERMISSION_MODES = ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions'] as const;
export type PermissionMode = typeof PERMISSION_MODES[number];
export const HISTORY_PAGE_SIZE = 200;
export const WS_PATH = '/ws';

export type ManagedStatus = 'running' | 'waiting_permission' | 'idle' | 'error';
export type SessionStatus = ManagedStatus | 'external';
export type SessionSource = 'web' | 'external' | 'internal';

export interface SessionSummary {
  sessionId: string;
  title: string; summary?: string; firstPrompt?: string;
  cwd?: string; gitBranch?: string;
  lastModified: number; createdAt?: number; archived?: boolean;
  source: SessionSource; status: SessionStatus;
  model?: string; permissionMode?: PermissionMode;
  runtimeActive: boolean; queuedCount: number;
}
export interface ProjectGroup { key: string; name: string; cwd?: string; sessions: SessionSummary[]; }

export type AssistantBlock =
  | { type: 'text'; text: string }
  | { type: 'thinking'; text: string }
  | { type: 'tool_use'; toolUseId: string; name: string; input: Record<string, unknown> };
export interface UserItem { kind: 'user'; id: string; text: string; timestamp?: string }
export interface AssistantItem { kind: 'assistant'; id: string; blocks: AssistantBlock[]; timestamp?: string }
export interface ToolResultItem { kind: 'tool_result'; id: string; toolUseId: string; content: string; isError: boolean; truncated: boolean }
export interface SystemNoteItem { kind: 'system'; id: string; text: string; level: 'info'|'warning'|'error' }
export interface TurnResultItem {
  kind: 'turn_result'; id: string;
  subtype: 'success'|'error_during_execution'|'error_max_turns'|'error_max_budget_usd'|'error_max_structured_output_retries'|'interrupted';
  durationMs: number; costUsd: number; numTurns: number; errors?: string[];
}
export type ChatItem = UserItem | AssistantItem | ToolResultItem | SystemNoteItem | TurnResultItem;
export interface SessionStats {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  totalInputTokens: number;
  cacheHitRate: number;
  toolCalls: number;
}
export interface HistoryPage { items: ChatItem[]; offset: number; total: number; hasMore: boolean; stats: SessionStats }
export interface SlashCommandInfo {
  name: string;
  description: string;
  argumentHint?: string;
  aliases?: string[];
}

export type ToolCallDetail =
  | { kind: 'bash'; command: string; description?: string }
  | { kind: 'edit'; filePath: string; oldText: string; newText: string }
  | { kind: 'write'; filePath: string; contentPreview: string; truncated: boolean }
  | { kind: 'read'; filePath: string }
  | { kind: 'plan'; plan: string }
  | { kind: 'generic'; summary: string; input: Record<string, unknown> };
export interface PermissionRequest {
  requestId: string; sessionId: string; toolUseId: string; toolName: string;
  title?: string; description?: string; decisionReason?: string; blockedPath?: string;
  canAllowForSession: boolean; detail: ToolCallDetail; createdAt: number;
}
export interface AskQuestionOption { label: string; description: string; preview?: string }
export interface AskQuestion { question: string; header: string; options: AskQuestionOption[]; multiSelect: boolean }
export interface QuestionRequest { requestId: string; sessionId: string; toolUseId: string; questions: AskQuestion[]; createdAt: number }
export type PermissionDecision =
  | { decision: 'allow' } | { decision: 'allow_session' } | { decision: 'deny'; message?: string };
export type PermissionOutcome = 'allow' | 'deny' | 'allow_session' | 'cancelled';

export interface BootstrapPayload {
  sessions: SessionSummary[]; projects: ProjectGroup[]; allowedRoots: string[];
  defaultModel: string | null; defaultPermissionMode: PermissionMode;
  claudeCodeVersion: string | null;
  pendingPermissions: PermissionRequest[]; pendingQuestions: QuestionRequest[];
}

export type ClientMessage =
  | { type: 'subscribe'; sessionId: string }
  | { type: 'prompt'; sessionId: string; text: string; clientMessageId: string }
  | { type: 'create_session'; sessionId: string; cwd: string; prompt: string; clientMessageId: string; model?: string; permissionMode?: PermissionMode }
  | { type: 'interrupt'; sessionId: string }
  | { type: 'release_session'; sessionId: string }
  | { type: 'permission_response'; sessionId: string; requestId: string; decision: PermissionDecision }
  | { type: 'question_answer'; sessionId: string; requestId: string; answers: Record<string, string> }
  | { type: 'set_model'; sessionId: string; model: string | null }
  | { type: 'set_permission_mode'; sessionId: string; mode: PermissionMode }
  | { type: 'refresh_sessions'; scope: 'default' | 'all'; includeArchived: boolean };

export type ServerEvent =
  | { type: 'bootstrap'; payload: BootstrapPayload }
  | { type: 'session_state'; sessionId: string; status: SessionStatus; model?: string; permissionMode?: PermissionMode; runtimeActive: boolean; queuedCount: number }
  | { type: 'user_message'; sessionId: string; item: UserItem }
  | { type: 'assistant_message'; sessionId: string; item: AssistantItem }
  | { type: 'stream_delta'; sessionId: string; messageId: string; blockIndex: number; blockType: 'text'|'thinking'; text: string }
  | { type: 'tool_result'; sessionId: string; item: ToolResultItem }
  | { type: 'permission_request'; sessionId: string; request: PermissionRequest }
  | { type: 'question_request'; sessionId: string; request: QuestionRequest }
  | { type: 'permission_resolved'; sessionId: string; requestId: string; outcome: PermissionOutcome }
  | { type: 'result'; sessionId: string; item: TurnResultItem }
  | { type: 'commands_updated'; sessionId: string; commands: SlashCommandInfo[] }
  | { type: 'system_note'; sessionId: string; item: SystemNoteItem }
  | { type: 'conversation_reset'; sessionId: string; newConversationId: string }
  | { type: 'error'; sessionId?: string; message: string; code?: 'handoff_blocked'|'runtime_error'|'unknown_session'|'bad_request' }
  | { type: 'sessions_updated'; sessions: SessionSummary[]; projects: ProjectGroup[] };

export interface DirEntry { name: string; path: string; kind: 'dir'|'file'|'symlink' }
export interface TreeResponse { root: string; path: string; entries: DirEntry[] }
export interface DirsResponse { path: string; parent: string | null; entries: DirEntry[] }
export type FilePreviewResponse =
  | { kind: 'text'; path: string; size: number; content: string; truncated: boolean; language?: string }
  | { kind: 'image'; path: string; size: number; mime: string }
  | { kind: 'binary'; path: string; size: number; mime: string; message: string };
