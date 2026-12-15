import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { SessionStats } from '../../../shared/types';
import SessionStatsBar from './SessionStatsBar';

const SAMPLE: SessionStats = {
  inputTokens: 500,
  outputTokens: 1_200,
  cacheReadTokens: 2_000_000,
  cacheCreationTokens: 300,
  totalInputTokens: 3_000_000,
  cacheHitRate: 0.6667,
  toolCalls: 7,
};

describe('SessionStatsBar', () => {
  it('显示五项指标、紧凑数值与精确 title', () => {
    render(<SessionStatsBar stats={SAMPLE} />);

    expect(screen.getByText('输入')).toBeTruthy();
    expect(screen.getByText('输出')).toBeTruthy();
    expect(screen.getByText('缓存')).toBeTruthy();
    expect(screen.getByText('平均缓存命中率')).toBeTruthy();
    expect(screen.getByText('工具调用')).toBeTruthy();

    expect(screen.getByText('3M').getAttribute('title')).toBe('总输入 3000000 tokens');
    expect(screen.getByText('1.2k').getAttribute('title')).toBe('输出 1200 tokens');
    expect(screen.getByText('2M').getAttribute('title')).toBe(
      '缓存读取 2000000 tokens · 缓存写入 300 tokens',
    );
    expect(screen.getByText('66.7%').getAttribute('title')).toBe(
      '平均缓存命中率 = Σ缓存读取 / Σ总输入（按 token 加权）',
    );
    expect(screen.getByText('7').getAttribute('title')).toBe('工具调用 7 次');
  });
});
