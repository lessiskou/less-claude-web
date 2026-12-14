import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkProxySettings, loadConfig } from '../../server/config';

describe('loadConfig', () => {
  it('defaults to 127.0.0.1:3000 and derives paths', () => {
    const c = loadConfig({}, { homeDir: 'C:/tmp/home', repoRoot: 'C:/repo' });
    expect(c.host).toBe('127.0.0.1');
    expect(c.port).toBe(3000);
    expect(c.dev).toBe(false);
    expect(c.stateFilePath).toBe(path.join('C:/tmp/home', '.less-claude-web', 'state.json'));
    expect(c.settingsPath).toBe(path.join('C:/tmp/home', '.claude', 'settings.json'));
    expect(c.webDistDir).toBe(path.join('C:/repo', 'web', 'dist'));
  });

  it('honors PORT and rejects invalid values', () => {
    expect(loadConfig({ PORT: '4100' }).port).toBe(4100);
    expect(() => loadConfig({ PORT: 'abc' })).toThrow(/PORT/);
    expect(() => loadConfig({ PORT: '0' })).toThrow(/PORT/);
  });

  it('checks proxy settings without throwing on missing/corrupt files', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lcw-cfg-'));
    const file = path.join(dir, 'settings.json');
    try {
      await fs.writeFile(file, JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:3425', ANTHROPIC_AUTH_TOKEN: 'x' } }));
      expect(await checkProxySettings(file)).toEqual({ found: true, baseUrl: 'http://127.0.0.1:3425' });
      await fs.writeFile(file, JSON.stringify({ env: { ANTHROPIC_AUTH_TOKEN: 'x' } }));
      const tokenOnly = await checkProxySettings(file);
      expect(tokenOnly).toEqual({ found: true });
      expect(tokenOnly.baseUrl).toBeUndefined();
      expect((await checkProxySettings(path.join(dir, 'missing.json'))).found).toBe(false);
      await fs.writeFile(file, '{bad');
      expect((await checkProxySettings(file)).found).toBe(false);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
