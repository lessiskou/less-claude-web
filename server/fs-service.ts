import fs from 'node:fs/promises';
import path from 'node:path';
import type { Dirent, Stats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import type { DirEntry, DirsResponse, FilePreviewResponse, TreeResponse } from '../shared/types';
import { TEXT_PREVIEW_LIMIT_BYTES } from './config';

const INVALID_PATH_MESSAGE = '文件路径无效。';
const OUTSIDE_ROOT_MESSAGE = '不在允许访问的目录范围内。';
const MISSING_MESSAGE = '文件或目录不存在。';
const NOT_DIRECTORY_MESSAGE = '目标不是目录。';
const NOT_FILE_MESSAGE = '目标不是文件。';
const ACCESS_MESSAGE = '无法访问该路径。';
const BINARY_PREVIEW_MESSAGE = '无法预览二进制文件';

const BINARY_SNIFF_BYTES = 8192;
const HEAVY_DIR_NAMES = new Set(['node_modules', 'dist', 'build', 'coverage']);

const IMAGE_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
};

const LANGUAGE_BY_EXT: Record<string, string> = {
  ts: 'typescript',
  tsx: 'tsx',
  js: 'javascript',
  jsx: 'jsx',
  mjs: 'javascript',
  cjs: 'javascript',
  json: 'json',
  md: 'markdown',
  markdown: 'markdown',
  css: 'css',
  html: 'html',
  htm: 'html',
  py: 'python',
  go: 'go',
  rs: 'rust',
  java: 'java',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  yml: 'yaml',
  yaml: 'yaml',
  toml: 'toml',
  xml: 'xml',
  sql: 'sql',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
  rb: 'ruby',
  php: 'php',
  swift: 'swift',
  kt: 'kotlin',
  lua: 'lua',
  txt: 'text',
};

const TEXT_MIME: Record<string, string> = {
  txt: 'text/plain; charset=utf-8',
  text: 'text/plain; charset=utf-8',
  log: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  markdown: 'text/markdown; charset=utf-8',
  json: 'application/json; charset=utf-8',
  jsonc: 'application/json; charset=utf-8',
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  cjs: 'text/javascript; charset=utf-8',
  ts: 'text/plain; charset=utf-8',
  tsx: 'text/plain; charset=utf-8',
  jsx: 'text/plain; charset=utf-8',
  xml: 'text/xml; charset=utf-8',
  yml: 'text/yaml; charset=utf-8',
  yaml: 'text/yaml; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
};

const MIME_BY_EXT: Record<string, string> = { ...IMAGE_MIME, ...TEXT_MIME };

export class FsError extends Error {
  readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'FsError';
    this.statusCode = statusCode;
  }
}

export interface FsServiceDeps {
  allowedRoots: () => string[];
  homeDir: string;
}

export interface RawFileRef {
  absolutePath: string;
  mime: string;
  size: number;
}

function isMissingError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const code = (error as { code?: unknown }).code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

function foldCase(value: string): string {
  return process.platform === 'win32' ? value.toLowerCase() : value;
}

function samePath(a: string, b: string): boolean {
  return foldCase(a) === foldCase(b);
}

/** Boundary-safe containment: `root` itself or a descendant, never a sibling with a shared prefix. */
function isWithinRoot(root: string, target: string): boolean {
  const foldedRoot = foldCase(root);
  const foldedTarget = foldCase(target);
  if (foldedTarget === foldedRoot) {
    return true;
  }
  const prefix = foldedRoot.endsWith(path.sep) ? foldedRoot : foldedRoot + path.sep;
  return foldedTarget.startsWith(prefix);
}

function extensionOf(file: string): string {
  return path.extname(file).slice(1).toLowerCase();
}

function mimeOf(file: string): string {
  const ext = extensionOf(file);
  const known = MIME_BY_EXT[ext];
  if (known !== undefined) {
    return known;
  }
  return LANGUAGE_BY_EXT[ext] === undefined ? 'application/octet-stream' : 'text/plain; charset=utf-8';
}

