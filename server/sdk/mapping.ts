import type {
  SDKAssistantMessage,
  SDKPartialAssistantMessage,
  SDKResultMessage,
  SDKUserMessage,
  SessionMessage,
  SlashCommand,
} from '@anthropic-ai/claude-agent-sdk';
import type {
  AskQuestion,
  AskQuestionOption,
  AssistantBlock,
  AssistantItem,
  ChatItem,
  SlashCommandInfo,
  ToolCallDetail,
  ToolResultItem,
  TurnResultItem,
} from '../../shared/types';
import { TOOL_RESULT_PREVIEW_CHARS, WRITE_PREVIEW_CHARS } from '../config';

type UnknownRecord = Record<string, unknown>;
type StreamDelta = { blockIndex: number; blockType: 'text' | 'thinking'; text: string };

const KNOWN_RESULT_SUBTYPES: ReadonlySet<string> = new Set([
  'success',
  'error_during_execution',
  'error_max_turns',
  'error_max_budget_usd',
  'error_max_structured_output_retries',
  'interrupted',
]);

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): UnknownRecord {
  return isRecord(value) ? value : {};
}

function optionalString(record: UnknownRecord, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' ? value : undefined;
}

function mapAssistantBlocks(content: unknown): AssistantBlock[] {
  if (!Array.isArray(content)) {
    return [];
  }
  const blocks: AssistantBlock[] = [];
  for (const raw of content) {
    if (!isRecord(raw)) {
      continue;
    }
    if (raw.type === 'text' && typeof raw.text === 'string') {
      blocks.push({ type: 'text', text: raw.text });
    } else if (raw.type === 'thinking' && typeof raw.thinking === 'string') {
      blocks.push({ type: 'thinking', text: raw.thinking });
    } else if (raw.type === 'tool_use' && typeof raw.id === 'string' && typeof raw.name === 'string') {
      blocks.push({
        type: 'tool_use',
        toolUseId: raw.id,
        name: raw.name,
        input: isRecord(raw.input) ? raw.input : {},
      });
    }
  }
  return blocks;
}

function toolResultContentToText(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (!Array.isArray(content)) {
    return '';
  }
  const parts: string[] = [];
  for (const raw of content) {
    if (!isRecord(raw)) {
      continue;
    }
    if (raw.type === 'text' && typeof raw.text === 'string') {
      parts.push(raw.text);
    } else if (raw.type === 'image') {
      parts.push('[图片]');
    }
  }
  return parts.join('\n');
}

function toolResultItemFromBlock(block: UnknownRecord): ToolResultItem | null {
  if (block.type !== 'tool_result' || typeof block.tool_use_id !== 'string') {
    return null;
  }
  const text = toolResultContentToText(block.content);
  const truncated = text.length > TOOL_RESULT_PREVIEW_CHARS;
  return {
    kind: 'tool_result',
    id: `tool_result:${block.tool_use_id}`,
    toolUseId: block.tool_use_id,
    content: truncated ? text.slice(0, TOOL_RESULT_PREVIEW_CHARS) : text,
    isError: block.is_error === true,
    truncated,
  };
}

function appendUserHistoryMessage(msg: SessionMessage, out: ChatItem[]): void {
  const message = asRecord((msg as { message?: unknown }).message);
  const content = message.content;
  const id = typeof msg.uuid === 'string' ? msg.uuid : '';
  if (typeof content === 'string') {
    if (content.length > 0) {
      out.push({ kind: 'user', id, text: content });
    }
    return;
  }
  if (!Array.isArray(content)) {
    return;
  }
  const textParts: string[] = [];
  const toolResults: ToolResultItem[] = [];
  for (const raw of content) {
    if (!isRecord(raw)) {
      continue;
    }
    if (raw.type === 'text' && typeof raw.text === 'string') {
      textParts.push(raw.text);
    } else if (raw.type === 'image') {
      textParts.push('[图片]');
    } else if (raw.type === 'tool_result') {
      const item = toolResultItemFromBlock(raw);
      if (item !== null) {
        toolResults.push(item);
      }
    }
  }
  if (textParts.length > 0) {
    const text = textParts.join('\n');
    if (text.length > 0) {
      out.push({ kind: 'user', id, text });
    }
  }
  out.push(...toolResults);
}

