import { describe, expect, it, vi } from 'vitest';
import { createCliVersionDetector, parseClaudeCodeVersion } from '../../server/cli-version';

describe('parseClaudeCodeVersion', () => {
  it('extracts the first semantic version from claude --version output', () => {
    expect(parseClaudeCodeVersion('2.1.347 (Claude Code)')).toBe('2.1.347');
    expect(parseClaudeCodeVersion('Claude Code 3.0.0-beta.1\n')).toBe('3.0.0-beta.1');
    expect(parseClaudeCodeVersion('wrapper 1.2.3 next 4.5.6')).toBe('1.2.3');
  });

  it('returns null when no version is present', () => {
    expect(parseClaudeCodeVersion('Claude Code')).toBeNull();
    expect(parseClaudeCodeVersion('2.1')).toBeNull();
    expect(parseClaudeCodeVersion('')).toBeNull();
  });
});

describe('createCliVersionDetector', () => {
  it('caches the first successful result across calls', async () => {
    const run = vi.fn(async () => '2.1.347 (Claude Code)');
    const detect = createCliVersionDetector(run);

    await expect(detect()).resolves.toBe('2.1.347');
    await expect(detect()).resolves.toBe('2.1.347');
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('returns null when the runner throws and caches the failure', async () => {
    const run = vi.fn(async () => {
      throw new Error('claude not found');
    });
    const detect = createCliVersionDetector(run);

    await expect(detect()).resolves.toBeNull();
    await expect(detect()).resolves.toBeNull();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('returns null for unparseable output and caches it', async () => {
    const run = vi.fn(async () => 'no version here');
    const detect = createCliVersionDetector(run);

    await expect(detect()).resolves.toBeNull();
    await expect(detect()).resolves.toBeNull();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('shares one in-flight probe across concurrent calls', async () => {
    let resolveRun!: (output: string) => void;
    const run = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveRun = resolve;
        }),
    );
    const detect = createCliVersionDetector(run);

    const first = detect();
    const second = detect();
    resolveRun('2.1.347 (Claude Code)');

    await expect(Promise.all([first, second])).resolves.toEqual(['2.1.347', '2.1.347']);
    expect(run).toHaveBeenCalledTimes(1);
  });
});
