import { describe, expect, it } from 'vitest';
import type { SessionMessage } from '@anthropic-ai/claude-agent-sdk';
import { HistoryService } from '../../server/history-service';
import { FakeSdkAdapter } from '../helpers/fake-sdk';

const ZERO_STATS = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  totalInputTokens: 0,
  cacheHitRate: 0,
  toolCalls: 0,
};

class RecordingHistorySdk extends FakeSdkAdapter {
  readonly messageCalls: unknown[][] = [];

  override async getSessionMessages(
    ...args: Parameters<FakeSdkAdapter['getSessionMessages']>
  ): Promise<SessionMessage[]> {
    this.messageCalls.push(args);
    return super.getSessionMessages(...args);
  }
}

function makeMessages(count: number): SessionMessage[] {
  return Array.from({ length: count }, (_, index) => ({
    type: 'user',
    uuid: `u-${index}`,
    session_id: 's1',
    parent_tool_use_id: null,
    parent_agent_id: null,
    message: { role: 'user', content: `message ${index}` },
  })) as unknown as SessionMessage[];
}

function createService(): { sdk: RecordingHistorySdk; service: HistoryService } {
  const sdk = new RecordingHistorySdk();
  sdk.messages['s1'] = makeMessages(450);
  return { sdk, service: new HistoryService({ sdk }) };
}

