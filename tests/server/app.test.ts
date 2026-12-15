import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { SDKMessage, SDKSessionInfo, SessionMessage } from '@anthropic-ai/claude-agent-sdk';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp, isAllowedUpgrade } from '../../server/app';
import { loadConfig } from '../../server/config';
import { createContext, type AppContext } from '../../server/context';
import type { BootstrapPayload, HistoryPage } from '../../shared/types';
import { FakeSdkAdapter } from '../helpers/fake-sdk';

type SeedSession = SDKSessionInfo & { programmatic?: boolean };

const KNOWN_SESSION_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const KNOWN_CWD = 'C:/proj/a';

const apps: FastifyInstance[] = [];
const contexts: AppContext[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  for (const app of apps.splice(0)) {
    await app.close().catch(() => undefined);
  }
  for (const context of contexts.splice(0)) {
    await context.manager.shutdown().catch(() => undefined);
  }
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

function seedSdk(): FakeSdkAdapter {
  const sdk = new FakeSdkAdapter();
  sdk.sessions = [
    {
      sessionId: KNOWN_SESSION_ID,
      summary: 'Known session',
      cwd: KNOWN_CWD,
      lastModified: 10,
    },
  ] as SeedSession[];
  sdk.messages[KNOWN_SESSION_ID] = [
    {
      type: 'user',
      uuid: 'u-1',
      session_id: KNOWN_SESSION_ID,
      parent_tool_use_id: null,
      parent_agent_id: null,
      message: { role: 'user', content: 'hello' },
    },
  ] as unknown as SessionMessage[];
  return sdk;
}

interface Harness {
  app: FastifyInstance;
  context: AppContext;
  sdk: FakeSdkAdapter;
}

async function createHarness(cliVersion: () => Promise<string | null> = async () => null): Promise<Harness> {
  const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lcw-app-'));
  tempDirs.push(homeDir);
  // dev:true keeps buildApp away from the static web/dist plugin; the
  // temporary homeDir keeps the real state file out of these tests.
  const config = loadConfig({}, { dev: true, homeDir });
  const sdk = seedSdk();
  const context = await createContext({ config, sdk, cliVersion });
  await context.state.addWebSession(KNOWN_SESSION_ID);
  await context.catalog.refresh();
  const app = buildApp(context, { logger: false });
  apps.push(app);
  contexts.push(context);
  return { app, context, sdk };
}

it('serves GET /api/health', async () => {
  const { app } = await createHarness();

  const res = await app.inject({ method: 'GET', url: '/api/health' });

  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({ ok: true });
});

it('serves the bootstrap payload and rejects invalid scope or archive flags', async () => {
  const { app } = await createHarness();

  const res = await app.inject({
    method: 'GET',
    url: '/api/bootstrap?scope=default&includeArchived=0',
  });
  expect(res.statusCode).toBe(200);
  const payload = res.json() as BootstrapPayload;
  expect(payload.sessions.map((session) => session.sessionId)).toEqual([KNOWN_SESSION_ID]);
  expect(payload.sessions[0]).toMatchObject({
    source: 'web',
    status: 'idle',
    runtimeActive: false,
    queuedCount: 0,
  });
  expect(payload.projects.map((project) => project.key)).toEqual([KNOWN_CWD]);
  expect(payload.allowedRoots).toEqual([KNOWN_CWD]);
  expect(payload.defaultModel).toBeNull();
  expect(payload.defaultPermissionMode).toBe('default');
  expect(payload.claudeCodeVersion).toBeNull();
  expect(payload.pendingPermissions).toEqual([]);
  expect(payload.pendingQuestions).toEqual([]);

  const badScope = await app.inject({
    method: 'GET',
    url: '/api/bootstrap?scope=everything&includeArchived=0',
  });
  expect(badScope.statusCode).toBe(400);
  expect(badScope.json()).toEqual({ error: 'bad_request' });

  const badArchived = await app.inject({
    method: 'GET',
    url: '/api/bootstrap?scope=default&includeArchived=yes',
  });
  expect(badArchived.statusCode).toBe(400);
  expect(badArchived.json()).toEqual({ error: 'bad_request' });
});

it('serves the injected Claude Code CLI version in /api/bootstrap', async () => {
  const { app } = await createHarness(async () => '2.1.347');

  const res = await app.inject({
    method: 'GET',
    url: '/api/bootstrap?scope=default&includeArchived=0',
  });

  expect(res.statusCode).toBe(200);
  expect((res.json() as BootstrapPayload).claudeCodeVersion).toBe('2.1.347');
});

it('resolves history stats through the new conversation id after conversation_reset', async () => {
  const { context, sdk } = await createHarness();
  const NEW_CONVERSATION_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  sdk.messages[NEW_CONVERSATION_ID] = [
    {
      type: 'assistant',
      uuid: 'a-new',
      session_id: NEW_CONVERSATION_ID,
      parent_tool_use_id: null,
      parent_agent_id: null,
      message: {
        id: 'msg-new',
        role: 'assistant',
        content: [{ type: 'text', text: 'fresh conversation' }],
        usage: {
          input_tokens: 10,
          output_tokens: 5,
          cache_read_input_tokens: 20,
          cache_creation_input_tokens: 0,
        },
      },
    } as unknown as SessionMessage,
  ];

  await context.manager.sendPrompt({
    sessionId: KNOWN_SESSION_ID,
    cwd: KNOWN_CWD,
    text: 'hi',
    clientMessageId: 'c-1',
  });
  const handle = sdk.queries.at(-1);
  expect(handle).toBeDefined();
  handle!.pushMessage({
    type: 'conversation_reset',
    new_conversation_id: NEW_CONVERSATION_ID,
    uuid: 'cr-1',
    session_id: KNOWN_SESSION_ID,
  } as unknown as SDKMessage);

  let resolved = false;
  for (let i = 0; i < 200; i += 1) {
    if (context.manager.resolveConversationId(KNOWN_SESSION_ID) === NEW_CONVERSATION_ID) {
      resolved = true;
      break;
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  expect(resolved).toBe(true);

  const stats = await context.history.getStats(KNOWN_SESSION_ID);
  expect(stats).toMatchObject({
    inputTokens: 10,
    outputTokens: 5,
    cacheReadTokens: 20,
    cacheCreationTokens: 0,
    totalInputTokens: 30,
    toolCalls: 0,
  });
});

it('serves session history and maps missing or malformed requests', async () => {
  const { app } = await createHarness();

  const ok = await app.inject({
    method: 'GET',
    url: `/api/sessions/${KNOWN_SESSION_ID}/messages?limit=10&offset=0`,
  });
  expect(ok.statusCode).toBe(200);
  const page = ok.json() as HistoryPage;
  expect(page.total).toBe(1);
  expect(page.offset).toBe(0);
  expect(page.hasMore).toBe(false);
  expect(page.items).toEqual([{ kind: 'user', id: 'u-1', text: 'hello' }]);
  expect(page.stats).toEqual({
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    totalInputTokens: 0,
    cacheHitRate: 0,
    toolCalls: 0,
  });

  const missing = await app.inject({
    method: 'GET',
    url: '/api/sessions/unknown-id/messages',
  });
  expect(missing.statusCode).toBe(404);
  expect(missing.json()).toEqual({ error: 'unknown_session' });

  const badLimit = await app.inject({
    method: 'GET',
    url: `/api/sessions/${KNOWN_SESSION_ID}/messages?limit=abc`,
  });
  expect(badLimit.statusCode).toBe(400);
  expect(badLimit.json()).toEqual({ error: 'bad_request' });

  const badOffset = await app.inject({
    method: 'GET',
    url: `/api/sessions/${KNOWN_SESSION_ID}/messages?offset=-1`,
  });
  expect(badOffset.statusCode).toBe(400);
  expect(badOffset.json()).toEqual({ error: 'bad_request' });
});

it('serves session stats and returns 404 for an unknown session', async () => {
  const h = await createHarness();
  h.sdk.messages[KNOWN_SESSION_ID] = [
    ...h.sdk.messages[KNOWN_SESSION_ID]!,
    {
      type: 'assistant',
      uuid: 'a-1',
      session_id: KNOWN_SESSION_ID,
      parent_tool_use_id: null,
      parent_agent_id: null,
      message: {
        id: 'msg-1',
        content: [{ type: 'tool_use', id: 'tool-1', name: 'Read', input: {} }],
        usage: {
          input_tokens: 100,
          output_tokens: 20,
          cache_read_input_tokens: 300,
          cache_creation_input_tokens: 50,
        },
      },
    } as unknown as SessionMessage,
  ];

  const ok = await h.app.inject({
    method: 'GET',
    url: `/api/sessions/${KNOWN_SESSION_ID}/stats`,
  });
  expect(ok.statusCode).toBe(200);
  expect(ok.json()).toEqual({
    inputTokens: 100,
    outputTokens: 20,
    cacheReadTokens: 300,
    cacheCreationTokens: 50,
    totalInputTokens: 450,
    cacheHitRate: 300 / 450,
    toolCalls: 1,
  });

  const missing = await h.app.inject({
    method: 'GET',
    url: '/api/sessions/unknown-id/stats',
  });
  expect(missing.statusCode).toBe(404);
  expect(missing.json()).toEqual({ error: 'unknown_session' });
});

describe('WS upgrade Host/Origin 校验', () => {
  it('放行回环 Host 搭配 dev/app Origin 或无 Origin 的升级', () => {
    expect(isAllowedUpgrade({ host: '127.0.0.1:3000', origin: 'http://localhost:5173' })).toBe(true);
    expect(isAllowedUpgrade({ host: 'localhost:5173', origin: 'http://127.0.0.1:5173' })).toBe(true);
    expect(isAllowedUpgrade({ host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000' })).toBe(true);
    expect(isAllowedUpgrade({ host: 'localhost:3000', origin: 'http://localhost:3000' })).toBe(true);
    // 无 Origin：非浏览器 CLI 客户端放行。
    expect(isAllowedUpgrade({ host: '127.0.0.1:3000' })).toBe(true);
    expect(isAllowedUpgrade({ host: 'localhost:3000' })).toBe(true);
  });

  it('拒绝外部 Origin、非回环 Host（DNS 重绑定）与缺失 Host', () => {
    expect(
      isAllowedUpgrade({ host: '127.0.0.1:3000', origin: 'http://evil.example.com' }),
    ).toBe(false);
    expect(
      isAllowedUpgrade({ host: 'evil.example.com', origin: 'http://evil.example.com' }),
    ).toBe(false);
    expect(isAllowedUpgrade({ host: '127.0.0.1:3000', origin: 'null' })).toBe(false);
    expect(isAllowedUpgrade({ host: '127.0.0.1:3000', origin: 'not a url' })).toBe(false);
    expect(isAllowedUpgrade({ origin: 'http://127.0.0.1:3000' })).toBe(false);
    expect(isAllowedUpgrade({})).toBe(false);
  });
});
