import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Config {
  host: '127.0.0.1';
  port: number; // PORT env, default 3000, integer 1..65535
  dev: boolean; // --dev CLI flag
  homeDir: string;
  repoRoot: string;
  stateFilePath: string; // <homeDir>/.less-claude-web/state.json
  settingsPath: string; // <homeDir>/.claude/settings.json
  webDistDir: string; // <repoRoot>/web/dist
}

export interface ProxySettingsCheck {
  found: boolean;
  baseUrl?: string;
}

export const IDLE_RELEASE_MS = 15 * 60_000;
export const WARM_RUNTIME_LIMIT = 6;
export const NO_CLIENT_RELEASE_MS = 30_000;
export const LIST_REFRESH_MS = 10_000;
export const SWEEP_INTERVAL_MS = 60_000;
export const TEXT_PREVIEW_LIMIT_BYTES = 1_048_576;
export const TOOL_RESULT_PREVIEW_CHARS = 20_000;
export const WRITE_PREVIEW_CHARS = 4_000;

const DEFAULT_PORT = 3000;

function findRepoRoot(startDir: string): string {
  let dir = startDir;
  for (;;) {
    if (existsSync(path.join(dir, 'package.json'))) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      return startDir;
    }
    dir = parent;
  }
}

function parsePort(env: NodeJS.ProcessEnv): number {
  const raw = env.PORT;
  if (raw === undefined) {
    return DEFAULT_PORT;
  }
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`PORT 无效: "${raw}"，应为 1..65535 的整数`);
  }
  return port;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

export function loadConfig(
  env: NodeJS.ProcessEnv,
  opts: { homeDir?: string; repoRoot?: string; dev?: boolean } = {},
): Config {
  const homeDir = opts.homeDir ?? os.homedir();
  const repoRoot = opts.repoRoot ?? findRepoRoot(path.dirname(fileURLToPath(import.meta.url)));
  return {
    host: '127.0.0.1',
    port: parsePort(env),
    dev: opts.dev ?? false,
    homeDir,
    repoRoot,
    stateFilePath: path.join(homeDir, '.less-claude-web', 'state.json'),
    settingsPath: path.join(homeDir, '.claude', 'settings.json'),
    webDistDir: path.join(repoRoot, 'web', 'dist'),
  };
}

export async function checkProxySettings(settingsPath: string): Promise<ProxySettingsCheck> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await fs.readFile(settingsPath, 'utf8'));
  } catch {
    return { found: false };
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return { found: false };
  }
  const env = (parsed as { env?: unknown }).env;
  if (typeof env !== 'object' || env === null) {
    return { found: false };
  }
  const record = env as Record<string, unknown>;
  const baseUrl = isNonEmptyString(record.ANTHROPIC_BASE_URL) ? record.ANTHROPIC_BASE_URL : undefined;
  const hasAuth = isNonEmptyString(record.ANTHROPIC_AUTH_TOKEN);
  if (!baseUrl && !hasAuth) {
    return { found: false };
  }
  return baseUrl === undefined ? { found: true } : { found: true, baseUrl };
}
