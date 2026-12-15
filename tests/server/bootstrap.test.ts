import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { SDKSessionInfo } from '@anthropic-ai/claude-agent-sdk';
import { buildBootstrap } from '../../server/bootstrap';
import { PermissionBroker } from '../../server/permissions';
import { RuntimeManager } from '../../server/runtime/manager';
import { SessionCatalog, type RuntimeSessionLite } from '../../server/session-catalog';
import { StateStore } from '../../server/state-store';
import { FakeSdkAdapter } from '../helpers/fake-sdk';

type SeedSession = SDKSessionInfo & { programmatic?: boolean };

const managers: RuntimeManager[] = [];
const tempDirs: string[] = [];

async function createState(): Promise<StateStore> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lcw-bootstrap-'));
  tempDirs.push(dir);
  const store = new StateStore(path.join(dir, 'state.json'));
  await store.load();
  return store;
}

afterEach(async () => {
  for (const manager of managers.splice(0)) {
    await manager.shutdown().catch(() => undefined);
  }
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

function seedSdk(): FakeSdkAdapter {
  const sdk = new FakeSdkAdapter();
  sdk.sessions = [
    { sessionId: 'ext1', summary: 'Ext summary', cwd: 'C:/proj/a', lastModified: 30 },
    {
      sessionId: 'int1',
      summary: 'Internal summary',
      cwd: 'C:/proj/b',
      lastModified: 20,
      programmatic: true,
    },
    { sessionId: 'arch1', summary: 'Archived summary', cwd: 'C:/proj/a', lastModified: 15, archived: true },
  ] as SeedSession[];
  return sdk;
}

const ASK_QUESTIONS_INPUT: Record<string, unknown> = {
  questions: [
    {
      question: 'Which database?',
      header: 'Database',
      options: [
        { label: 'Postgres', description: 'Relational' },
        { label: 'SQLite', description: 'Embedded' },
      ],
      multiSelect: false,
    },
  ],
};

interface Harness {
  catalog: SessionCatalog;
  manager: RuntimeManager;
  broker: PermissionBroker;
  sdk: FakeSdkAdapter;
  state: StateStore;
  deps: {
    catalog: SessionCatalog;
    manager: RuntimeManager;
    permissions: PermissionBroker;
    getCliVersion: () => Promise<string | null>;
  };
}

async function createHarness(opts: { catalogSeesRuntimes?: boolean } = {}): Promise<Harness> {
  const sdk = seedSdk();
  const state = await createState();
  const broker = new PermissionBroker({ emit: () => undefined, now: () => 1_000 });
  const manager = new RuntimeManager(
    { sdk, state, permissions: broker, emit: () => undefined },
    { sweepIntervalMs: 0 },
  );
  managers.push(manager);
  const runtimeSessions: () => RuntimeSessionLite[] =
    opts.catalogSeesRuntimes === false ? () => [] : () => manager.listRuntimeSessions();
  const catalog = new SessionCatalog({ sdk, state, runtimeSessions });
  await catalog.refresh();
  return {
    catalog,
    manager,
    broker,
    sdk,
    state,
    deps: {
      catalog,
      manager,
      permissions: broker,
      getCliVersion: async () => '2.1.347',
    },
  };
}

describe('buildBootstrap', () => {
  it('returns catalog sessions and projects for the requested scope and archive flag', async () => {
    const h = await createHarness();
    const pendingPermission = h.broker.handleToolPermission({
      sessionId: 'ext1',
      toolName: 'Bash',
      input: { command: 'npm test' },
      requestId: 'req-1',
      toolUseId: 'tu-1',
      signal: new AbortController().signal,
    });
    const pendingQuestion = h.broker.handleToolPermission({
      sessionId: 'ext1',
      toolName: 'AskUserQuestion',
      input: ASK_QUESTIONS_INPUT,
      requestId: 'q-1',
      toolUseId: 'tu-q',
      signal: new AbortController().signal,
    });

    const defaults = await buildBootstrap(h.deps, { scope: 'default', includeArchived: false });
    expect(defaults.sessions.map((session) => session.sessionId)).toEqual(['ext1']);
    expect(defaults.projects).toEqual(
      h.catalog.getProjects({ scope: 'default', includeArchived: false }),
    );
    expect(defaults.defaultModel).toBeNull();
    expect(defaults.defaultPermissionMode).toBe('default');
    expect(defaults.claudeCodeVersion).toBe('2.1.347');
    expect(defaults.pendingPermissions.map((request) => request.requestId)).toEqual(['req-1']);
    expect(defaults.pendingQuestions.map((request) => request.requestId)).toEqual(['q-1']);

    // The payload carries snapshot copies: mutating it must not touch broker state.
    defaults.pendingPermissions.push({ ...defaults.pendingPermissions[0]!, requestId: 'injected' });
    expect(h.broker.getPendingPermissions().map((request) => request.requestId)).toEqual(['req-1']);

    const all = await buildBootstrap(h.deps, { scope: 'all', includeArchived: true });
    expect(all.sessions.map((session) => session.sessionId)).toEqual(['ext1', 'int1', 'arch1']);
    expect(all.projects).toEqual(
      h.catalog.getProjects({ scope: 'all', includeArchived: true }),
    );

    const allNoArchived = await buildBootstrap(h.deps, { scope: 'all', includeArchived: false });
    expect(allNoArchived.sessions.map((session) => session.sessionId)).toEqual(['ext1', 'int1']);

    h.broker.cancelForSession('ext1');
    await Promise.all([pendingPermission, pendingQuestion]);
  });

  it('merges active runtime cwds into allowedRoots, deduping case-insensitively with catalog casing', async () => {
    const h = await createHarness({ catalogSeesRuntimes: false });
    await h.manager.createSession({
      sessionId: 'a1111111-1111-4111-8111-111111111111',
      cwd: 'c:/PROJ/A',
      prompt: 'one',
      clientMessageId: 'c-1',
    });
    await h.manager.createSession({
      sessionId: 'b2222222-2222-4222-8222-222222222222',
      cwd: 'C:/runtime-only',
      prompt: 'two',
      clientMessageId: 'c-2',
    });

    const payload = await buildBootstrap(h.deps, { scope: 'default', includeArchived: false });
    expect(payload.allowedRoots).toEqual(['C:/proj/a', 'C:/proj/b', 'C:/runtime-only']);

    // A catalog that already folds runtime cwds into allowedRoots yields the same union.
    const wiredCatalog = new SessionCatalog({
      sdk: h.sdk,
      state: h.state,
      runtimeSessions: () => h.manager.listRuntimeSessions(),
    });
    await wiredCatalog.refresh();
    const wired = await buildBootstrap(
      {
        catalog: wiredCatalog,
        manager: h.manager,
        permissions: h.broker,
        getCliVersion: async () => '2.1.347',
      },
      { scope: 'default', includeArchived: false },
    );
    expect(wired.allowedRoots).toEqual(payload.allowedRoots);
  });

  it('reports null claudeCodeVersion when the detector fails', async () => {
    const h = await createHarness();
    const payload = await buildBootstrap(
      {
        ...h.deps,
        getCliVersion: async () => {
          throw new Error('probe failed');
        },
      },
      { scope: 'default', includeArchived: false },
    );
    expect(payload.claudeCodeVersion).toBeNull();
  });
});
