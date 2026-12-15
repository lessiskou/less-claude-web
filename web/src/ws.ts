import { WS_PATH, type ClientMessage, type ServerEvent } from '../../shared/types';

export type WsStatus = 'connecting' | 'open' | 'closed';

export interface WsClientOptions {
  /** 默认 ws(s)://location.host/ws，连接时派生。 */
  url?: string;
  onEvent(event: ServerEvent): void;
  onStatus(status: WsStatus): void;
  /** 测试注入用的 socket 工厂。 */
  createSocket?: (url: string) => WebSocket;
}

/** 重连退避序列；成功打开后重置。 */
const RECONNECT_DELAYS = [1_000, 2_000, 4_000, 8_000, 10_000] as const;

function defaultUrl(): string {
  const protocol = globalThis.location.protocol === 'https:' ? 'wss' : 'ws';
  return `${protocol}://${globalThis.location.host}${WS_PATH}`;
}

export class WsClient {
  private readonly opts: WsClientOptions;
  private socket: WebSocket | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private attempt = 0;
  private currentStatus: WsStatus = 'closed';
  private stopped = false;

  constructor(opts: WsClientOptions) {
    this.opts = opts;
  }

  get status(): WsStatus {
    return this.currentStatus;
  }

  connect(): void {
    this.stopped = false;
    if (this.socket !== null || this.timer !== null) {
      return;
    }
    this.openSocket();
  }

  send(message: ClientMessage): void {
    if (this.currentStatus !== 'open' || this.socket === null) {
      return;
    }
    this.socket.send(JSON.stringify(message));
  }

  close(): void {
    this.stopped = true;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const socket = this.socket;
    this.socket = null;
    if (socket !== null) {
      socket.onopen = null;
      socket.onclose = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.close();
    }
    this.setStatus('closed');
  }

  private setStatus(status: WsStatus): void {
    if (this.currentStatus === status) {
      return;
    }
    this.currentStatus = status;
    this.opts.onStatus(status);
  }

  private openSocket(): void {
    const url = this.opts.url ?? defaultUrl();
    this.setStatus('connecting');
    const create = this.opts.createSocket ?? ((target: string) => new WebSocket(target));
    const socket = create(url);
    this.socket = socket;

    socket.onopen = () => {
      if (this.socket !== socket) {
        return;
      }
      this.attempt = 0;
      this.setStatus('open');
    };

    socket.onclose = () => {
      if (this.socket !== socket) {
        return;
      }
      this.socket = null;
      this.setStatus('closed');
      if (this.stopped) {
        return;
      }
      this.scheduleReconnect();
    };

    socket.onerror = () => {
      // 错误总是伴随 close 事件处理。
    };

    socket.onmessage = (event: MessageEvent) => {
      if (this.socket !== socket) {
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        this.opts.onEvent(parsed as ServerEvent);
      }
    };
  }

  private scheduleReconnect(): void {
    const index = Math.min(this.attempt, RECONNECT_DELAYS.length - 1);
    const delay = RECONNECT_DELAYS[index] ?? RECONNECT_DELAYS[RECONNECT_DELAYS.length - 1]!;
    this.attempt += 1;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.stopped) {
        this.openSocket();
      }
    }, delay);
  }
}
