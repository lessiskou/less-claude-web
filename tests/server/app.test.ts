import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { SDKSessionInfo, SessionMessage } from '@anthropic-ai/claude-agent-sdk';
import type { FastifyInstance } from 'fastify';
import { afterEach, expect, it } from 'vitest';
import { buildApp } from '../../server/app';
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
}

async function createHarness(): Promise<Harness> {
  const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lcw-app-'));
  tempDirs.push(homeDir);
  // dev:true keeps buildApp away from the static web/dist plugin; the
  // temporary homeDir keeps the real state file out of these tests.
  const config = loadConfig({}, { dev: true, homeDir });
  const sdk = seedSdk();
  const context = await createContext({ config, sdk });
  await context.state.addWebSession(KNOWN_SESSION_ID);
  await context.catalog.refresh();
  const app = buildApp(context, { logger: false });
  apps.push(app);
  contexts.push(context);
  return { app, context };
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
