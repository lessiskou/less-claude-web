import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEXT_PREVIEW_LIMIT_BYTES } from '../../server/config';
import { FsError, FsService, resolveWithinRoot } from '../../server/fs-service';

const NOTES_CONTENT = 'export const answer = 42;\n';
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const BINARY_BYTES = Buffer.from([0x41, 0x00, 0x42]);

let parentDir: string;
let rootDir: string;
let root2Dir: string;
let outsideDir: string;
let homeDir: string;
let junctionRoot: string;
let junctionOutsideDir: string;
let junctionPath: string;
let junctionCreated = false;
let junctionError: unknown;
let service: FsService;

async function expectSamePath(actual: string, expected: string): Promise<void> {
  expect(await fs.realpath(actual)).toBe(await fs.realpath(expected));
}

async function expectFsError(promise: Promise<unknown>, statusCode: number): Promise<void> {
  const error: unknown = await promise.then(
    () => undefined,
    (err: unknown) => err,
  );
  expect(error).toBeInstanceOf(FsError);
  expect((error as FsError).statusCode).toBe(statusCode);
}

beforeAll(async () => {
  parentDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lcw-fs-'));
  rootDir = path.join(parentDir, 'root');
  root2Dir = path.join(parentDir, 'root2');
  outsideDir = path.join(parentDir, 'outside');
  homeDir = path.join(parentDir, 'home');

  await fs.mkdir(rootDir);
  await fs.mkdir(root2Dir);
  await fs.mkdir(outsideDir);
  await fs.mkdir(homeDir);
  await fs.mkdir(path.join(homeDir, 'nested'));

  await fs.mkdir(path.join(rootDir, 'adir'));
  await fs.mkdir(path.join(rootDir, 'sub'));
  await fs.mkdir(path.join(rootDir, 'zzdir'));
  await fs.mkdir(path.join(rootDir, 'node_modules'));
  await fs.writeFile(path.join(rootDir, 'a.txt'), 'a');
  await fs.writeFile(path.join(rootDir, 'b.txt'), 'b');
  await fs.writeFile(path.join(rootDir, 'notes.ts'), NOTES_CONTENT);
  await fs.writeFile(path.join(rootDir, 'big.txt'), 'A'.repeat(TEXT_PREVIEW_LIMIT_BYTES + 10));
  await fs.writeFile(path.join(rootDir, 'binary.dat'), BINARY_BYTES);
  await fs.writeFile(path.join(rootDir, 'pic.png'), PNG_BYTES);
  await fs.writeFile(path.join(rootDir, '.hidden'), 'hidden');
  await fs.writeFile(path.join(rootDir, 'sub', 'inner.txt'), 'inner');
  await fs.writeFile(path.join(rootDir, 'node_modules', 'pkg.txt'), 'pkg');
  await fs.writeFile(path.join(root2Dir, 'secret.txt'), 'sibling secret');
  await fs.writeFile(path.join(outsideDir, 'secret.txt'), 'outside secret');

  service = new FsService({ allowedRoots: () => [rootDir], homeDir });

  // Junction fixture lives outside rootDir so the listing assertions stay
  // independent of whether the OS allows junction creation.
  junctionRoot = path.join(parentDir, 'jroot');
  junctionOutsideDir = path.join(parentDir, 'joutside');
  await fs.mkdir(junctionRoot);
  await fs.mkdir(junctionOutsideDir);
  await fs.writeFile(path.join(junctionOutsideDir, 'secret.txt'), 'junction secret');
  junctionPath = path.join(junctionRoot, 'escape');
  try {
    await fs.symlink(junctionOutsideDir, junctionPath, 'junction');
    junctionCreated = true;
  } catch (err) {
    junctionError = err;
  }
});

afterAll(async () => {
  if (junctionCreated) {
    await fs.rm(junctionPath, { recursive: true, force: true }).catch(() => undefined);
  }
  if (parentDir !== undefined) {
    await fs.rm(parentDir, { recursive: true, force: true });
  }
});

describe('resolveWithinRoot', () => {
  it('returns the absolute path of a contained target', async () => {
    await expect(resolveWithinRoot(rootDir, 'notes.ts')).resolves.toBe(path.resolve(rootDir, 'notes.ts'));
    await expect(resolveWithinRoot(rootDir, path.join(rootDir, 'sub'))).resolves.toBe(
      path.resolve(rootDir, 'sub'),
    );
  });

  it('rejects traversal, absolute escapes and sibling-prefix paths with 403', async () => {
    const escapes = [
      '../outside/secret.txt',
      path.join('..', 'outside', 'secret.txt'),
      path.join(outsideDir, 'secret.txt'),
      '../root2/secret.txt',
      path.join(root2Dir, 'secret.txt'),
    ];
    for (const requested of escapes) {
      await expectFsError(resolveWithinRoot(rootDir, requested), 403);
    }
  });

  it('reports a missing target as 404', async () => {
    await expectFsError(resolveWithinRoot(rootDir, 'missing.txt'), 404);
  });

  it('rejects invalid input with 400', async () => {
    await expectFsError(resolveWithinRoot('', 'notes.ts'), 400);
    await expectFsError(resolveWithinRoot(rootDir, 'bad\0path'), 400);
  });
});

