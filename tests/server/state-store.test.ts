import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { StateStore } from '../../server/state-store';

const dirs: string[] = [];
async function tmpStore() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lcw-state-'));
  dirs.push(dir);
  const file = path.join(dir, 'state.json');
  const store = new StateStore(file);
  await store.load();
  return { dir, file, store };
}
afterEach(async () => { await Promise.all(dirs.splice(0).map(d => fs.rm(d, { recursive: true, force: true }))); });

describe('StateStore', () => {
  it('starts empty when missing or corrupt', async () => {
    const { file, store } = await tmpStore();
    expect(store.listWebSessionIds()).toEqual([]);
    await fs.writeFile(file, '{not json');
    const second = new StateStore(file); await second.load();
    expect(second.listWebSessionIds()).toEqual([]);
  });

  it('dedupes web sessions and persists version 1 atomically', async () => {
    const { file, store } = await tmpStore();
    await store.addWebSession('s1'); await store.addWebSession('s1');
    const raw = JSON.parse(await fs.readFile(file, 'utf8'));
    expect(raw.version).toBe(1); expect(raw.webSessionIds).toEqual(['s1']);
    expect((await fs.readdir(path.dirname(file))).some(n => n.endsWith('.tmp'))).toBe(false);
  });

  it('merges preferences, deletes with null, and clears the saved mode on bypassPermissions', async () => {
    const { store } = await tmpStore();
    await store.setPreferences('s1', { model: 'opus', permissionMode: 'plan' });
    await store.setPreferences('s1', { model: null });
    expect(store.getPreferences('s1')).toEqual({ model: undefined, permissionMode: 'plan' });
    await store.setPreferences('s1', { permissionMode: 'bypassPermissions' });
    expect(store.getPreferences('s1')).toBeUndefined();
  });

  it('drops invalid and unknown fields defensively on load', async () => {
    const { file } = await tmpStore();
    await fs.writeFile(
      file,
      JSON.stringify({
        version: 1,
        webSessionIds: ['s1', 's1', '', 42, null],
        preferences: {
          s1: { model: 'sonnet', permissionMode: 'plan', extra: 'drop' },
          s2: { permissionMode: 'bypassPermissions' },
          s3: { model: 7, permissionMode: 'bogus' },
          s4: 'nope',
        },
        extraTopLevel: true,
      }),
    );
    const store = new StateStore(file);
    await store.load();
    expect(store.listWebSessionIds()).toEqual(['s1']);
    expect(store.getPreferences('s1')).toEqual({ model: 'sonnet', permissionMode: 'plan' });
    expect(store.getPreferences('s2')).toBeUndefined();
    expect(store.getPreferences('s3')).toBeUndefined();
    expect(store.getPreferences('s4')).toBeUndefined();
  });

  it('keeps persisted preferences and bypassPermissions is never written', async () => {
    const { file, store } = await tmpStore();
    await store.setPreferences('s1', { model: 'opus', permissionMode: 'acceptEdits' });
    const reloaded = new StateStore(file);
    await reloaded.load();
    expect(reloaded.getPreferences('s1')).toEqual({ model: 'opus', permissionMode: 'acceptEdits' });
    await reloaded.setPreferences('s1', { permissionMode: 'bypassPermissions' });
    const raw = JSON.parse(await fs.readFile(file, 'utf8'));
    expect(raw.preferences.s1).toEqual({ model: 'opus' });
    expect(JSON.stringify(raw)).not.toContain('bypassPermissions');
  });
});
