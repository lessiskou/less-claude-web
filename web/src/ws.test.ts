import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClientMessage, ServerEvent } from '../../shared/types';
import { WsClient, type WsStatus } from './ws';

class FakeSocket {
  readonly sent: string[] = [];
  closedByClient = false;
  onopen: ((ev?: unknown) => void) | null = null;
  onclose: ((ev?: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: ((ev?: unknown) => void) | null = null;

  constructor(readonly url: string) {}

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closedByClient = true;
  }

  fireOpen(): void {
    this.onopen?.(undefined);
  }

  fireClose(): void {
    this.onclose?.(undefined);
  }

  fireMessage(event: ServerEvent): void {
    this.onmessage?.({ data: JSON.stringify(event) });
  }
}

const promptMessage: ClientMessage = {
  type: 'refresh_sessions',
  scope: 'default',
  includeArchived: false,
};

describe('WsClient', () => {
  let sockets: FakeSocket[];
  let statuses: WsStatus[];
  let events: ServerEvent[];
  let client: WsClient;

  function makeClient(url?: string): WsClient {
    return new WsClient({
      url,
      createSocket: (socketUrl) => {
        const socket = new FakeSocket(socketUrl);
        sockets.push(socket);
        return socket as unknown as WebSocket;
      },
      onEvent: (event) => events.push(event),
      onStatus: (status) => statuses.push(status),
    });
  }

  beforeEach(() => {
    vi.useFakeTimers();
    sockets = [];
    statuses = [];
    events = [];
    client = makeClient('ws://test.local/ws');
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('connect 报告 connecting，socket 打开后报告 open', () => {
    client.connect();
    expect(client.status).toBe('connecting');
    expect(statuses).toEqual(['connecting']);

    sockets[0]!.fireOpen();
    expect(client.status).toBe('open');
    expect(statuses).toEqual(['connecting', 'open']);
  });

  it('连接断开后 1 秒重连', () => {
    client.connect();
    sockets[0]!.fireOpen();
    sockets[0]!.fireClose();

    expect(client.status).toBe('closed');
    expect(sockets).toHaveLength(1);

    vi.advanceTimersByTime(999);
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(2);
    expect(client.status).toBe('connecting');
  });

  it('连续断开（未成功打开）第二次等待 2 秒', () => {
    client.connect();
    sockets[0]!.fireOpen();
    sockets[0]!.fireClose();
    vi.advanceTimersByTime(1_000);
    expect(sockets).toHaveLength(2);

    // 第二次连接未打开就断开 → 延长到 2s
    sockets[1]!.fireClose();
    vi.advanceTimersByTime(1_999);
    expect(sockets).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(3);
  });

  it('成功打开后重置重连延迟', () => {
    client.connect();
    sockets[0]!.fireOpen();
    sockets[0]!.fireClose();
    vi.advanceTimersByTime(1_000);
    expect(sockets).toHaveLength(2);

    sockets[1]!.fireOpen();
    sockets[1]!.fireClose();
    vi.advanceTimersByTime(999);
    expect(sockets).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(3);
  });

  it('未打开时 send 被丢弃', () => {
    client.connect();
    client.send(promptMessage);
    expect(sockets[0]!.sent).toHaveLength(0);

    sockets[0]!.fireOpen();
    client.send(promptMessage);
    expect(sockets[0]!.sent).toHaveLength(1);
    expect(JSON.parse(sockets[0]!.sent[0]!)).toEqual(promptMessage);

    sockets[0]!.fireClose();
    client.send(promptMessage);
    expect(sockets[0]!.sent).toHaveLength(1);
  });

  it('每次重新打开都会收到 onStatus(open)', () => {
    client.connect();
    sockets[0]!.fireOpen();
    sockets[0]!.fireClose();
    vi.advanceTimersByTime(1_000);
    sockets[1]!.fireOpen();

    expect(client.status).toBe('open');
    expect(statuses.filter((status) => status === 'open')).toHaveLength(2);
  });

  it('收到服务端消息时回调 onEvent', () => {
    client.connect();
    sockets[0]!.fireOpen();
    sockets[0]!.fireMessage({ type: 'sessions_updated', sessions: [], projects: [] });

    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe('sessions_updated');
  });

  it('主动 close 后不再重连', () => {
    client.connect();
    sockets[0]!.fireOpen();
    client.close();

    expect(client.status).toBe('closed');
    vi.advanceTimersByTime(20_000);
    expect(sockets).toHaveLength(1);
  });

  it('默认地址由 location 派生', () => {
    const derived = makeClient();
    derived.connect();

    const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
    expect(sockets[0]!.url).toBe(`${protocol}://${location.host}/ws`);
  });
});
