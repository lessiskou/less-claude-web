import { describe, expect, it } from 'vitest';
import type { SessionMessage } from '@anthropic-ai/claude-agent-sdk';
import { computeSessionStats } from '../../server/sdk/stats';

interface AssistantFixtureOptions {
  uuid: string;
  sessionId?: string;
  parentToolUseId?: string | null;
  messageId?: string;
  content?: unknown[];
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    cache_read_input_tokens?: number;
    cache_creation_input_tokens?: number;
  };
}

function assistant(options: AssistantFixtureOptions): SessionMessage {
  const usage = options.usage ?? {};
  return {
    type: 'assistant',
    uuid: options.uuid,
    session_id: options.sessionId ?? 's1',
    parent_tool_use_id: options.parentToolUseId ?? null,
    parent_agent_id: null,
    message: {
      ...(options.messageId !== undefined ? { id: options.messageId } : {}),
      role: 'assistant',
      content: options.content ?? [{ type: 'text', text: 'hi' }],
      usage: {
        input_tokens: usage.input_tokens ?? 0,
        output_tokens: usage.output_tokens ?? 0,
        cache_read_input_tokens: usage.cache_read_input_tokens ?? 0,
        cache_creation_input_tokens: usage.cache_creation_input_tokens ?? 0,
      },
    },
  } as unknown as SessionMessage;
}

describe('computeSessionStats', () => {
  it('returns all zeros for empty input', () => {
    expect(computeSessionStats([])).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      totalInputTokens: 0,
      cacheHitRate: 0,
      toolCalls: 0,
    });
  });

  it('sums input, output, cache read, and cache creation and derives total/hit rate', () => {
    const stats = computeSessionStats([
      assistant({
        uuid: 'u1',
        messageId: 'msg-1',
        usage: {
          input_tokens: 100,
          output_tokens: 20,
          cache_read_input_tokens: 300,
          cache_creation_input_tokens: 50,
        },
      }),
      assistant({
        uuid: 'u2',
        messageId: 'msg-2',
        usage: {
          input_tokens: 50,
          output_tokens: 10,
          cache_read_input_tokens: 100,
          cache_creation_input_tokens: 0,
        },
      }),
    ]);

    expect(stats).toEqual({
      inputTokens: 150,
      outputTokens: 30,
      cacheReadTokens: 400,
      cacheCreationTokens: 50,
      totalInputTokens: 600,
      cacheHitRate: 400 / 600,
      toolCalls: 0,
    });
  });

  it('dedupes repeated assistant usage by message.id while still counting tool_use blocks from later records', () => {
    const usage = {
      input_tokens: 100,
      output_tokens: 25,
      cache_read_input_tokens: 200,
      cache_creation_input_tokens: 10,
    };
    const stats = computeSessionStats([
      assistant({
        uuid: 'u1',
        messageId: 'msg-1',
        usage,
        content: [{ type: 'text', text: 'first block' }],
      }),
      assistant({
        uuid: 'u2',
        messageId: 'msg-1',
        usage,
        content: [
          { type: 'tool_use', id: 'tool-1', name: 'Read', input: {} },
          { type: 'tool_use', id: 'tool-2', name: 'Bash', input: {} },
        ],
      }),
    ]);

    expect(stats.inputTokens).toBe(100);
    expect(stats.outputTokens).toBe(25);
    expect(stats.cacheReadTokens).toBe(200);
    expect(stats.cacheCreationTokens).toBe(10);
    expect(stats.totalInputTokens).toBe(310);
    expect(stats.toolCalls).toBe(2);
  });

  it('falls back to uuid when message.id is missing', () => {
    const stats = computeSessionStats([
      assistant({
        uuid: 'same-uuid',
        usage: { input_tokens: 10, output_tokens: 5 },
      }),
      assistant({
        uuid: 'same-uuid',
        usage: { input_tokens: 10, output_tokens: 5 },
      }),
      assistant({
        uuid: 'other-uuid',
        usage: { input_tokens: 20, output_tokens: 7 },
      }),
    ]);

    expect(stats.inputTokens).toBe(30);
    expect(stats.outputTokens).toBe(12);
  });

  it('dedupes tool_use ids and falls back to message id + block index when id is absent', () => {
    const stats = computeSessionStats([
      assistant({
        uuid: 'u1',
        messageId: 'msg-1',
        content: [
          { type: 'tool_use', id: 'tool-1', name: 'Read', input: {} },
          { type: 'tool_use', id: 'tool-1', name: 'Read', input: {} },
        ],
      }),
      assistant({
        uuid: 'u2',
        messageId: 'msg-2',
        content: [
          { type: 'tool_use', id: 'tool-1', name: 'Read', input: {} },
          { type: 'tool_use', name: 'Bash', input: {} },
          { type: 'tool_use', name: 'Glob', input: {} },
        ],
      }),
      assistant({
        uuid: 'u3',
        messageId: 'msg-3',
        content: [{ type: 'tool_use', name: 'Bash', input: {} }],
      }),
    ]);

    expect(stats.toolCalls).toBe(4);
  });

  it('skips sidechain messages for both usage and tool calls', () => {
    const stats = computeSessionStats([
      assistant({
        uuid: 'main-1',
        messageId: 'main-msg',
        usage: { input_tokens: 10, output_tokens: 3, cache_read_input_tokens: 30 },
        content: [{ type: 'tool_use', id: 'main-tool', name: 'Task', input: {} }],
      }),
      assistant({
        uuid: 'side-1',
        messageId: 'side-msg',
        parentToolUseId: 'main-tool',
        usage: {
          input_tokens: 999,
          output_tokens: 999,
          cache_read_input_tokens: 999,
          cache_creation_input_tokens: 999,
        },
        content: [{ type: 'tool_use', id: 'side-tool', name: 'Read', input: {} }],
      }),
    ]);

    expect(stats).toEqual({
      inputTokens: 10,
      outputTokens: 3,
      cacheReadTokens: 30,
      cacheCreationTokens: 0,
      totalInputTokens: 40,
      cacheHitRate: 0.75,
      toolCalls: 1,
    });
  });

  it('ignores non-assistant messages', () => {
    const userMessage = {
      type: 'user',
      uuid: 'user-1',
      session_id: 's1',
      parent_tool_use_id: null,
      parent_agent_id: null,
      message: { role: 'user', content: 'hello' },
    } as unknown as SessionMessage;
    expect(computeSessionStats([userMessage])).toEqual(computeSessionStats([]));
  });
});
