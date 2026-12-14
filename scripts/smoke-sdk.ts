import { randomUUID } from 'node:crypto';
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
  type SDKSystemMessage,
} from '@anthropic-ai/claude-agent-sdk';
import { loadConfig } from '../server/config';

const PROMPT = '只回复 OK，不要调用工具。';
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

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
    }
  }
  return collected;
}

async function runAttempt(attempt: Attempt): Promise<AttemptOutcome> {
  const sessionId = randomUUID();
  const abortController = new AbortController();
  let timer: NodeJS.Timeout | undefined;

  const q = query({
    prompt: PROMPT,
    options: {
      cwd: process.cwd(),
      systemPrompt: { type: 'preset', preset: 'claude_code' },
      permissionMode: 'dontAsk',
      maxTurns: 1,
      sessionId,
      abortController,
      ...attempt.options,
    },
  });

  let collected: CollectedMessages;
  try {
    collected = await Promise.race([
      collectMessages(q),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          abortController.abort();
          reject(new Error(`query 在 ${QUERY_TIMEOUT_MS}ms 内未完成`));
        }, QUERY_TIMEOUT_MS);
      }),
    ]);
  } catch (error) {
    return { label: attempt.label, ok: false, protocolMismatch: false, reason: `query 失败: ${errorMessage(error)}` };
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
    try {
      q.close();
    } catch {
      /* already closed */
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
  console.log(`init session_id=${init.session_id} model=${init.model} apiKeySource=${init.apiKeySource}`);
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

  const info = await getSessionInfo(sessionId);
  const messages = await getSessionMessages(sessionId);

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
    if (Object.keys(settingsEnv).length > 0) {
      attempts.push({
        label: 'settings-env+claude-executable',
        options: {
          env: { ...process.env, ...settingsEnv },
          pathToClaudeCodeExecutable: claudeExecutable,
        },
      });
    }
  }

  for (const attempt of attempts) {
    const outcome = await runAttempt(attempt);
    if (outcome.ok) {
      console.log(`Smoke 通过（backend=${outcome.label}）`);
      return;
    }
    console.error(`backend=${outcome.label} 失败: ${outcome.reason}`);
    if (outcome.protocolMismatch) {
      console.error('SDK 未使用预分配的 sessionId；这是协议级问题，按 BLOCKED 处理，不再尝试其他退路。');
      process.exitCode = 1;
      return;
    }
  }

  console.error('所有 SDK 配置尝试均失败。');
  process.exitCode = 1;
}

await main();
