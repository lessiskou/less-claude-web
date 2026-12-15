import { describe, expect, it } from 'vitest';
import { formatBytes, formatCost, formatDuration, formatTokens, relativeTime } from './format';

const now = 1_000_000;

describe('relativeTime', () => {
  it('一分钟内显示「刚刚」', () => {
    expect(relativeTime(now - 59_000, now)).toBe('刚刚');
  });

  it('显示分钟前', () => {
    expect(relativeTime(now - 5 * 60_000, now)).toBe('5 分钟前');
  });

  it('显示小时前', () => {
    expect(relativeTime(now - 3 * 3_600_000, now)).toBe('3 小时前');
  });

  it('显示天前', () => {
    expect(relativeTime(now - 2 * 86_400_000, now)).toBe('2 天前');
  });

  it('未来时间视为刚刚', () => {
    expect(relativeTime(now + 5_000, now)).toBe('刚刚');
  });
});

describe('formatBytes', () => {
  it('1 MB 显示为 1.0 MB', () => {
    expect(formatBytes(1_048_576)).toBe('1.0 MB');
  });

  it('字节显示为整数', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
  });

  it('KB 显示一位小数', () => {
    expect(formatBytes(2_048)).toBe('2.0 KB');
  });
});

describe('formatCost', () => {
  it('固定四位小数', () => {
    expect(formatCost(0.01234)).toBe('$0.0123');
    expect(formatCost(0)).toBe('$0.0000');
  });
});

describe('formatDuration', () => {
  it('秒保留一位小数', () => {
    expect(formatDuration(12_345)).toBe('12.3s');
    expect(formatDuration(500)).toBe('0.5s');
    expect(formatDuration(0)).toBe('0.0s');
  });
});

describe('formatTokens', () => {
  it('紧凑格式：k / M，去掉多余的 .0', () => {
    expect(formatTokens(0)).toBe('0');
    expect(formatTokens(-5)).toBe('0');
    expect(formatTokens(999)).toBe('999');
    expect(formatTokens(1_000)).toBe('1k');
    expect(formatTokens(1_200)).toBe('1.2k');
    expect(formatTokens(1_000_000)).toBe('1M');
    expect(formatTokens(3_400_000)).toBe('3.4M');
  });
});
