import fs from 'node:fs/promises';
import path from 'node:path';
import { PERMISSION_MODES, type PermissionMode } from '../shared/types';

export interface SessionPreferences {
  model?: string;
  permissionMode?: Exclude<PermissionMode, 'bypassPermissions'>;
}

export interface SessionPreferencesInput {
  model?: string | null;
  permissionMode?: PermissionMode | null;
}

interface PersistedState {
  version: 1;
  webSessionIds: string[];
  preferences: Record<string, SessionPreferences>;
}

const STATE_VERSION = 1;

const PERSISTABLE_PERMISSION_MODES: ReadonlySet<string> = new Set(
  PERMISSION_MODES.filter((mode) => mode !== 'bypassPermissions'),
);

function emptyState(): PersistedState {
  return { version: STATE_VERSION, webSessionIds: [], preferences: {} };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function sanitizePreferences(value: unknown): SessionPreferences | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const prefs: SessionPreferences = {};
  if (isNonEmptyString(value.model)) {
    prefs.model = value.model;
  }
  if (
    typeof value.permissionMode === 'string' &&
    value.permissionMode !== 'bypassPermissions' &&
    PERSISTABLE_PERMISSION_MODES.has(value.permissionMode)
  ) {
    prefs.permissionMode = value.permissionMode as Exclude<PermissionMode, 'bypassPermissions'>;
  }
  return prefs.model === undefined && prefs.permissionMode === undefined ? undefined : prefs;
}

function parseState(parsed: unknown): PersistedState {
  if (!isRecord(parsed) || parsed.version !== STATE_VERSION) {
    return emptyState();
  }
  const state = emptyState();

  if (Array.isArray(parsed.webSessionIds)) {
    for (const id of parsed.webSessionIds) {
      if (isNonEmptyString(id) && !state.webSessionIds.includes(id)) {
        state.webSessionIds.push(id);
      }
    }
  }

  if (isRecord(parsed.preferences)) {
    for (const [sessionId, rawPrefs] of Object.entries(parsed.preferences)) {
      if (!isNonEmptyString(sessionId)) {
        continue;
      }
      const prefs = sanitizePreferences(rawPrefs);
      if (prefs !== undefined) {
        state.preferences[sessionId] = prefs;
      }
    }
  }

  return state;
}

export class StateStore {
  private state: PersistedState = emptyState();
  private saveChain: Promise<void> = Promise.resolve();

  constructor(private readonly filePath: string) {}

  async load(): Promise<void> {
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      this.state = parseState(JSON.parse(raw) as unknown);
    } catch {
      this.state = emptyState();
    }
  }

  listWebSessionIds(): string[] {
    return [...this.state.webSessionIds];
  }

  isWebSession(sessionId: string): boolean {
    return this.state.webSessionIds.includes(sessionId);
  }

  getPreferences(sessionId: string): SessionPreferences | undefined {
    const prefs = this.state.preferences[sessionId];
    return prefs === undefined ? undefined : { ...prefs };
  }

  async addWebSession(sessionId: string): Promise<void> {
    if (this.state.webSessionIds.includes(sessionId)) {
      await this.saveChain;
      return;
    }
    this.state.webSessionIds.push(sessionId);
    await this.persist();
  }

  async setPreferences(sessionId: string, prefs: SessionPreferencesInput): Promise<void> {
    const next: SessionPreferences = { ...(this.state.preferences[sessionId] ?? {}) };

    if (prefs.model !== undefined) {
      if (prefs.model === null) {
        delete next.model;
      } else {
        next.model = prefs.model;
      }
    }

    if (prefs.permissionMode !== undefined) {
      if (prefs.permissionMode === null || prefs.permissionMode === 'bypassPermissions') {
        delete next.permissionMode;
      } else if (PERSISTABLE_PERMISSION_MODES.has(prefs.permissionMode)) {
        next.permissionMode = prefs.permissionMode;
      }
    }

    if (next.model === undefined && next.permissionMode === undefined) {
      delete this.state.preferences[sessionId];
    } else {
      this.state.preferences[sessionId] = next;
    }

    await this.persist();
  }

  private persist(): Promise<void> {
    const snapshot = `${JSON.stringify(this.state, null, 2)}\n`;
    const task = this.saveChain.then(() => this.writeAtomic(snapshot));
    this.saveChain = task.catch(() => undefined);
    return task;
  }

  private async writeAtomic(snapshot: string): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    const tmpPath = `${this.filePath}.tmp`;
    await fs.writeFile(tmpPath, snapshot, 'utf8');
    await fs.rename(tmpPath, this.filePath);
  }
}
