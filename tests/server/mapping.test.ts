import { describe, expect, it } from 'vitest';
import type {
  SDKAssistantMessage,
  SDKPartialAssistantMessage,
  SDKResultMessage,
  SDKUserMessage,
  SessionMessage,
  SlashCommand,
} from '@anthropic-ai/claude-agent-sdk';
import { TOOL_RESULT_PREVIEW_CHARS, WRITE_PREVIEW_CHARS } from '../../server/config';
import {
  deriveToolCallDetail,
  mapSlashCommands,
  mapStreamEvent,
  normalizeAssistantMessage,
  normalizeHistoryMessages,
  normalizeToolResults,
  normalizeTurnResult,
  parseAskUserQuestionInput,
} from '../../server/sdk/mapping';

function partial(event: unknown): SDKPartialAssistantMessage {
  return {
    type: 'stream_event',
    event,
    uuid: 'evt-uuid',
    session_id: 's',
    parent_tool_use_id: null,
  } as unknown as SDKPartialAssistantMessage;
}

describe('mapping', () => {
  it('normalizes assistant text, thinking, and tool_use blocks and ignores unknown blocks', () => {
    const msg = {
      type: 'assistant',
      uuid: 'a1',
      session_id: 's',
      parent_tool_use_id: null,
      timestamp: '2026-12-14T10:00:00.000Z',
      message: {
        id: 'm1',
        role: 'assistant',
        content: [
          { type: 'text', text: 'hello' },
          { type: 'thinking', thinking: 'deep thought' },
          { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } },
          { type: 'redacted_thinking', data: 'opaque' },
          { type: 'tool_use', id: 'malformed' },
        ],
      },
    } as unknown as SDKAssistantMessage;

    expect(normalizeAssistantMessage(msg)).toEqual({
      kind: 'assistant',
      id: 'a1',
      timestamp: '2026-12-14T10:00:00.000Z',
      blocks: [
        { type: 'text', text: 'hello' },
        { type: 'thinking', text: 'deep thought' },
        { type: 'tool_use', toolUseId: 't1', name: 'Bash', input: { command: 'ls' } },
      ],
    });
  });

  it('never throws on malformed assistant message content', () => {
    const msg = {
      type: 'assistant',
      uuid: 'a2',
      session_id: 's',
      parent_tool_use_id: null,
      message: { role: 'assistant', content: 'not-an-array' },
    } as unknown as SDKAssistantMessage;

    expect(normalizeAssistantMessage(msg).blocks).toEqual([]);
  });

  it('flattens history user, assistant, and tool_result messages in order with stable ids', () => {
    const history = [
      {
        type: 'user',
        uuid: 'u1',
        session_id: 's',
        parent_tool_use_id: null,
        parent_agent_id: null,
        message: { role: 'user', content: [{ type: 'text', text: 'hi' }] },
      },
      {
        type: 'assistant',
        uuid: 'a1',
        session_id: 's',
        parent_tool_use_id: null,
        parent_agent_id: null,
        message: {
          id: 'm1',
          role: 'assistant',
          content: [
            { type: 'text', text: 'running' },
            { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } },
          ],
        },
      },
      {
        type: 'user',
        uuid: 'u2',
        session_id: 's',
        parent_tool_use_id: null,
        parent_agent_id: null,
        message: {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: 't1', content: 'ok', is_error: false },
            { type: 'tool_result', tool_use_id: 't2', content: [{ type: 'text', text: 'bad' }], is_error: true },
          ],
        },
      },
    ] as unknown as SessionMessage[];

    const items = normalizeHistoryMessages(history);
    expect(items.map((item) => item.kind)).toEqual(['user', 'assistant', 'tool_result', 'tool_result']);
    expect(items[0]).toMatchObject({ kind: 'user', id: 'u1', text: 'hi' });
    expect(items[1]).toMatchObject({ kind: 'assistant', id: 'a1' });
    expect(items[1]?.kind === 'assistant' ? items[1].blocks : []).toEqual([
      { type: 'text', text: 'running' },
      { type: 'tool_use', toolUseId: 't1', name: 'Bash', input: { command: 'npm test' } },
    ]);
    expect(items[2]).toMatchObject({
      kind: 'tool_result',
      id: 'tool_result:t1',
      toolUseId: 't1',
      content: 'ok',
      isError: false,
      truncated: false,
    });
    expect(items[3]).toMatchObject({
      kind: 'tool_result',
      id: 'tool_result:t2',
      toolUseId: 't2',
      content: 'bad',
      isError: true,
      truncated: false,
    });
  });

  it('handles string user history content and skips subagent and system history messages', () => {
    const items = normalizeHistoryMessages([
      {
        type: 'user',
        uuid: 'u1',
        session_id: 's',
        parent_tool_use_id: null,
        parent_agent_id: null,
        message: { role: 'user', content: 'plain prompt' },
      },
      {
        type: 'assistant',
        uuid: 'a-sub',
        session_id: 's',
        parent_tool_use_id: 'tool-parent',
        parent_agent_id: null,
        message: { role: 'assistant', content: [{ type: 'text', text: 'subagent text' }] },
      },
      {
        type: 'system',
        uuid: 'sys1',
        session_id: 's',
        parent_tool_use_id: null,
        parent_agent_id: null,
        message: { content: 'system note' },
      },
    ] as unknown as SessionMessage[]);

    expect(items).toEqual([{ kind: 'user', id: 'u1', text: 'plain prompt' }]);
  });

  it('joins tool_result content arrays, labels images, and reads is_error', () => {
    const msg = {
      type: 'user',
      parent_tool_use_id: null,
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 't1',
            content: [
              { type: 'text', text: 'line one' },
              { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'abc' } },
              { type: 'text', text: 'line two' },
            ],
          },
          { type: 'tool_result', tool_use_id: 't2', content: 'boom', is_error: true },
          { type: 'text', text: 'echoed user text' },
        ],
      },
    } as unknown as SDKUserMessage;

    const results = normalizeToolResults(msg);
    expect(results).toEqual([
      {
        kind: 'tool_result',
        id: 'tool_result:t1',
        toolUseId: 't1',
        content: 'line one\n[图片]\nline two',
        isError: false,
        truncated: false,
      },
      {
        kind: 'tool_result',
        id: 'tool_result:t2',
        toolUseId: 't2',
        content: 'boom',
        isError: true,
        truncated: false,
      },
    ]);
  });

  it('caps tool_result content at TOOL_RESULT_PREVIEW_CHARS and sets truncated', () => {
    const longContent = 'x'.repeat(TOOL_RESULT_PREVIEW_CHARS + 25);
    const longMsg = {
      type: 'user',
      parent_tool_use_id: null,
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 't1', content: longContent }],
      },
    } as unknown as SDKUserMessage;
    const [truncatedItem] = normalizeToolResults(longMsg);
    expect(truncatedItem?.content).toHaveLength(TOOL_RESULT_PREVIEW_CHARS);
    expect(truncatedItem?.truncated).toBe(true);
    expect(truncatedItem?.content).toBe(longContent.slice(0, TOOL_RESULT_PREVIEW_CHARS));

    const exactContent = 'y'.repeat(TOOL_RESULT_PREVIEW_CHARS);
    const exactMsg = {
      type: 'user',
      parent_tool_use_id: null,
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 't2', content: exactContent }],
      },
    } as unknown as SDKUserMessage;
    const [exactItem] = normalizeToolResults(exactMsg);
    expect(exactItem?.content).toBe(exactContent);
    expect(exactItem?.truncated).toBe(false);
  });

  it('maps stream events: message_start id and text/thinking deltas only', () => {
    expect(
      mapStreamEvent(partial({ type: 'message_start', message: { id: 'm1', content: [] } }), undefined),
    ).toEqual({ messageId: 'm1', deltas: [] });
    expect(
      mapStreamEvent(partial({ type: 'message_start', message: { id: 'm2', content: [] } }), 'old-id'),
    ).toEqual({ messageId: 'm2', deltas: [] });

    expect(
      mapStreamEvent(
        partial({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'hello' } }),
        'm1',
      ),
    ).toEqual({ messageId: 'm1', deltas: [{ blockIndex: 1, blockType: 'text', text: 'hello' }] });

    expect(
      mapStreamEvent(
        partial({ type: 'content_block_delta', index: 2, delta: { type: 'thinking_delta', thinking: 'hmm' } }),
        'm1',
      ),
    ).toEqual({ messageId: 'm1', deltas: [{ blockIndex: 2, blockType: 'thinking', text: 'hmm' }] });

    expect(
      mapStreamEvent(
        partial({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{}' } }),
        'm1',
      ),
    ).toEqual({ messageId: 'm1', deltas: [] });

    expect(mapStreamEvent(partial({ type: 'content_block_stop', index: 0 }), 'm1')).toEqual({
      messageId: 'm1',
      deltas: [],
    });
  });

  it('derives tool call details for bash, edit, write, read, plan, and generic tools', () => {
    expect(deriveToolCallDetail('Bash', { command: 'npm test', description: 'run tests' })).toEqual({
      kind: 'bash',
      command: 'npm test',
      description: 'run tests',
    });
    expect(deriveToolCallDetail('Bash', { command: 'ls' })).toEqual({ kind: 'bash', command: 'ls' });

    expect(
      deriveToolCallDetail('Edit', { file_path: 'C:/repo/a.ts', old_string: 'a', new_string: 'b' }),
    ).toEqual({ kind: 'edit', filePath: 'C:/repo/a.ts', oldText: 'a', newText: 'b' });

    expect(deriveToolCallDetail('Write', { file_path: 'C:/repo/f.ts', content: 'hello' })).toEqual({
      kind: 'write',
      filePath: 'C:/repo/f.ts',
      contentPreview: 'hello',
      truncated: false,
    });
    const longContent = 'z'.repeat(WRITE_PREVIEW_CHARS + 10);
    const writeDetail = deriveToolCallDetail('Write', { file_path: 'C:/repo/big.ts', content: longContent });
    expect(writeDetail).toEqual({
      kind: 'write',
      filePath: 'C:/repo/big.ts',
      contentPreview: longContent.slice(0, WRITE_PREVIEW_CHARS),
      truncated: true,
    });

    expect(deriveToolCallDetail('Read', { file_path: 'C:/repo/read.ts' })).toEqual({
      kind: 'read',
      filePath: 'C:/repo/read.ts',
    });

    expect(deriveToolCallDetail('ExitPlanMode', { plan: 'step 1\nstep 2' })).toEqual({
      kind: 'plan',
      plan: 'step 1\nstep 2',
    });
    expect(deriveToolCallDetail('ExitPlanMode', { plan: 42 })).toEqual({
      kind: 'generic',
      summary: 'ExitPlanMode',
      input: { plan: 42 },
    });

    expect(deriveToolCallDetail('WebFetch', { url: 'https://example.com' })).toEqual({
      kind: 'generic',
      summary: 'WebFetch',
      input: { url: 'https://example.com' },
    });
  });

  it('parses AskUserQuestion input, normalizes defaults, and clamps to 4 questions', () => {
    const rawQuestions = [
      {
        question: 'Which library?',
        header: 'Library',
        multiSelect: false,
        options: [
          { label: 'A', description: 'Option A' },
          { label: 'B', description: 'Option B', preview: 'code preview' },
        ],
      },
      { question: 'Second?', header: 'Two', options: [{ label: 'X', description: 'x' }] },
      { question: 'Third?', header: 'Three', options: [{ label: 'Y', description: 'y' }] },
      { question: 'Fourth?', header: 'Four', options: [{ label: 'Z', description: 'z' }] },
      { question: 'Fifth?', header: 'Five', options: [{ label: 'W', description: 'w' }] },
    ];

    const parsed = parseAskUserQuestionInput({ questions: rawQuestions });
    expect(parsed).toHaveLength(4);
    expect(parsed).toEqual([
      {
        question: 'Which library?',
        header: 'Library',
        multiSelect: false,
        options: [
          { label: 'A', description: 'Option A' },
          { label: 'B', description: 'Option B', preview: 'code preview' },
        ],
      },
      { question: 'Second?', header: 'Two', multiSelect: false, options: [{ label: 'X', description: 'x' }] },
      { question: 'Third?', header: 'Three', multiSelect: false, options: [{ label: 'Y', description: 'y' }] },
      { question: 'Fourth?', header: 'Four', multiSelect: false, options: [{ label: 'Z', description: 'z' }] },
    ]);

    expect(
      parseAskUserQuestionInput({
        questions: [{ question: 'Minimal?', options: [{ label: 'Only' }], multiSelect: true }],
      }),
    ).toEqual([
      {
        question: 'Minimal?',
        header: '',
        multiSelect: true,
        options: [{ label: 'Only', description: '' }],
      },
    ]);

    expect(parseAskUserQuestionInput({})).toBeNull();
    expect(parseAskUserQuestionInput({ questions: 'nope' })).toBeNull();
    expect(parseAskUserQuestionInput({ questions: [] })).toBeNull();
    expect(
      parseAskUserQuestionInput({ questions: [{ question: 'No options?', header: 'H', options: [] }] }),
    ).toBeNull();
    expect(
      parseAskUserQuestionInput({
        questions: [{ question: 'Bad option?', header: 'H', options: [{ description: 'missing label' }] }],
      }),
    ).toBeNull();
  });

  it('normalizes turn results for success, error subtypes, and interrupted turns', () => {
    const success = {
      type: 'result',
      subtype: 'success',
      uuid: 'r1',
      session_id: 's',
      duration_ms: 1234,
      total_cost_usd: 0.0123,
      num_turns: 2,
      is_error: false,
      result: 'done',
      stop_reason: 'end_turn',
      permission_denials: [],
    } as unknown as SDKResultMessage;

    expect(normalizeTurnResult(success, false)).toEqual({
      kind: 'turn_result',
      id: 'r1',
      subtype: 'success',
      durationMs: 1234,
      costUsd: 0.0123,
      numTurns: 2,
    });

    const error = {
      type: 'result',
      subtype: 'error_during_execution',
      uuid: 'r2',
      session_id: 's',
      duration_ms: 50,
      total_cost_usd: 0.5,
      num_turns: 3,
      is_error: true,
      errors: ['boom'],
    } as unknown as SDKResultMessage;

    expect(normalizeTurnResult(error, false)).toEqual({
      kind: 'turn_result',
      id: 'r2',
      subtype: 'error_during_execution',
      durationMs: 50,
      costUsd: 0.5,
      numTurns: 3,
      errors: ['boom'],
    });

    expect(normalizeTurnResult(error, true)).toMatchObject({
      kind: 'turn_result',
      id: 'r2',
      subtype: 'interrupted',
      durationMs: 50,
      costUsd: 0.5,
      numTurns: 3,
    });

    for (const subtype of [
      'error_max_turns',
      'error_max_budget_usd',
      'error_max_structured_output_retries',
    ] as const) {
      const result = { ...error, subtype } as unknown as SDKResultMessage;
      expect(normalizeTurnResult(result, false).subtype).toBe(subtype);
    }
  });
});

describe('mapSlashCommands', () => {
  it('filters terminal-only commands and omits empty optional fields', () => {
    const raw: SlashCommand[] = [
      { name: 'help', description: 'Show help', argumentHint: '[topic]' },
      { name: 'exit', description: 'Exit CLI', argumentHint: '' },
      { name: 'review', description: 'Review code', argumentHint: '', aliases: ['rv'] },
      { name: 'cost', description: 'Show cost', argumentHint: '', aliases: [] },
    ];

    expect(mapSlashCommands(raw, new Set(['exit']))).toEqual([
      { name: 'help', description: 'Show help', argumentHint: '[topic]' },
      { name: 'review', description: 'Review code', aliases: ['rv'] },
      { name: 'cost', description: 'Show cost' },
    ]);
  });

  it('keeps all commands when terminal set is empty and drops whitespace-only hints', () => {
    const raw: SlashCommand[] = [
      { name: 'clear', description: 'Clear', argumentHint: '   ' },
    ];

    expect(mapSlashCommands(raw, new Set())).toEqual([
      { name: 'clear', description: 'Clear' },
    ]);
  });
});
