import { describe, expect, it } from 'vitest';
import type { SDKSessionInfo } from '@anthropic-ai/claude-agent-sdk';
import { SessionCatalog, type RuntimeSessionLite } from '../../server/session-catalog';
import type { SessionPreferences, StateStore } from '../../server/state-store';
import { FakeSdkAdapter } from '../helpers/fake-sdk';

type SeedSession = SDKSessionInfo & { programmatic?: boolean };

class RecordingCatalogSdk extends FakeSdkAdapter {
  readonly listCalls: Array<{ includeProgrammatic?: boolean } | undefined> = [];
  readonly infoCalls: string[] = [];
  infoOnlySessions: SDKSessionInfo[] = [];

  override async listSessions(opts?: { includeProgrammatic?: boolean }): Promise<SDKSessionInfo[]> {
    this.listCalls.push(opts);
    return super.listSessions(opts);
  }

  override async getSessionInfo(sessionId: string): Promise<SDKSessionInfo | undefined> {
    this.infoCalls.push(sessionId);
    const infoOnly = this.infoOnlySessions.find((session) => session.sessionId === sessionId);
    if (infoOnly !== undefined) {
      return infoOnly;
    }
    return super.getSessionInfo(sessionId);
  }
}

class FakeState implements Pick<StateStore, 'listWebSessionIds' | 'isWebSession' | 'getPreferences'> {
  webSessionIds: string[] = [];
  preferences = new Map<string, SessionPreferences>();

  listWebSessionIds(): string[] {
    return [...this.webSessionIds];
  }

  isWebSession(sessionId: string): boolean {
    return this.webSessionIds.includes(sessionId);
  }

  getPreferences(sessionId: string): SessionPreferences | undefined {
    const prefs = this.preferences.get(sessionId);
    return prefs === undefined ? undefined : { ...prefs };
  }
}

interface SeededCatalog {
  catalog: SessionCatalog;
  sdk: RecordingCatalogSdk;
  state: FakeState;
  runtimeRef: { list: RuntimeSessionLite[] };
}

function seedCatalog(): SeededCatalog {
  const sdk = new RecordingCatalogSdk();
  sdk.sessions = [
    {
      sessionId: 'ext1',
      summary: 'Ext summary',
      customTitle: 'Ext custom',
      firstPrompt: 'ext prompt',
      cwd: 'C:/proj/a',
      gitBranch: 'main',
      lastModified: 30,
      createdAt: 5,
    },
    {
      sessionId: 'int1',
      summary: 'Internal summary',
      cwd: 'C:/proj/b',
      lastModified: 20,
      programmatic: true,
    },
    {
      sessionId: 'arch1',
      summary: 'Archived summary',
      cwd: 'C:/proj/a',
      lastModified: 15,
      archived: true,
    },
  ] as SeedSession[];
  sdk.infoOnlySessions = [
    {
      sessionId: 'web1',
      summary: 'Web summary',
      cwd: 'C:/proj/b',
      lastModified: 25,
    },
  ];

  const state = new FakeState();
  state.webSessionIds = ['web1'];

  const runtimeRef: { list: RuntimeSessionLite[] } = {
    list: [
      {
        sessionId: 'web2',
        cwd: 'C:/proj/a',
        status: 'running',
        runtimeActive: true,
        model: 'sonnet',
        permissionMode: 'default',
        queuedCount: 1,
        lastActivityAt: 40,
        titleHint: '新任务',
      },
    ],
  };

  const catalog = new SessionCatalog({
    sdk,
    state,
    runtimeSessions: () => runtimeRef.list,
  });

  return { catalog, sdk, state, runtimeRef };
}