function isHiddenName(name: string): boolean {
  return name.startsWith('.') || HEAVY_DIR_NAMES.has(name);
}

function direntKind(dirent: Dirent): DirEntry['kind'] {
  if (dirent.isSymbolicLink()) {
    return 'symlink';
  }
  return dirent.isDirectory() ? 'dir' : 'file';
}

function compareNames(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareTreeEntries(a: DirEntry, b: DirEntry): number {
  const rankA = a.kind === 'dir' ? 0 : 1;
  const rankB = b.kind === 'dir' ? 0 : 1;
  if (rankA !== rankB) {
    return rankA - rankB;
  }
  return compareNames(a.name, b.name);
}

function mapAccessError(error: unknown): FsError {
  return isMissingError(error) ? new FsError(404, MISSING_MESSAGE) : new FsError(403, ACCESS_MESSAGE);
}

function assertPathString(value: unknown, allowEmpty: boolean): asserts value is string {
  if (typeof value !== 'string' || value.includes('\0') || (!allowEmpty && value.length === 0)) {
    throw new FsError(400, INVALID_PATH_MESSAGE);
  }
}

async function readPreviewBytes(file: string, limit: number): Promise<Buffer> {
  let handle: FileHandle;
  try {
    handle = await fs.open(file, 'r');
  } catch (error) {
    throw mapAccessError(error);
  }
  try {
    const buffer = Buffer.alloc(limit + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead);
  } catch (error) {
    throw mapAccessError(error);
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/**
 * Resolves `requested` (absolute or relative to `root`) and enforces both
 * lexical and realpath containment. Returns the normalized absolute path.
 * Escapes throw `FsError` 403; missing targets throw `FsError` 404.
 */
export async function resolveWithinRoot(root: string, requested: string): Promise<string> {
  assertPathString(root, false);
  assertPathString(requested, true);

  const resolvedRoot = path.resolve(root);
  let realRoot: string;
  try {
    realRoot = await fs.realpath(resolvedRoot);
  } catch {
    // An unverifiable root cannot be proven safe.
    throw new FsError(403, OUTSIDE_ROOT_MESSAGE);
  }

  const resolvedTarget = path.isAbsolute(requested)
    ? path.resolve(requested)
    : path.resolve(resolvedRoot, requested);
  if (!isWithinRoot(resolvedRoot, resolvedTarget)) {
    throw new FsError(403, OUTSIDE_ROOT_MESSAGE);
  }

  let realTarget: string;
  try {
    realTarget = await fs.realpath(resolvedTarget);
  } catch (error) {
    throw mapAccessError(error);
  }
  if (!isWithinRoot(realRoot, realTarget)) {
    throw new FsError(403, OUTSIDE_ROOT_MESSAGE);
  }
  return resolvedTarget;
}

export class FsService {
  private readonly deps: FsServiceDeps;

  constructor(deps: FsServiceDeps) {
    this.deps = deps;
  }

  /** Arbitrary existing directory picker (dirs only, never files). */
  async listDirs(input: { path?: string } = {}): Promise<DirsResponse> {
    const requested =
      input.path === undefined || input.path === '' ? this.deps.homeDir : input.path;
    assertPathString(requested, false);
    const absolute = path.isAbsolute(requested)
      ? path.resolve(requested)
      : path.resolve(this.deps.homeDir, requested);

    let target: string;
    try {
      target = await fs.realpath(absolute);
    } catch (error) {
      throw mapAccessError(error);
    }

    const stats = await this.statTarget(target);
    if (!stats.isDirectory()) {
      throw new FsError(400, NOT_DIRECTORY_MESSAGE);
    }

    const entries: DirEntry[] = [];
    for (const dirent of await this.readDirents(target)) {
      if (!dirent.isDirectory()) {
        continue;
      }
      entries.push({ name: dirent.name, path: path.join(target, dirent.name), kind: 'dir' });
    }
    entries.sort((a, b) => compareNames(a.name, b.name));

    const parent = path.dirname(target) === target ? null : path.dirname(target);
    return { path: target, parent, entries };
  }

  async listTree(input: { root: string; path?: string; showHidden?: boolean }): Promise<TreeResponse> {
    await this.assertAllowedRoot(input.root);
    const requested = input.path === undefined ? '' : input.path;
    const target = await resolveWithinRoot(input.root, requested);

    const stats = await this.statTarget(target);
    if (!stats.isDirectory()) {
      throw new FsError(400, NOT_DIRECTORY_MESSAGE);
    }

    const entries: DirEntry[] = [];
    for (const dirent of await this.readDirents(target)) {
      if (input.showHidden !== true && isHiddenName(dirent.name)) {
        continue;
      }
      entries.push({
        name: dirent.name,
        path: path.join(target, dirent.name),
        kind: direntKind(dirent),
      });
    }
    entries.sort(compareTreeEntries);

    return { root: path.resolve(input.root), path: target, entries };
  }

  async readFile(input: { root: string; path: string }): Promise<FilePreviewResponse> {
    const { target, stats } = await this.resolveFile(input);
    const ext = extensionOf(target);

    const imageMime = IMAGE_MIME[ext];
    if (imageMime !== undefined) {
      return { kind: 'image', path: target, size: stats.size, mime: imageMime };
    }

    const buffer = await readPreviewBytes(target, TEXT_PREVIEW_LIMIT_BYTES);
    const head = buffer.subarray(0, Math.min(buffer.length, BINARY_SNIFF_BYTES));
    if (head.includes(0)) {
      return {
        kind: 'binary',
        path: target,
        size: stats.size,
        mime: mimeOf(target),
        message: BINARY_PREVIEW_MESSAGE,
      };
    }

    const truncated = stats.size > TEXT_PREVIEW_LIMIT_BYTES;
    const content = truncated ? buffer.subarray(0, TEXT_PREVIEW_LIMIT_BYTES) : buffer;
    return {
      kind: 'text',
      path: target,
      size: stats.size,
      content: content.toString('utf8'),
      truncated,
      language: LANGUAGE_BY_EXT[ext],
    };
  }

  async getRawFile(input: { root: string; path: string }): Promise<RawFileRef> {
    const { target, stats } = await this.resolveFile(input);
    return { absolutePath: target, mime: mimeOf(target), size: stats.size };
  }

  private async assertAllowedRoot(root: string): Promise<void> {
    assertPathString(root, false);

    let realRoot: string;
    try {
      realRoot = await fs.realpath(path.resolve(root));
    } catch {
      throw new FsError(403, OUTSIDE_ROOT_MESSAGE);
    }

    for (const allowed of this.deps.allowedRoots()) {
      if (typeof allowed !== 'string' || allowed.length === 0 || allowed.includes('\0')) {
        continue;
      }
      const resolvedAllowed = path.resolve(allowed);
      if (samePath(realRoot, resolvedAllowed)) {
        return;
      }
      try {
        if (samePath(realRoot, await fs.realpath(resolvedAllowed))) {
          return;
        }
      } catch {
        // A stale allowed root cannot confirm the request; keep checking.
      }
    }

    throw new FsError(403, OUTSIDE_ROOT_MESSAGE);
  }

  private async resolveFile(input: { root: string; path: string }): Promise<{ target: string; stats: Stats }> {
    assertPathString(input.path, false);
    await this.assertAllowedRoot(input.root);
    const target = await resolveWithinRoot(input.root, input.path);
    const stats = await this.statTarget(target);
    if (!stats.isFile()) {
      throw new FsError(400, NOT_FILE_MESSAGE);
    }
    return { target, stats };
  }

  private async statTarget(target: string): Promise<Stats> {
    try {
      return await fs.stat(target);
    } catch (error) {
      throw mapAccessError(error);
    }
  }

  private async readDirents(target: string): Promise<Dirent[]> {
    try {
      return await fs.readdir(target, { withFileTypes: true });
    } catch (error) {
      throw mapAccessError(error);
    }
  }
}
