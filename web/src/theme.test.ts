import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { THEME_STORAGE_KEY, applyTheme, loadTheme, saveTheme } from './theme';

beforeEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.theme;
});

afterEach(() => {
  vi.restoreAllMocks();
  delete document.documentElement.dataset.theme;
});

describe('loadTheme', () => {
  it('默认返回 light', () => {
    expect(loadTheme()).toBe('light');
  });

  it('存储 dark 时返回 dark', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    expect(loadTheme()).toBe('dark');
  });

  it('损坏或 light 值回退 light', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'light');
    expect(loadTheme()).toBe('light');
    localStorage.setItem(THEME_STORAGE_KEY, 'not-a-theme');
    expect(loadTheme()).toBe('light');
  });

  it('存储读取抛错时回退 light', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage blocked');
    });
    expect(loadTheme()).toBe('light');
  });
});

describe('applyTheme / saveTheme', () => {
  it('设置根节点 data-theme 并写入 localStorage', () => {
    applyTheme('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');

    saveTheme('dark');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');

    saveTheme('light');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
  });

  it('存储写入抛错时静默降级', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota exceeded');
    });
    expect(() => saveTheme('dark')).not.toThrow();
  });
});
