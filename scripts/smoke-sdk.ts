import { randomUUID, type UUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  getSessionInfo,
  getSessionMessages,
  query,
  type Options,
  type Query,
  type SDKResultMessage,
  type SDKSessionInfo,
  type SDKSystemMessage,
  type SDKUserMessage,
  type SessionMessage,
} from '@anthropic-ai/claude-agent-sdk';
import { loadConfig } from '../server/config';

const INPUT_PROMPT = '只回复 OK，不要调用工具。';
const QUERY_TIMEOUT_MS = 90_000;

interface CollectedMessages {
  init?: SDKSystemMessage;
  result?: SDKResultMessage;
}

interface AttemptOutcome {
  label: string;
  ok: boolean;
  protocolMismatch: boolean;
  reason?: string;
}

interface Attempt {
  label: string;
  options: Partial<Options>;
}

interface InputStreamHandle {
  stream: AsyncIterable<SDKUserMessage>;
  release: () => void;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 生产环境使用 streaming input：先推入一条用户消息，然后保持输入流打开，
 * 直到收到 result 后再释放（输入流结束即让 CLI 收尾退出）。
 */
function createInputStream(clientMessageId: UUID): InputStreamHandle {
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });

  async function* generate(): AsyncGenerator<SDKUserMessage> {
    yield {
      type: 'user',
      uuid: clientMessageId,
      message: { role: 'user', content: INPUT_PROMPT },
      parent_tool_use_id: null,
    };
    await released;
  }

  return { stream: generate(), release };
}

async function withTimeout<T>(label: string, task: () => Promise<T>, abort: () => void): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      task(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          abort();
          reject(new Error(`${label} 在 ${QUERY_TIMEOUT_MS}ms 内未完成`));
        }, QUERY_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