describe('HistoryService', () => {
  it('returns the latest 200 normalized items by default and passes only the session id to the SDK', async () => {
    const { sdk, service } = createService();

    const page = await service.getPage('s1');

    expect(page.total).toBe(450);
    expect(page.offset).toBe(250);
    expect(page.hasMore).toBe(true);
    expect(page.items).toHaveLength(200);
    expect(page.items[0]).toEqual({ kind: 'user', id: 'u-250', text: 'message 250' });
    expect(page.items[199]).toEqual({ kind: 'user', id: 'u-449', text: 'message 449' });

    expect(sdk.messageCalls).toHaveLength(1);
    expect(sdk.messageCalls[0]).toEqual(['s1']);
  });

  it('returns the requested window for an explicit offset and limit', async () => {
    const { service } = createService();

    const page = await service.getPage('s1', { offset: 50, limit: 200 });

    expect(page.total).toBe(450);
    expect(page.offset).toBe(50);
    expect(page.hasMore).toBe(true);
    expect(page.items).toHaveLength(200);
    expect(page.items[0]).toEqual({ kind: 'user', id: 'u-50', text: 'message 50' });
    expect(page.items[199]).toEqual({ kind: 'user', id: 'u-249', text: 'message 249' });
  });

  it('reports no earlier pages when offset is zero', async () => {
    const { service } = createService();

    const page = await service.getPage('s1', { offset: 0, limit: 200 });

    expect(page.total).toBe(450);
    expect(page.offset).toBe(0);
    expect(page.hasMore).toBe(false);
    expect(page.items).toHaveLength(200);
    expect(page.items[0]).toEqual({ kind: 'user', id: 'u-0', text: 'message 0' });
    expect(page.items[199]).toEqual({ kind: 'user', id: 'u-199', text: 'message 199' });
  });

  it('clamps limits into the 1..500 range', async () => {
    const { service } = createService();

    const zero = await service.getPage('s1', { limit: 0 });
    expect(zero.total).toBe(450);
    expect(zero.offset).toBe(449);
    expect(zero.hasMore).toBe(true);
    expect(zero.items).toEqual([{ kind: 'user', id: 'u-449', text: 'message 449' }]);

    const negative = await service.getPage('s1', { limit: -10 });
    expect(negative.offset).toBe(449);
    expect(negative.items).toHaveLength(1);

    const huge = await service.getPage('s1', { limit: 9999 });
    expect(huge.offset).toBe(0);
    expect(huge.hasMore).toBe(false);
    expect(huge.items).toHaveLength(450);
    expect(huge.items[0]).toEqual({ kind: 'user', id: 'u-0', text: 'message 0' });
    expect(huge.items[449]).toEqual({ kind: 'user', id: 'u-449', text: 'message 449' });

    const hugeWithOffset = await service.getPage('s1', { offset: 50, limit: 9999 });
    expect(hugeWithOffset.offset).toBe(50);
    expect(hugeWithOffset.hasMore).toBe(true);
    expect(hugeWithOffset.items).toHaveLength(400);
    expect(hugeWithOffset.items[0]).toEqual({ kind: 'user', id: 'u-50', text: 'message 50' });
    expect(hugeWithOffset.items[399]).toEqual({ kind: 'user', id: 'u-449', text: 'message 449' });
  });

  it('clamps explicit offsets into 0..total', async () => {
    const { service } = createService();

    const negative = await service.getPage('s1', { offset: -10, limit: 200 });
    expect(negative.offset).toBe(0);
    expect(negative.hasMore).toBe(false);
    expect(negative.items).toHaveLength(200);
    expect(negative.items[0]).toEqual({ kind: 'user', id: 'u-0', text: 'message 0' });

    const beyond = await service.getPage('s1', { offset: 9999, limit: 200 });
    expect(beyond.total).toBe(450);
    expect(beyond.offset).toBe(450);
    expect(beyond.hasMore).toBe(true);
    expect(beyond.items).toEqual([]);
  });

  it('returns an empty page for empty or unknown sessions and never throws on SDK errors', async () => {
    const { sdk, service } = createService();
    sdk.messages['s1'] = [];

    const empty = await service.getPage('s1');
    expect(empty).toEqual({ items: [], offset: 0, total: 0, hasMore: false, stats: ZERO_STATS });

    const unknown = await service.getPage('missing');
    expect(unknown).toEqual({ items: [], offset: 0, total: 0, hasMore: false, stats: ZERO_STATS });
    expect(sdk.messageCalls).toContainEqual(['missing']);

    const failing = new HistoryService({
      sdk: {
        getSessionMessages: async () => {
          throw new Error('session not found');
        },
      },
    });
    const failed = await failing.getPage('missing');
    expect(failed).toEqual({ items: [], offset: 0, total: 0, hasMore: false, stats: ZERO_STATS });
  });

  it('respects a custom pageSize default and clamps it too', async () => {
    const sdk = new RecordingHistorySdk();
    sdk.messages['s1'] = makeMessages(450);

    const fifty = new HistoryService({ sdk, pageSize: 50 });
    const page = await fifty.getPage('s1');
    expect(page.total).toBe(450);
    expect(page.offset).toBe(400);
    expect(page.hasMore).toBe(true);
    expect(page.items).toHaveLength(50);
    expect(page.items[0]).toEqual({ kind: 'user', id: 'u-400', text: 'message 400' });
    expect(page.items[49]).toEqual({ kind: 'user', id: 'u-449', text: 'message 449' });

    const huge = new HistoryService({ sdk, pageSize: 9999 });
    const clamped = await huge.getPage('s1');
    expect(clamped.offset).toBe(0);
    expect(clamped.items).toHaveLength(450);
    expect(clamped.hasMore).toBe(false);
  });

  it('resolves the active conversation id for getPage and getStats', async () => {
    const sdk = new RecordingHistorySdk();
    sdk.messages['s2'] = [
      {
        type: 'assistant',
        uuid: 'a-1',
        session_id: 's2',
        parent_tool_use_id: null,
        parent_agent_id: null,
        message: {
          id: 'msg-1',
          content: [
            { type: 'text', text: 'hello' },
            { type: 'tool_use', id: 'tool-1', name: 'Read', input: {} },
          ],
          usage: {
            input_tokens: 10,
            output_tokens: 5,
            cache_read_input_tokens: 30,
            cache_creation_input_tokens: 0,
          },
        },
      },
    ] as unknown as SessionMessage[];
    const service = new HistoryService({
      sdk,
      resolveConversationId: (id) => (id === 's1' ? 's2' : id),
    });

    const page = await service.getPage('s1');
    expect(sdk.messageCalls).toEqual([['s2']]);
    expect(page.total).toBe(1);
    expect(page.stats).toEqual({
      inputTokens: 10,
      outputTokens: 5,
      cacheReadTokens: 30,
      cacheCreationTokens: 0,
      totalInputTokens: 40,
      cacheHitRate: 0.75,
      toolCalls: 1,
    });

    const stats = await service.getStats('s1');
    expect(sdk.messageCalls).toEqual([['s2'], ['s2']]);
    expect(stats).toEqual(page.stats);
  });

  it('returns zero stats when getStats cannot read the transcript', async () => {
    const failing = new HistoryService({
      sdk: {
        getSessionMessages: async () => {
          throw new Error('session not found');
        },
      },
    });

    expect(await failing.getStats('missing')).toEqual(ZERO_STATS);
  });
});
