import type { SessionMessage } from '@anthropic-ai/claude-agent-sdk';
import type { SessionStats } from '../../shared/types';

type UnknownRecord = Record<string, unknown>;

interface Counters {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  toolCalls: number;
}

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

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

export function computeSessionStats(messages: SessionMessage[]): SessionStats {
  const counters: Counters = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    toolCalls: 0,
  };
  const seenUsageIds = new Set<string>();
  const seenToolIds = new Set<string>();

  for (const rawMessage of messages) {
    if (!isRecord(rawMessage)) {
      continue;
    }
    if (rawMessage.parent_tool_use_id !== null && rawMessage.parent_tool_use_id !== undefined) {
      continue;
    }
    if (rawMessage.type !== 'assistant') {
      continue;
    }

    const message = isRecord(rawMessage.message) ? rawMessage.message : {};
    const usageKey = nonEmptyString(message.id) ?? nonEmptyString(rawMessage.uuid);
    if (usageKey === undefined || !seenUsageIds.has(usageKey)) {
      if (usageKey !== undefined) {
        seenUsageIds.add(usageKey);
      }
      const usage = isRecord(message.usage) ? message.usage : {};
      counters.inputTokens += asNumber(usage.input_tokens);
      counters.outputTokens += asNumber(usage.output_tokens);
      counters.cacheReadTokens += asNumber(usage.cache_read_input_tokens);
      counters.cacheCreationTokens += asNumber(usage.cache_creation_input_tokens);
    }

    if (!Array.isArray(message.content)) {
      continue;
    }
    const fallbackBase = nonEmptyString(message.id) ?? nonEmptyString(rawMessage.uuid) ?? '';
    for (let index = 0; index < message.content.length; index += 1) {
      const block = message.content[index];
      if (!isRecord(block) || block.type !== 'tool_use') {
        continue;
      }
      const toolId = nonEmptyString(block.id) ?? `${fallbackBase}:${index}`;
      if (seenToolIds.has(toolId)) {
        continue;
      }
      seenToolIds.add(toolId);
      counters.toolCalls += 1;
    }
  }

  const totalInputTokens =
    counters.inputTokens + counters.cacheReadTokens + counters.cacheCreationTokens;
  if (totalInputTokens === 0) {
    return {
      ...emptyStats(),
      outputTokens: counters.outputTokens,
      toolCalls: counters.toolCalls,
    };
  }
  return {
    inputTokens: counters.inputTokens,
    outputTokens: counters.outputTokens,
    cacheReadTokens: counters.cacheReadTokens,
    cacheCreationTokens: counters.cacheCreationTokens,
    totalInputTokens,
    cacheHitRate: counters.cacheReadTokens / totalInputTokens,
    toolCalls: counters.toolCalls,
  };
}
