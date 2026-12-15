import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { SDKSessionInfo } from '@anthropic-ai/claude-agent-sdk';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../server/app';
import { loadConfig } from '../../server/config';
import { createContext, type AppContext } from '../../server/context';
import type { DirsResponse, FilePreviewResponse, TreeResponse } from '../../shared/types';
import { FakeSdkAdapter } from '../helpers/fake-sdk';

type SeedSession = SDKSessionInfo & { programmatic?: boolean };

const SESSION_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-ffffffffffff';
const NOTES_CONTENT = 'export const answer = 42;\n';
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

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

interface Harness {
  app: FastifyInstance;
  root: string;
  homeDir: string;
  outsideDir: string;
  parentDir: string;
}

async function createHarness(): Promise<Harness> {
  const parentDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lcw-fs-routes-'));
  tempDirs.push(parentDir);
  const homeDir = path.join(parentDir, 'home');
  const root = path.join(parentDir, 'root');
  const outsideDir = path.join(parentDir, 'outside');
  await fs.mkdir(homeDir);
  await fs.mkdir(root);
  await fs.mkdir(outsideDir);
  await fs.mkdir(path.join(root, 'sub'));
  await fs.mkdir(path.join(root, 'node_modules'));
  await fs.mkdir(path.join(homeDir, 'nested'));
  await fs.writeFile(path.join(root, 'hello.txt'), 'hello world');
  await fs.writeFile(path.join(root, 'notes.ts'), NOTES_CONTENT);
  await fs.writeFile(path.join(root, 'pic.png'), PNG_BYTES);
  await fs.writeFile(path.join(root, '.hidden.txt'), 'hidden');
  await fs.writeFile(path.join(root, 'sub', 'inner.txt'), 'inner');
  await fs.writeFile(path.join(root, 'node_modules', 'pkg.txt'), 'pkg');
  await fs.writeFile(path.join(outsideDir, 'secret.txt'), 'outside secret');

  // dev:true skips the static web/dist plugin; temp homeDir keeps the real
  // state file out of these tests.
  const config = loadConfig({}, { dev: true, homeDir });
  const sdk = new FakeSdkAdapter();
  sdk.sessions = [
    { sessionId: SESSION_ID, summary: 'fs routes', cwd: root, lastModified: 10 },
  ] as SeedSession[];
  const context = await createContext({ config, sdk, cliVersion: async () => null });
  await context.catalog.refresh();
  const app = buildApp(context, { logger: false });
  apps.push(app);
  contexts.push(context);
  return { app, root, homeDir, outsideDir, parentDir };
}

function fsUrl(route: string, params: Record<string, string | undefined> = {}): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) {
      search.set(key, value);
    }
  }
  const query = search.toString();
  return query.length === 0 ? route : `${route}?${query}`;
}

async function expectSamePath(actual: string, expected: string): Promise<void> {
  expect(await fs.realpath(actual)).toBe(await fs.realpath(expected));
}