describe('SessionCatalog', () => {
  it('refreshes with both list scopes and fetches missing recorded web sessions via getSessionInfo', async () => {
    const { catalog, sdk } = seedCatalog();
    await catalog.refresh();

    expect(sdk.listCalls).toHaveLength(2);
    expect(sdk.listCalls).toContainEqual({ includeProgrammatic: false });
    expect(sdk.listCalls).toContainEqual({ includeProgrammatic: true });
    expect(sdk.infoCalls).toEqual(['web1']);
  });

  it('default scope excludes internal and archived sessions but includes external, web, and runtime-only sessions', async () => {
    const { catalog } = seedCatalog();
    await catalog.refresh();

    const sessions = catalog.getSessions({ scope: 'default', includeArchived: false });
    expect(sessions.map((session) => session.sessionId)).toEqual(['web2', 'ext1', 'web1']);
    expect(sessions.some((session) => session.sessionId === 'int1')).toBe(false);
    expect(sessions.some((session) => session.sessionId === 'arch1')).toBe(false);
  });

  it("scope 'all' includes internal sessions and includeArchived includes archived sessions", async () => {
    const { catalog } = seedCatalog();
    await catalog.refresh();

    const allSessions = catalog.getSessions({ scope: 'all', includeArchived: true });
    expect(allSessions.map((session) => session.sessionId)).toEqual([
      'web2',
      'ext1',
      'web1',
      'int1',
      'arch1',
    ]);
    const internal = allSessions.find((session) => session.sessionId === 'int1');
    expect(internal?.source).toBe('internal');
    expect(internal?.status).toBe('external');
    const archived = allSessions.find((session) => session.sessionId === 'arch1');
    expect(archived?.archived).toBe(true);

    const allNotArchived = catalog.getSessions({ scope: 'all', includeArchived: false });
    expect(allNotArchived.map((session) => session.sessionId)).toEqual(['web2', 'ext1', 'web1', 'int1']);
    const defaultArchived = catalog.getSessions({ scope: 'default', includeArchived: true });
    expect(defaultArchived.map((session) => session.sessionId)).toEqual([
      'web2',
      'ext1',
      'web1',
      'arch1',
    ]);
  });

  it('derives source, title, and status for web, external, and runtime-only sessions', async () => {
    const { catalog } = seedCatalog();
    await catalog.refresh();

    const sessions = catalog.getSessions({ scope: 'default', includeArchived: false });

    const web1 = sessions.find((session) => session.sessionId === 'web1');
    expect(web1).toMatchObject({
      title: 'Web summary',
      summary: 'Web summary',
      source: 'web',
      status: 'idle',
      runtimeActive: false,
      queuedCount: 0,
      cwd: 'C:/proj/b',
      lastModified: 25,
    });

    const ext1 = sessions.find((session) => session.sessionId === 'ext1');
    expect(ext1).toMatchObject({
      title: 'Ext custom',
      summary: 'Ext summary',
      firstPrompt: 'ext prompt',
      source: 'external',
      status: 'external',
      runtimeActive: false,
      queuedCount: 0,
      cwd: 'C:/proj/a',
      gitBranch: 'main',
      lastModified: 30,
      createdAt: 5,
    });

    const web2 = sessions.find((session) => session.sessionId === 'web2');
    expect(web2).toMatchObject({
      title: '新任务',
      source: 'external',
      status: 'running',
      model: 'sonnet',
      permissionMode: 'default',
      runtimeActive: true,
      queuedCount: 1,
      cwd: 'C:/proj/a',
      lastModified: 40,
    });
  });

  it('applies the runtime overlay live without requiring another refresh', async () => {
    const { catalog, runtimeRef } = seedCatalog();
    await catalog.refresh();

    runtimeRef.list = [
      ...runtimeRef.list,
      {
        sessionId: 'ext1',
        cwd: 'C:/proj/a',
        status: 'waiting_permission',
        runtimeActive: true,
        model: 'opus',
        permissionMode: 'plan',
        queuedCount: 3,
        lastActivityAt: 45,
      },
    ];

    const sessions = catalog.getSessions({ scope: 'default', includeArchived: false });
    const ext1 = sessions.find((session) => session.sessionId === 'ext1');
    expect(ext1).toMatchObject({
      title: 'Ext custom',
      source: 'external',
      status: 'waiting_permission',
      model: 'opus',
      permissionMode: 'plan',
      runtimeActive: true,
      queuedCount: 3,
    });
  });

  it('groups sessions into projects by cwd with sorted sessions, counts, and derived names', async () => {
    const { catalog } = seedCatalog();
    await catalog.refresh();

    const projects = catalog.getProjects({ scope: 'default', includeArchived: false });
    expect(projects).toHaveLength(2);

    const projectA = projects.find((project) => project.key === 'C:/proj/a');
    expect(projectA).toBeDefined();
    expect(projectA?.name).toBe('a');
    expect(projectA?.cwd).toBe('C:/proj/a');
    expect(projectA?.sessions.map((session) => session.sessionId)).toEqual(['web2', 'ext1']);

    const projectB = projects.find((project) => project.key === 'C:/proj/b');
    expect(projectB).toBeDefined();
    expect(projectB?.name).toBe('b');
    expect(projectB?.cwd).toBe('C:/proj/b');
    expect(projectB?.sessions.map((session) => session.sessionId)).toEqual(['web1']);
  });

  it('derives project names for drive roots and the unknown group', async () => {
    const sdk = new RecordingCatalogSdk();
    sdk.sessions = [
      { sessionId: 'root1', summary: 'Root', cwd: 'C:/', lastModified: 30 },
      { sessionId: 'win1', summary: 'Win', cwd: 'C:\\proj\\win', lastModified: 20 },
      { sessionId: 'nocwd', summary: 'No cwd', lastModified: 10 },
    ] as SeedSession[];
    const state = new FakeState();
    const catalog = new SessionCatalog({ sdk, state, runtimeSessions: () => [] });
    await catalog.refresh();

    const projects = catalog.getProjects({ scope: 'default', includeArchived: false });

    const rootProject = projects.find((project) => project.key === 'C:/');
    expect(rootProject?.name).toBe('C:/');
    expect(rootProject?.cwd).toBe('C:/');

    const winProject = projects.find((project) => project.key === 'C:\\proj\\win');
    expect(winProject?.name).toBe('win');

    const unknownProject = projects.find((project) => project.key === 'unknown');
    expect(unknownProject?.name).toBe('未知目录');
    expect(unknownProject?.cwd).toBeUndefined();
    expect(unknownProject?.sessions.map((session) => session.sessionId)).toEqual(['nocwd']);
  });

  it('findSession searches all, archived, internal, and runtime sessions regardless of filters', async () => {
    const { catalog } = seedCatalog();
    await catalog.refresh();

    expect(catalog.findSession('web1')).toMatchObject({ source: 'web', status: 'idle' });
    expect(catalog.findSession('int1')).toMatchObject({ source: 'internal', status: 'external' });
    expect(catalog.findSession('arch1')).toMatchObject({ archived: true, source: 'external' });
    expect(catalog.findSession('web2')).toMatchObject({
      title: '新任务',
      status: 'running',
      runtimeActive: true,
    });
    expect(catalog.findSession('missing')).toBeUndefined();
  });

  it('allowedRoots contains deduped cwds across all known sessions and runtime sessions', async () => {
    const { catalog } = seedCatalog();
    await catalog.refresh();

    expect(catalog.allowedRoots()).toEqual(['C:/proj/a', 'C:/proj/b']);

    const sdk = new RecordingCatalogSdk();
    sdk.sessions = [
      { sessionId: 's1', summary: 'One', cwd: 'C:/proj/a', lastModified: 4 },
      { sessionId: 's2', summary: 'Two', cwd: 'c:/proj/a', lastModified: 3 },
      { sessionId: 's3', summary: 'Three', cwd: 'C:/proj/b', lastModified: 2 },
      { sessionId: 's4', summary: 'No cwd', lastModified: 1 },
    ] as SeedSession[];
    const state = new FakeState();
    const runtimeRef: { list: RuntimeSessionLite[] } = {
      list: [
        {
          sessionId: 'r1',
          cwd: 'C:/PROJ/B',
          status: 'idle',
          runtimeActive: true,
          permissionMode: 'default',
          queuedCount: 0,
          lastActivityAt: 10,
        },
        {
          sessionId: 'r2',
          cwd: 'C:/proj/c',
          status: 'idle',
          runtimeActive: true,
          permissionMode: 'default',
          queuedCount: 0,
          lastActivityAt: 9,
        },
      ],
    };
    const catalog2 = new SessionCatalog({ sdk, state, runtimeSessions: () => runtimeRef.list });
    await catalog2.refresh();

    const roots = catalog2.allowedRoots();
    expect(roots).toHaveLength(3);
    expect(roots.map((root) => root.toLowerCase()).sort()).toEqual([
      'c:/proj/a',
      'c:/proj/b',
      'c:/proj/c',
    ]);
    expect(roots).toContain('C:/proj/a');
    expect(roots).toContain('C:/proj/b');
    expect(roots).toContain('C:/proj/c');
  });

  it('skips undefined getSessionInfo results and omits stale recorded web ids', async () => {
    const { catalog, sdk, state } = seedCatalog();
    state.webSessionIds = ['web1', 'stale-web'];
    await catalog.refresh();

    expect(sdk.infoCalls).toEqual(['web1', 'stale-web']);
    const sessions = catalog.getSessions({ scope: 'default', includeArchived: false });
    expect(sessions.map((session) => session.sessionId)).toEqual(['web2', 'ext1', 'web1']);
    expect(catalog.findSession('stale-web')).toBeUndefined();
    expect(catalog.allowedRoots()).toEqual(['C:/proj/a', 'C:/proj/b']);
  });

  it('does not call getSessionInfo for recorded web sessions already present in list results', async () => {
    const { catalog, sdk, state } = seedCatalog();
    state.webSessionIds = ['ext1'];
    await catalog.refresh();

    expect(sdk.infoCalls).toEqual([]);
    expect(catalog.findSession('ext1')).toMatchObject({ source: 'web', status: 'idle' });
  });

  it('synthesizes runtime-only sessions as web when recorded and uses stored preferences when inactive', async () => {
    const { catalog, state, runtimeRef } = seedCatalog();
    state.webSessionIds = ['web1', 'web3'];
    state.preferences.set('web1', { model: 'haiku', permissionMode: 'plan' });
    runtimeRef.list = [
      ...runtimeRef.list,
      {
        sessionId: 'web3',
        cwd: 'C:/proj/c',
        status: 'idle',
        runtimeActive: true,
        model: 'opus',
        permissionMode: 'acceptEdits',
        queuedCount: 0,
        lastActivityAt: 35,
        titleHint: '新网页会话',
      },
    ];
    await catalog.refresh();

    const sessions = catalog.getSessions({ scope: 'default', includeArchived: false });
    const web1 = sessions.find((session) => session.sessionId === 'web1');
    expect(web1).toMatchObject({
      source: 'web',
      status: 'idle',
      runtimeActive: false,
      model: 'haiku',
      permissionMode: 'plan',
    });

    const web3 = sessions.find((session) => session.sessionId === 'web3');
    expect(web3).toMatchObject({
      title: '新网页会话',
      source: 'web',
      status: 'idle',
      model: 'opus',
      permissionMode: 'acceptEdits',
      runtimeActive: true,
      queuedCount: 0,
      cwd: 'C:/proj/c',
      lastModified: 35,
    });
  });

  it('falls back through title sources and uses the default title when all are empty', async () => {
    const sdk = new RecordingCatalogSdk();
    sdk.sessions = [
      {
        sessionId: 'prompt-only',
        summary: '',
        firstPrompt: 'First prompt title',
        cwd: 'C:/proj/a',
        lastModified: 30,
      },
      {
        sessionId: 'hint-only',
        summary: '',
        cwd: 'C:/proj/a',
        lastModified: 20,
      },
      {
        sessionId: 'untitled',
        summary: '',
        firstPrompt: '',
        cwd: 'C:/proj/a',
        lastModified: 10,
      },
    ] as SeedSession[];
    const state = new FakeState();
    const runtimeRef: { list: RuntimeSessionLite[] } = {
      list: [
        {
          sessionId: 'hint-only',
          cwd: 'C:/proj/a',
          status: 'running',
          runtimeActive: true,
          permissionMode: 'default',
          queuedCount: 0,
          lastActivityAt: 25,
          titleHint: 'Hint title',
        },
      ],
    };
    const catalog = new SessionCatalog({ sdk, state, runtimeSessions: () => runtimeRef.list });
    await catalog.refresh();

    expect(catalog.findSession('prompt-only')?.title).toBe('First prompt title');
    expect(catalog.findSession('hint-only')?.title).toBe('Hint title');
    expect(catalog.findSession('untitled')?.title).toBe('(无标题)');
  });

  it('reports runtimeActive:false for errored inactive runtimes in overlay and runtime-only summaries', async () => {
    const { catalog, runtimeRef } = seedCatalog();
    await catalog.refresh();

    runtimeRef.list = [
      {
        sessionId: 'ext1',
        cwd: 'C:/proj/a',
        status: 'error',
        runtimeActive: false,
        permissionMode: 'default',
        queuedCount: 0,
        lastActivityAt: 45,
      },
      {
        sessionId: 'err-only',
        cwd: 'C:/proj/z',
        status: 'error',
        runtimeActive: false,
        permissionMode: 'default',
        queuedCount: 0,
        lastActivityAt: 45,
      },
    ];

    const sessions = catalog.getSessions({ scope: 'default', includeArchived: false });
    // ext1 已有 SDK 目录条目（overlay 路径）；err-only 仅有运行时（runtime-only 路径）。
    expect(sessions.find((session) => session.sessionId === 'ext1')).toMatchObject({
      status: 'error',
      runtimeActive: false,
    });
    expect(sessions.find((session) => session.sessionId === 'err-only')).toMatchObject({
      status: 'error',
      runtimeActive: false,
    });
    expect(catalog.findSession('err-only')).toMatchObject({
      status: 'error',
      runtimeActive: false,
    });
  });
});