function appendAssistantHistoryMessage(msg: SessionMessage, out: ChatItem[]): void {
  const message = asRecord((msg as { message?: unknown }).message);
  const blocks = mapAssistantBlocks(message.content);
  if (blocks.length === 0) {
    return;
  }
  const id = typeof msg.uuid === 'string' ? msg.uuid : '';
  out.push({ kind: 'assistant', id, blocks });
}

export function mapSlashCommands(
  raw: SlashCommand[],
  terminalNames: ReadonlySet<string>,
): SlashCommandInfo[] {
  const commands: SlashCommandInfo[] = [];
  for (const command of raw) {
    if (terminalNames.has(command.name)) {
      continue;
    }
    const info: SlashCommandInfo = {
      name: command.name,
      description: command.description,
    };
    if (typeof command.argumentHint === 'string' && command.argumentHint.trim().length > 0) {
      info.argumentHint = command.argumentHint;
    }
    const aliases = Array.isArray(command.aliases)
      ? command.aliases.filter((alias) => typeof alias === 'string' && alias.length > 0)
      : [];
    if (aliases.length > 0) {
      info.aliases = aliases;
    }
    commands.push(info);
  }
  return commands;
}

export function normalizeAssistantMessage(msg: SDKAssistantMessage): AssistantItem {
  const message = asRecord((msg as { message?: unknown }).message);
  const item: AssistantItem = {
    kind: 'assistant',
    id: typeof msg.uuid === 'string' ? msg.uuid : '',
    blocks: mapAssistantBlocks(message.content),
  };
  const timestamp = optionalString(asRecord(msg), 'timestamp');
  if (timestamp !== undefined) {
    item.timestamp = timestamp;
  }
  return item;
}

export function normalizeHistoryMessages(messages: SessionMessage[]): ChatItem[] {
  const items: ChatItem[] = [];
  for (const msg of messages) {
    if (!isRecord(msg)) {
      continue;
    }
    // Subagent messages belong to a sidechain, never the main thread transcript.
    if (msg.parent_tool_use_id !== null && msg.parent_tool_use_id !== undefined) {
      continue;
    }
    if (msg.type === 'user') {
      appendUserHistoryMessage(msg, items);
    } else if (msg.type === 'assistant') {
      appendAssistantHistoryMessage(msg, items);
    }
  }
  return items;
}

export function normalizeToolResults(msg: SDKUserMessage): ToolResultItem[] {
  const message = asRecord((msg as { message?: unknown }).message);
  const content = message.content;
  if (!Array.isArray(content)) {
    return [];
  }
  const items: ToolResultItem[] = [];
  for (const raw of content) {
    if (!isRecord(raw)) {
      continue;
    }
    const item = toolResultItemFromBlock(raw);
    if (item !== null) {
      items.push(item);
    }
  }
  return items;
}

export function mapStreamEvent(
  partial: SDKPartialAssistantMessage,
  currentMessageId: string | undefined,
): { messageId: string | null; deltas: StreamDelta[] } {
  const fallbackMessageId = currentMessageId ?? null;
  const event = asRecord(asRecord(partial).event);
  if (event.type === 'message_start') {
    const message = asRecord(event.message);
    const messageId =
      typeof message.id === 'string' && message.id.length > 0 ? message.id : fallbackMessageId;
    return { messageId, deltas: [] };
  }
  if (event.type === 'content_block_delta') {
    const blockIndex = typeof event.index === 'number' ? event.index : 0;
    const delta = asRecord(event.delta);
    const deltas: StreamDelta[] = [];
    if (delta.type === 'text_delta' && typeof delta.text === 'string') {
      deltas.push({ blockIndex, blockType: 'text', text: delta.text });
    } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
      deltas.push({ blockIndex, blockType: 'thinking', text: delta.thinking });
    }
    return { messageId: fallbackMessageId, deltas };
  }
  return { messageId: fallbackMessageId, deltas: [] };
}

function filePathFromInput(input: UnknownRecord): string | undefined {
  return optionalString(input, 'file_path') ?? optionalString(input, 'path');
}