describe('FsService safety', () => {
  it('rejects roots that are not in the allowed set with 403', async () => {
    await expectFsError(service.listTree({ root: outsideDir }), 403);
    await expectFsError(service.listTree({ root: root2Dir }), 403);
    await expectFsError(service.readFile({ root: outsideDir, path: 'secret.txt' }), 403);
  });

  it('rejects paths that leave the root with 403', async () => {
    await expectFsError(service.listTree({ root: rootDir, path: '../outside' }), 403);
    await expectFsError(service.listTree({ root: rootDir, path: path.join(root2Dir, 'secret.txt') }), 403);
    await expectFsError(service.readFile({ root: rootDir, path: '../root2/secret.txt' }), 403);
    await expectFsError(service.readFile({ root: rootDir, path: path.join(outsideDir, 'secret.txt') }), 403);
  });

  it('rejects a directory junction inside the root that points outside', async (ctx) => {
    if (!junctionCreated) {
      if ((junctionError as NodeJS.ErrnoException | undefined)?.code === 'EPERM') {
        ctx.skip('创建目录 junction 需要操作系统权限（EPERM）。');
      }
      throw junctionError;
    }
    const junctionService = new FsService({ allowedRoots: () => [junctionRoot], homeDir });

    const tree = await junctionService.listTree({ root: junctionRoot });
    expect(tree.entries.find((entry) => entry.name === 'escape')?.kind).toBe('symlink');

    await expectFsError(junctionService.listTree({ root: junctionRoot, path: 'escape' }), 403);
    await expectFsError(
      junctionService.readFile({ root: junctionRoot, path: path.join('escape', 'secret.txt') }),
      403,
    );
    await expectFsError(resolveWithinRoot(junctionRoot, 'escape'), 403);
  });

  const itWindows = process.platform === 'win32' ? it : it.skip;
  itWindows('accepts a root supplied with different Windows casing', async () => {
    const altered = rootDir.toUpperCase();
    const tree = await service.listTree({ root: altered });
    await expectSamePath(tree.root, rootDir);
    expect(tree.entries.map((entry) => entry.name)).toContain('notes.ts');

    await expect(resolveWithinRoot(altered, 'notes.ts')).resolves.toBe(
      path.resolve(altered, 'notes.ts'),
    );
  });

  it('maps missing, non-directory and invalid targets to the right status', async () => {
    await expectFsError(service.listTree({ root: rootDir, path: 'missing-dir' }), 404);
    await expectFsError(service.readFile({ root: rootDir, path: 'missing.txt' }), 404);
    await expectFsError(service.listTree({ root: rootDir, path: 'a.txt' }), 400);
    await expectFsError(service.readFile({ root: rootDir, path: 'sub' }), 400);
    await expectFsError(service.readFile({ root: rootDir, path: '' }), 400);
    await expectFsError(service.listTree({ root: '', path: '' }), 400);
    await expectFsError(service.listTree({ root: rootDir, path: 'bad\0path' }), 400);
  });
});

describe('FsService.listTree', () => {
  it('lists immediate children, directories first, hiding dotfiles and heavy dirs', async () => {
    const tree = await service.listTree({ root: rootDir });

    await expectSamePath(tree.root, rootDir);
    await expectSamePath(tree.path, rootDir);
    expect(tree.entries.map((entry) => entry.name)).toEqual([
      'adir',
      'sub',
      'zzdir',
      'a.txt',
      'b.txt',
      'big.txt',
      'binary.dat',
      'notes.ts',
      'pic.png',
    ]);
    expect(tree.entries.slice(0, 3).every((entry) => entry.kind === 'dir')).toBe(true);
    expect(tree.entries.find((entry) => entry.name === 'a.txt')?.kind).toBe('file');
    expect(tree.entries.map((entry) => entry.name)).not.toContain('inner.txt');
    const fileEntry = tree.entries.find((entry) => entry.name === 'a.txt');
    expect(fileEntry?.path).toBe(path.join(path.resolve(rootDir), 'a.txt'));
  });

  it('reveals dot entries and heavy directories with showHidden', async () => {
    const tree = await service.listTree({ root: rootDir, showHidden: true });
    const names = tree.entries.map((entry) => entry.name);
    expect(names).toContain('.hidden');
    expect(names).toContain('node_modules');
    const dirNames = tree.entries.filter((entry) => entry.kind === 'dir').map((entry) => entry.name);
    expect(dirNames.slice(0, 4)).toEqual(['adir', 'node_modules', 'sub', 'zzdir']);
  });

  it('lists nested directories given as relative or absolute paths', async () => {
    const relative = await service.listTree({ root: rootDir, path: 'sub' });
    await expectSamePath(relative.path, path.join(rootDir, 'sub'));
    expect(relative.entries.map((entry) => entry.name)).toEqual(['inner.txt']);
    expect(relative.entries[0]?.path).toBe(path.join(path.resolve(rootDir, 'sub'), 'inner.txt'));

    const absolute = await service.listTree({ root: rootDir, path: path.join(rootDir, 'sub') });
    expect(absolute.path).toBe(path.resolve(rootDir, 'sub'));
    expect(absolute.entries.map((entry) => entry.name)).toEqual(['inner.txt']);
  });
});