describe('GET /api/fs/tree', () => {
  it('serves tree entries with hidden filtering and names', async () => {
    const { app, root } = await createHarness();

    const nested = await app.inject({
      method: 'GET',
      url: fsUrl('/api/fs/tree', { root, path: 'sub', showHidden: '0' }),
    });
    expect(nested.statusCode).toBe(200);
    const payload = nested.json() as TreeResponse;
    await expectSamePath(payload.root, root);
    await expectSamePath(payload.path, path.join(root, 'sub'));
    expect(payload.entries).toEqual([
      {
        name: 'inner.txt',
        path: path.join(path.resolve(root, 'sub'), 'inner.txt'),
        kind: 'file',
      },
    ]);

    const defaultTree = (await app.inject({
      method: 'GET',
      url: fsUrl('/api/fs/tree', { root }),
    })).json() as TreeResponse;
    const defaultNames = defaultTree.entries.map((entry) => entry.name);
    expect(defaultNames).not.toContain('.hidden.txt');
    expect(defaultNames).not.toContain('node_modules');
    expect(defaultNames).toContain('hello.txt');

    const allTree = (await app.inject({
      method: 'GET',
      url: fsUrl('/api/fs/tree', { root, showHidden: '1' }),
    })).json() as TreeResponse;
    const allNames = allTree.entries.map((entry) => entry.name);
    expect(allNames).toContain('.hidden.txt');
    expect(allNames).toContain('node_modules');
  });

  it('rejects unapproved roots, traversal and invalid queries', async () => {
    const { app, root, outsideDir, parentDir } = await createHarness();

    const unapproved = await app.inject({
      method: 'GET',
      url: fsUrl('/api/fs/tree', { root: outsideDir }),
    });
    expect(unapproved.statusCode).toBe(403);
    expect(typeof (unapproved.json() as { error: unknown }).error).toBe('string');

    const unknownRoot = await app.inject({
      method: 'GET',
      url: fsUrl('/api/fs/tree', { root: path.join(parentDir, 'does-not-exist') }),
    });
    expect(unknownRoot.statusCode).toBe(403);

    for (const requestedPath of ['../outside', path.join(outsideDir, 'secret.txt')]) {
      const traversal = await app.inject({
        method: 'GET',
        url: fsUrl('/api/fs/tree', { root, path: requestedPath }),
      });
      expect(traversal.statusCode).toBe(403);
    }

    const missingRoot = await app.inject({
      method: 'GET',
      url: '/api/fs/tree?path=sub',
    });
    expect(missingRoot.statusCode).toBe(400);

    const badFlag = await app.inject({
      method: 'GET',
      url: fsUrl('/api/fs/tree', { root, showHidden: 'yes' }),
    });
    expect(badFlag.statusCode).toBe(400);

    const nulPath = await app.inject({
      method: 'GET',
      url: fsUrl('/api/fs/tree', { root, path: 'bad\u0000path' }),
    });
    expect(nulPath.statusCode).toBe(400);

    const missingTarget = await app.inject({
      method: 'GET',
      url: fsUrl('/api/fs/tree', { root, path: 'missing-dir' }),
    });
    expect(missingTarget.statusCode).toBe(404);

    const fileTarget = await app.inject({
      method: 'GET',
      url: fsUrl('/api/fs/tree', { root, path: 'hello.txt' }),
    });
    expect(fileTarget.statusCode).toBe(400);
  });
});

