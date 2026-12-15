export type Theme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'lcw.theme';

/** 仅明确存了 dark 才用深色；缺失、损坏或读取失败都回退浅色。 */
export function loadTheme(): Theme {
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    return stored === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
}

export function saveTheme(theme: Theme): void {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // 存储不可用时仅本次会话生效。
  }
}