describe('FsService.readFile and getRawFile', () => {
  it('previews text with language, size and truncation flag', async () => {
    const preview = await service.readFile({ root: rootDir, path: 'notes.ts' });
    expect(preview).toEqual({
      kind: 'text',
      path: path.resolve(rootDir, 'notes.ts'),
      size: Buffer.byteLength(NOTES_CONTENT),
      content: NOTES_CONTENT,
      truncated: false,
      language: 'typescript',
    });
  });

  it('truncates a file just over the preview limit', async () => {
    const preview = await service.readFile({ root: rootDir, path: 'big.txt' });
    if (preview.kind !== 'text') {
      throw new Error('expected a text preview');
    }
    expect(preview.truncated).toBe(true);
    expect(preview.size).toBe(TEXT_PREVIEW_LIMIT_BYTES + 10);
    expect(preview.content.length).toBeLessThanOrEqual(TEXT_PREVIEW_LIMIT_BYTES);
    expect(preview.content.length).toBe(TEXT_PREVIEW_LIMIT_BYTES);
    expect(preview.content.startsWith('AAA')).toBe(true);
  });

  it('detects binary and image files', async () => {
    const binary = await service.readFile({ root: rootDir, path: 'binary.dat' });
    expect(binary).toEqual({
      kind: 'binary',
      path: path.resolve(rootDir, 'binary.dat'),
      size: BINARY_BYTES.length,
      mime: 'application/octet-stream',
      message: '无法预览二进制文件',
    });

    const image = await service.readFile({ root: rootDir, path: 'pic.png' });
    expect(image).toEqual({
      kind: 'image',
      path: path.resolve(rootDir, 'pic.png'),
      size: PNG_BYTES.length,
      mime: 'image/png',
    });
  });

  it('returns the absolute path and mime for raw streaming', async () => {
    const raw = await service.getRawFile({ root: rootDir, path: 'pic.png' });
    expect(raw).toEqual({
      absolutePath: path.resolve(rootDir, 'pic.png'),
      mime: 'image/png',
      size: PNG_BYTES.length,
    });

    const textRaw = await service.getRawFile({ root: rootDir, path: 'notes.ts' });
    expect(textRaw.mime).toContain('text/plain');
  });

  it('reports a missing file as 404 and a directory as 400', async () => {
    await expectFsError(service.readFile({ root: rootDir, path: 'missing.txt' }), 404);
    await expectFsError(service.getRawFile({ root: rootDir, path: 'missing.txt' }), 404);
    await expectFsError(service.getRawFile({ root: rootDir, path: 'sub' }), 400);
  });
});

describe('FsService.listDirs', () => {
  it('lists only directories with parent information', async () => {
    const dirs = await service.listDirs({ path: rootDir });
    await expectSamePath(dirs.path, rootDir);
    const parent = dirs.parent;
    expect(parent).not.toBeNull();
    if (parent === null) {
      throw new Error('expected a parent directory');
    }
    await expectSamePath(parent, path.dirname(rootDir));

    expect(dirs.entries.map((entry) => entry.name)).toEqual(['adir', 'node_modules', 'sub', 'zzdir']);
    expect(dirs.entries.every((entry) => entry.kind === 'dir')).toBe(true);
    expect(dirs.entries[1]?.path).toBe(path.join(path.resolve(dirs.path), 'node_modules'));
  });

  it('defaults to homeDir and returns a null parent at a filesystem root', async () => {
    const home = await service.listDirs();
    await expectSamePath(home.path, homeDir);
    expect(home.entries.map((entry) => entry.name)).toEqual(['nested']);

    const realRoot = await fs.realpath(rootDir);
    const filesystemRoot = path.parse(realRoot).root;
    const atRoot = await service.listDirs({ path: filesystemRoot });
    expect(atRoot.parent).toBeNull();
    await expectSamePath(atRoot.path, filesystemRoot);
  });

  it('maps a missing directory to 404 and a file to 400', async () => {
    await expectFsError(service.listDirs({ path: path.join(rootDir, 'missing-dir') }), 404);
    await expectFsError(service.listDirs({ path: path.join(rootDir, 'a.txt') }), 400);
  });
});

describe('FsError', () => {
  it('carries a status code and message', () => {
    const error = new FsError(403, '不在允许访问的目录范围内。');
    expect(error.statusCode).toBe(403);
    expect(error.message).toBe('不在允许访问的目录范围内。');
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('FsError');
  });
});
