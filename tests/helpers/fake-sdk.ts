import type {
  PermissionResult,
  SDKMessage,
  SDKSessionInfo,
  SDKUserMessage,
  SessionMessage,
  SlashCommand,
} from '@anthropic-ai/claude-agent-sdk';
import type { PermissionMode } from '../../shared/types';
import type {
  CanUseToolAsk,
  RuntimeQueryHandle,
  RuntimeQueryInput,
  SdkAdapter,
} from '../../server/sdk/adapter';

export class FakeQueryHandle implements RuntimeQueryHandle {
  readonly receivedPrompts: SDKUserMessage[] = [];
  interruptCalls = 0;
  supportedCommandsResult: SlashCommand[] | null = null;
  private readonly input: RuntimeQueryInput;
  private readonly queue: SDKMessage[] = [];
  private readonly waiters: Array<() => void> = [];
  private ended = false;
  private promptClosed = false;

  constructor(input: RuntimeQueryInput) {
    this.input = input;
    void this.consumePrompt();
  }

  private async consumePrompt(): Promise<void> {
    try {
      for await (const prompt of this.input.prompt) {
        this.receivedPrompts.push(prompt);
      }
    } catch {
      // Treat a failing prompt stream as closed.
    } finally {
      this.promptClosed = true;
      this.checkAutoEnd();
    }
  }

  pushMessage(msg: SDKMessage): void {
    if (this.ended) {
      return;
    }
    this.queue.push(msg);
    this.notify();
  }

  finish(): void {
    this.ended = true;
    this.queue.length = 0;
    this.notify();
  }

  private checkAutoEnd(): void {
    if (this.promptClosed && this.queue.length === 0) {
      this.ended = true;
      this.notify();
    }
  }

  private notify(): void {
    const waiters = this.waiters.splice(0);
    for (const resolve of waiters) {
      resolve();
    }
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<SDKMessage, void> {
    for (;;) {
      if (this.ended) {
        return;
      }
      if (this.queue.length > 0) {
        const msg = this.queue.shift();
        if (msg === undefined) {
          continue;
        }
        const shouldEnd = this.promptClosed && this.queue.length === 0;
        if (shouldEnd) {
          this.ended = true;
        }
        yield msg;
        if (shouldEnd) {
          return;
        }
        continue;
      }
      if (this.promptClosed) {
        this.ended = true;
        return;
      }
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
      });
    }
  }

  async requestPermission(
    toolName: string,
    input: Record<string, unknown>,
    ask: CanUseToolAsk,
  ): Promise<PermissionResult | null> {
    return this.input.options.canUseTool(toolName, input, ask);
  }

  async interrupt(): Promise<void> {
    this.interruptCalls += 1;
  }

  async setModel(model?: string): Promise<void> {
    void model;
  }

  async setPermissionMode(mode: PermissionMode): Promise<{ mode?: PermissionMode }> {
    return { mode };
  }

  async supportedCommands(): Promise<SlashCommand[]> {
    if (this.supportedCommandsResult === null) {
      throw new Error('supportedCommands not configured');
    }
    return this.supportedCommandsResult;
  }
}

export class FakeSdkAdapter implements SdkAdapter {
  sessions: Array<SDKSessionInfo & { programmatic?: boolean }> = [];
  messages: Record<string, SessionMessage[]> = {};
  readonly queries: FakeQueryHandle[] = [];

  startQuery(input: RuntimeQueryInput): RuntimeQueryHandle {
    const handle = new FakeQueryHandle(input);
    this.queries.push(handle);
    return handle;
  }

  async listSessions(opts?: { includeProgrammatic?: boolean }): Promise<SDKSessionInfo[]> {
    if (opts?.includeProgrammatic === false) {
      return this.sessions.filter((session) => !isProgrammaticSession(session));
    }
    return [...this.sessions];
  }

  async getSessionInfo(sessionId: string): Promise<SDKSessionInfo | undefined> {
    return this.sessions.find((session) => session.sessionId === sessionId);
  }

  async getSessionMessages(
    sessionId: string,
    opts?: { limit?: number; offset?: number },
  ): Promise<SessionMessage[]> {
    const all = this.messages[sessionId] ?? [];
    const offset = opts?.offset !== undefined ? Math.max(0, opts.offset) : 0;
    if (opts?.limit !== undefined) {
      const limit = Math.max(0, opts.limit);
      return all.slice(offset, offset + limit);
    }
    return all.slice(offset);
  }
}

function isProgrammaticSession(session: SDKSessionInfo): boolean {
  return (session as SDKSessionInfo & { programmatic?: boolean }).programmatic === true;
}