describe('GET /api/fs/file', () => {
  it('serves JSON text previews and image metadata', async () => {
    const { app, root } = await createHarness();

    const text = await app.inject({
      method: 'GET',
      url: fsUrl('/api/fs/file', { root, path: 'notes.ts' }),
    });
    expect(text.statusCode).toBe(200);
    const preview = text.json() as FilePreviewResponse;
    expect(preview).toEqual({
      kind: 'text',
      path: path.resolve(root, 'notes.ts'),
      size: Buffer.byteLength(NOTES_CONTENT),
      content: NOTES_CONTENT,
      truncated: false,
      language: 'typescript',
    });

    const image = await app.inject({
      method: 'GET',
      url: fsUrl('/api/fs/file', { root, path: 'pic.png' }),
    });
    expect(image.statusCode).toBe(200);
    expect(image.json()).toMatchObject({ kind: 'image', mime: 'image/png', size: PNG_BYTES.length });

    const binary = await app.inject({
      method: 'GET',
      url: fsUrl('/api/fs/file', { root, path: 'sub' }),
    });
    expect(binary.statusCode).toBe(400);
  });

  it('rejects traversal, unapproved roots, missing files and invalid queries', async () => {
    const { app, root, outsideDir } = await createHarness();

    const traversal = await app.inject({
      method: 'GET',
      url: fsUrl('/api/fs/file', { root, path: '../outside/secret.txt' }),
    });
    expect(traversal.statusCode).toBe(403);

    const unapproved = await app.inject({
      method: 'GET',
      url: fsUrl('/api/fs/file', { root: outsideDir, path: 'secret.txt' }),
    });
    expect(unapproved.statusCode).toBe(403);

    const missing = await app.inject({
      method: 'GET',
      url: fsUrl('/api/fs/file', { root, path: 'missing.txt' }),
    });
    expect(missing.statusCode).toBe(404);

    const missingRoot = await app.inject({
      method: 'GET',
      url: fsUrl('/api/fs/file', { path: 'notes.ts' }),
    });
    expect(missingRoot.statusCode).toBe(400);

    const missingPath = await app.inject({
      method: 'GET',
      url: fsUrl('/api/fs/file', { root, path: '' }),
    });
    expect(missingPath.statusCode).toBe(400);

    const badRaw = await app.inject({
      method: 'GET',
      url: fsUrl('/api/fs/file', { root, path: 'notes.ts', raw: '2' }),
    });
    expect(badRaw.statusCode).toBe(400);
  });

  it('streams raw bytes with safe headers', async () => {
    const { app, root } = await createHarness();

    const raw = await app.inject({
      method: 'GET',
      url: fsUrl('/api/fs/file', { root, path: 'pic.png', raw: '1' }),
    });
    expect(raw.statusCode).toBe(200);
    expect(raw.headers['content-type']).toBe('image/png');
    expect(Number(raw.headers['content-length'])).toBe(PNG_BYTES.length);
    expect(raw.headers['cache-control']).toBe('no-store');
    expect(raw.headers['x-content-type-options']).toBe('nosniff');
    expect(raw.rawPayload.equals(PNG_BYTES)).toBe(true);

    const rawText = await app.inject({
      method: 'GET',
      url: fsUrl('/api/fs/file', { root, path: 'hello.txt', raw: '1' }),
    });
    expect(rawText.statusCode).toBe(200);
    expect(String(rawText.headers['content-type'])).toContain('text/plain');
    expect(rawText.body).toBe('hello world');

    const rawDirectory = await app.inject({
      method: 'GET',
      url: fsUrl('/api/fs/file', { root, path: 'sub', raw: '1' }),
    });
    expect(rawDirectory.statusCode).toBe(400);
  });
});

describe('GET /api/fs/dirs', () => {
  it('lists child directories and parent for an explicit path', async () => {
    const { app, root } = await createHarness();

    const dirs = await app.inject({
      method: 'GET',
      url: fsUrl('/api/fs/dirs', { path: root }),
    });
    expect(dirs.statusCode).toBe(200);
    const payload = dirs.json() as DirsResponse;
    await expectSamePath(payload.path, root);
    const parent = payload.parent;
    expect(parent).not.toBeNull();
    if (parent === null) {
      throw new Error('expected a parent directory');
    }
    await expectSamePath(parent, path.dirname(root));
    expect(payload.entries.map((entry) => entry.name)).toEqual(['node_modules', 'sub']);
    expect(payload.entries.every((entry) => entry.kind === 'dir')).toBe(true);
  });

  it('falls back to homeDir and reports missing or non-directory paths', async () => {
    const { app, root, homeDir } = await createHarness();

    const home = await app.inject({ method: 'GET', url: '/api/fs/dirs' });
    expect(home.statusCode).toBe(200);
    const payload = home.json() as DirsResponse;
    await expectSamePath(payload.path, homeDir);
    expect(payload.entries.map((entry) => entry.name)).toEqual(['nested']);

    const missing = await app.inject({
      method: 'GET',
      url: fsUrl('/api/fs/dirs', { path: path.join(root, 'missing-dir') }),
    });
    expect(missing.statusCode).toBe(404);

    const file = await app.inject({
      method: 'GET',
      url: fsUrl('/api/fs/dirs', { path: path.join(root, 'hello.txt') }),
    });
    expect(file.statusCode).toBe(400);
  });
});
