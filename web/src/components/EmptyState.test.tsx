import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { SessionSummary } from '../../../shared/types';
import EmptyState from './EmptyState';

const now = Date.now();

function session(id: string, overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    sessionId: id,
    title: `会话 ${id}`,
    lastModified: now - 60_000,
    source: 'web',
    status: 'idle',
    runtimeActive: false,
    queuedCount: 0,
    ...overrides,
  };
}

/** 7 个会话：s1 最新 … s7 最旧；s1 运行中、s2 等待审批。 */
const sessions: SessionSummary[] = [
  session('s1', { title: '会话 1', status: 'running', runtimeActive: true, lastModified: now - 60_000 }),
  session('s2', { title: '会话 2', status: 'waiting_permission', lastModified: now - 2 * 60_000 }),
  session('s3', { title: '会话 3', lastModified: now - 3 * 60_000 }),
  session('s4', { title: '会话 4', lastModified: now - 4 * 60_000 }),
  session('s5', { title: '会话 5', lastModified: now - 5 * 60_000 }),
  session('s6', { title: '会话 6', lastModified: now - 6 * 60_000 }),
  session('s7', { title: '会话 7', lastModified: now - 7 * 60_000 }),
];

describe('EmptyState', () => {
  it('显示运行中 / 等待审批计数', () => {
    render(<EmptyState sessions={sessions} onSelect={vi.fn()} onNewSession={vi.fn()} />);

    expect(screen.getByText('1 运行中')).toBeTruthy();
    expect(screen.getByText('1 等待审批')).toBeTruthy();
  });

  it('最多显示 5 条最近会话', () => {
    render(<EmptyState sessions={sessions} onSelect={vi.fn()} onNewSession={vi.fn()} />);

    expect(screen.getByText('会话 1')).toBeTruthy();
    expect(screen.getByText('会话 2')).toBeTruthy();
    expect(screen.getByText('会话 3')).toBeTruthy();
    expect(screen.getByText('会话 4')).toBeTruthy();
    expect(screen.getByText('会话 5')).toBeTruthy();
    expect(screen.queryByText('会话 6')).toBeNull();
    expect(screen.queryByText('会话 7')).toBeNull();
  });

  it('按 lastModified 降序展示，点击行调用 onSelect', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<EmptyState sessions={sessions} onSelect={onSelect} onNewSession={vi.fn()} />);

    const rows = screen.getAllByRole('button').filter((el) => el.textContent?.includes('会话 '));
    expect(rows).toHaveLength(5);
    expect(rows[0]?.textContent).toContain('会话 1');
    expect(rows[4]?.textContent).toContain('会话 5');

    await user.click(rows[0]!);
    expect(onSelect).toHaveBeenCalledWith('s1');
  });

  it('快捷新建按钮调用 onNewSession', async () => {
    const user = userEvent.setup();
    const onNewSession = vi.fn();
    render(<EmptyState sessions={sessions} onSelect={vi.fn()} onNewSession={onNewSession} />);

    await user.click(screen.getByRole('button', { name: '新建会话' }));
    expect(onNewSession).toHaveBeenCalledTimes(1);
  });

  it('空列表时计数为 0 且不渲染会话行', () => {
    render(<EmptyState sessions={[]} onSelect={vi.fn()} onNewSession={vi.fn()} />);

    expect(screen.getByText('0 运行中')).toBeTruthy();
    expect(screen.getByText('0 等待审批')).toBeTruthy();
    expect(screen.queryAllByRole('button')).toHaveLength(1); // 仅快捷新建按钮
  });
});