export function deriveToolCallDetail(toolName: string, input: Record<string, unknown>): ToolCallDetail {
  const record: UnknownRecord = isRecord(input) ? input : {};
  if (toolName === 'Bash') {
    const command = optionalString(record, 'command');
    if (command !== undefined) {
      const description = optionalString(record, 'description');
      return description !== undefined
        ? { kind: 'bash', command, description }
        : { kind: 'bash', command };
    }
  }
  if (toolName === 'Edit') {
    const filePath = filePathFromInput(record);
    if (filePath !== undefined) {
      return {
        kind: 'edit',
        filePath,
        oldText: optionalString(record, 'old_string') ?? '',
        newText: optionalString(record, 'new_string') ?? '',
      };
    }
  }
  if (toolName === 'Write') {
    const filePath = filePathFromInput(record);
    const content = optionalString(record, 'content');
    if (filePath !== undefined && content !== undefined) {
      return {
        kind: 'write',
        filePath,
        contentPreview: content.slice(0, WRITE_PREVIEW_CHARS),
        truncated: content.length > WRITE_PREVIEW_CHARS,
      };
    }
  }
  if (toolName === 'Read') {
    const filePath = filePathFromInput(record);
    if (filePath !== undefined) {
      return { kind: 'read', filePath };
    }
  }
  if (toolName === 'ExitPlanMode') {
    const plan = optionalString(record, 'plan');
    if (plan !== undefined) {
      return { kind: 'plan', plan };
    }
  }
  return { kind: 'generic', summary: toolName, input: record };
}

export function parseAskUserQuestionInput(input: Record<string, unknown>): AskQuestion[] | null {
  const record: UnknownRecord = isRecord(input) ? input : {};
  const rawQuestions = record.questions;
  if (!Array.isArray(rawQuestions) || rawQuestions.length === 0) {
    return null;
  }
  const questions: AskQuestion[] = [];
  for (const rawQuestion of rawQuestions.slice(0, 4)) {
    if (!isRecord(rawQuestion)) {
      return null;
    }
    const question = rawQuestion.question;
    const rawOptions = rawQuestion.options;
    if (typeof question !== 'string' || question.length === 0) {
      return null;
    }
    if (!Array.isArray(rawOptions) || rawOptions.length === 0) {
      return null;
    }
    const options: AskQuestionOption[] = [];
    for (const rawOption of rawOptions) {
      if (!isRecord(rawOption)) {
        return null;
      }
      const label = rawOption.label;
      if (typeof label !== 'string' || label.length === 0) {
        return null;
      }
      const option: AskQuestionOption = {
        label,
        description: optionalString(rawOption, 'description') ?? '',
      };
      const preview = optionalString(rawOption, 'preview');
      if (preview !== undefined) {
        option.preview = preview;
      }
      options.push(option);
    }
    questions.push({
      question,
      header: optionalString(rawQuestion, 'header') ?? '',
      options,
      multiSelect: rawQuestion.multiSelect === true,
    });
  }
  return questions.length > 0 ? questions : null;
}

export function normalizeTurnResult(msg: SDKResultMessage, interrupted: boolean): TurnResultItem {
  const record = asRecord(msg);
  const rawSubtype = record.subtype;
  let subtype: TurnResultItem['subtype'];
  if (interrupted) {
    subtype = 'interrupted';
  } else if (
    typeof rawSubtype === 'string' &&
    rawSubtype !== 'interrupted' &&
    KNOWN_RESULT_SUBTYPES.has(rawSubtype)
  ) {
    subtype = rawSubtype as TurnResultItem['subtype'];
  } else {
    subtype = 'error_during_execution';
  }
  const item: TurnResultItem = {
    kind: 'turn_result',
    id: typeof record.uuid === 'string' ? record.uuid : '',
    subtype,
    durationMs: typeof record.duration_ms === 'number' ? record.duration_ms : 0,
    costUsd: typeof record.total_cost_usd === 'number' ? record.total_cost_usd : 0,
    numTurns: typeof record.num_turns === 'number' ? record.num_turns : 0,
  };
  if (Array.isArray(record.errors)) {
    item.errors = record.errors.filter((value): value is string => typeof value === 'string');
  }
  return item;
}