async function readSettingsEnv(settingsPath: string): Promise<Record<string, string>> {
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(settingsPath, 'utf8'));
    if (typeof parsed !== 'object' || parsed === null) {
      return {};
    }
    const env = (parsed as { env?: unknown }).env;
    if (typeof env !== 'object' || env === null) {
      return {};
    }
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(env as Record<string, unknown>)) {
      if (typeof value === 'string') {
        out[key] = value;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function findClaudeExecutable(): string | undefined {
  const pathVar = process.env.PATH ?? '';
  const extensions = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const rawDir of pathVar.split(path.delimiter)) {
    const dir = rawDir.replace(/^"(.*)"$/, '$1');
    if (!dir) {
      continue;
    }
    for (const ext of extensions) {
      const candidate = path.join(dir, `claude${ext}`);
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return undefined;
}

async function collectMessages(q: Query): Promise<CollectedMessages> {
  const collected: CollectedMessages = {};
  for await (const message of q) {
    if (message.type === 'system' && message.subtype === 'init') {
      collected.init = message;
    } else if (message.type === 'result') {
      collected.result = message;
      break;
    }
  }
  return collected;
}

function historyUserMessageIds(userMessages: SessionMessage[]): string {
  return userMessages.map((message) => message.uuid).join(', ') || '无';
}

async function runAttempt(attempt: Attempt): Promise<AttemptOutcome> {
  const sessionId = randomUUID();
  const clientMessageId = randomUUID();
  const abortController = new AbortController();
  const input = createInputStream(clientMessageId);

  const q = query({
    prompt: input.stream,
    options: {
      cwd: process.cwd(),
      systemPrompt: { type: 'preset', preset: 'claude_code' },
      includePartialMessages: true,
      allowDangerouslySkipPermissions: true,
      permissionMode: 'dontAsk',
      maxTurns: 1,
      sessionId,
      abortController,
      // settingSources intentionally omitted: production inherits user settings/proxy auth.
      ...attempt.options,
    },
  });

  let collected: CollectedMessages;
  let completed = false;
  try {
    collected = await withTimeout('query', () => collectMessages(q), () => abortController.abort());
    completed = true;
  } catch (error) {
    return { label: attempt.label, ok: false, protocolMismatch: false, reason: `query 失败: ${errorMessage(error)}` };
  } finally {
    input.release();
    if (!completed) {
      try {
        q.close();
      } catch {
        /* already closed */
      }
    }
  }

  const { init, result } = collected;
  if (!init) {
    return { label: attempt.label, ok: false, protocolMismatch: false, reason: '未收到 system/init 消息' };
  }
  if (!result) {
    return { label: attempt.label, ok: false, protocolMismatch: false, reason: '未收到 result 消息' };
  }

  console.log(`backend=${attempt.label}`);
  console.log(`preassigned sessionId=${sessionId}`);
  console.log(`init session_id=${init.session_id} model=${init.model} apiKeySource=${init.apiKeySource}`);
  console.log(`session_id match=${init.session_id === sessionId ? 'YES' : 'NO'}`);
  console.log(`result subtype=${result.subtype} is_error=${result.is_error}`);

  if (init.session_id !== sessionId) {
    return {
      label: attempt.label,
      ok: false,
      protocolMismatch: true,
      reason: `init session_id (${init.session_id}) != 预分配 UUID (${sessionId})`,
    };
  }

  if (result.is_error !== false) {
    const detail = 'errors' in result && result.errors.length > 0 ? `: ${result.errors.join('; ')}` : '';
    return { label: attempt.label, ok: false, protocolMismatch: false, reason: `result 以错误结束 (${result.subtype})${detail}` };
  }

  let info: SDKSessionInfo | undefined;
  let messages: SessionMessage[];
  try {
    info = await withTimeout('getSessionInfo', () => getSessionInfo(sessionId), () => abortController.abort());
    messages = await withTimeout(
      'getSessionMessages',
      () => getSessionMessages(sessionId),
      () => abortController.abort(),
    );
  } catch (error) {
    return { label: attempt.label, ok: false, protocolMismatch: false, reason: `读取会话历史失败: ${errorMessage(error)}` };
  }

  if (!info) {
    return { label: attempt.label, ok: false, protocolMismatch: false, reason: 'getSessionInfo 未找到该会话' };
  }
  if (messages.length < 2) {
    return {
      label: attempt.label,
      ok: false,
      protocolMismatch: false,
      reason: `getSessionMessages 仅返回 ${messages.length} 条消息（期望 >= 2）`,
    };
  }

  console.log(`clientMessageId=${clientMessageId}`);
  const userMessages = messages.filter((message) => message.type === 'user');
  const historyUserMessage = userMessages.find((message) => message.uuid === clientMessageId);
  if (!historyUserMessage) {
    const observed = userMessages.slice(0, 3).map((message) => ({ uuid: message.uuid, message: message.message }));
    console.error(`history user messages (uuid + shape): ${JSON.stringify(observed)}`);
    return {
      label: attempt.label,
      ok: false,
      protocolMismatch: true,
      reason: `历史用户消息 uuid (${historyUserMessageIds(userMessages)}) 未匹配 clientMessageId`,
    };
  }
  console.log(`history user uuid=${historyUserMessage.uuid} uuid match=YES`);
  console.log(`sessionInfo=found messages>=2 (count=${messages.length})`);
  return { label: attempt.label, ok: true, protocolMismatch: false };
}

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  const settingsEnv = await readSettingsEnv(config.settingsPath);
  const claudeExecutable = findClaudeExecutable();

  const attempts: Attempt[] = [{ label: 'default', options: {} }];

  if (Object.keys(settingsEnv).length > 0) {
    // 退路 A：显式把 ~/.claude/settings.json 的 env 传给子进程。
    attempts.push({
      label: 'settings-env',
      options: { env: { ...process.env, ...settingsEnv } },
    });
  }

  if (claudeExecutable) {
    // 退路 B：使用本机已安装的 claude 可执行文件。
    attempts.push({
      label: 'claude-executable',
      options: { pathToClaudeCodeExecutable: claudeExecutable },
    });
  }

  for (const attempt of attempts) {
    const outcome = await runAttempt(attempt);
    if (outcome.ok) {
      console.log(`Smoke 通过（backend=${outcome.label}）`);
      return;
    }
    console.error(`backend=${outcome.label} 失败: ${outcome.reason}`);
    if (outcome.protocolMismatch) {
      console.error('SDK 未保留预分配标识（session_id 或用户消息 uuid）；这是协议级问题，按 BLOCKED 处理，不再尝试其他退路。');
      process.exitCode = 1;
      return;
    }
  }

  console.error('所有 SDK 配置尝试均失败。');
  process.exitCode = 1;
}

await main();
