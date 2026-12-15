import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ProjectGroup, SessionSummary } from '../../../shared/types';
import type { AppStoreState } from '../store';
import Sidebar, { filterSessions, groupProjects } from './Sidebar';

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

const alphaNew = session('a1', {
  title: '修复登录问题',
  cwd: 'C:/repo/alpha',
  gitBranch: 'main',
  source: 'web',
  status: 'running',
  runtimeActive: true,
  lastModified: now - 60_000,
});
const alphaOld = session('a2', {
  title: '重构搜索逻辑',
  cwd: 'C:/repo/alpha',
  gitBranch: 'feature/search',
  source: 'external',
  status: 'waiting_permission',
  lastModified: now - 30 * 60_000,
  queuedCount: 2,
});
const betaNew = session('b1', {
  title: '数据分析脚本',
  cwd: 'C:/repo/beta',
  source: 'internal',
  status: 'idle',
  lastModified: now - 3 * 3_600_000,
});
const betaOld = session('b2', {
  title: '崩溃修复',
  cwd: 'C:/repo/beta',
  source: 'web',
  status: 'error',
  lastModified: now - 26 * 3_600_000,
});
const betaExternal = session('b3', {
  title: '终端里的会话',
  cwd: 'C:/repo/beta',
  source: 'external',
  status: 'external',
  lastModified: now - 2 * 86_400_000,
});

const sessions = [alphaNew, alphaOld, betaNew, betaOld, betaExternal];
const projects: ProjectGroup[] = [
  { key: 'alpha-key', name: 'alpha', cwd: 'C:/repo/alpha', sessions: [alphaNew, alphaOld] },
  { key: 'beta-key', name: 'beta', cwd: 'C:/repo/beta', sessions: [betaNew, betaOld, betaExternal] },
];

function makeProps() {
  return {
    sessions,
    projects,
    selectedSessionId: null,
    filter: { query: '', kind: 'all' } as AppStoreState['filter'],
    showInternal: false,
    showArchived: false,
    waitingCount: 1,
    notificationsEnabled: false,
    theme: 'light' as const,
    claudeCodeVersion: '2.1.347' as string | null,
    onSelect: vi.fn(),
    onNewSession: vi.fn<(cwd: string) => void>(),
    onRefreshSessions: vi.fn(),
    onFilterChange: vi.fn(),
    onScopeChange: vi.fn(),
    onEnableNotifications: vi.fn(),
    onToggleTheme: vi.fn(),
  };
}

/** 受控 filter 的渲染壳：让搜索框 / 筛选 chips 真正驱动列表。 */
function SearchHarness() {
  const [filter, setFilter] = useState<AppStoreState['filter']>({ query: '', kind: 'all' });
  const props = makeProps();
  return (
    <Sidebar
      {...props}
      filter={filter}
      onFilterChange={(patch) => setFilter((current) => ({ ...current, ...patch }))}
    />
  );
}

describe('filterSessions（纯函数）', () => {
  it('kind: all 返回全部，running 仅运行中，waiting 仅等待审批', () => {
    expect(filterSessions(sessions, { query: '', kind: 'all' })).toHaveLength(5);
    expect(filterSessions(sessions, { query: '', kind: 'running' })).toEqual([alphaNew]);
    expect(filterSessions(sessions, { query: '', kind: 'waiting' })).toEqual([alphaOld]);
  });

  it('query 不区分大小写地匹配 title / cwd / gitBranch', () => {
    expect(filterSessions(sessions, { query: '登录', kind: 'all' })).toEqual([alphaNew]);
    expect(filterSessions(sessions, { query: 'FEATURE', kind: 'all' })).toEqual([alphaOld]);
    expect(filterSessions(sessions, { query: 'repo/beta', kind: 'all' })).toEqual([
      betaNew,
      betaOld,
      betaExternal,
    ]);
    expect(filterSessions(sessions, { query: 'ALPHA', kind: 'all' })).toEqual([alphaNew, alphaOld]);
    expect(filterSessions(sessions, { query: '没有这个会话', kind: 'all' })).toEqual([]);
  });

  it('query 与 kind 组合生效', () => {
    expect(filterSessions(sessions, { query: 'repo/beta', kind: 'running' })).toEqual([]);
    expect(filterSessions(sessions, { query: 'repo/beta', kind: 'waiting' })).toEqual([]);
  });
});

describe('groupProjects（纯函数）', () => {
  it('按 cwd 分组，组内按 lastModified 降序', () => {
    const groups = groupProjects(sessions);
    expect(groups.map((group) => group.name)).toEqual(['alpha', 'beta']);
    expect(groups[0]?.sessions.map((item) => item.sessionId)).toEqual(['a1', 'a2']);
    expect(groups[1]?.sessions.map((item) => item.sessionId)).toEqual(['b1', 'b2', 'b3']);
  });

  it('组按最近会话时间降序排列', () => {
    const groups = groupProjects([betaOld, alphaOld, betaNew]);
    expect(groups.map((group) => group.name)).toEqual(['alpha', 'beta']);
    expect(groups[0]?.sessions.map((item) => item.sessionId)).toEqual(['a2']);
  });

  it('已知项目组提供 key/name，无 cwd 的会话归入「未指定目录」', () => {
    const known = groupProjects(sessions, projects);
    expect(known.map((group) => group.key)).toEqual(['alpha-key', 'beta-key']);
    expect(known.map((group) => group.name)).toEqual(['alpha', 'beta']);

    const orphan = session('o1', { title: '孤儿会话', cwd: undefined });
    const orphans = groupProjects([orphan], projects);
    expect(orphans).toHaveLength(1);
    expect(orphans[0]?.name).toBe('未指定目录');
    expect(orphans[0]?.sessions.map((item) => item.sessionId)).toEqual(['o1']);
  });
});

describe('Sidebar', () => {
  it('渲染项目组、行内状态点/来源/分支/相对时间/排队徽标与等待计数', () => {
    render(<Sidebar {...makeProps()} />);

    expect(screen.getByRole('button', { name: 'alpha' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'beta' })).toBeTruthy();

    const runningRow = screen.getByRole('button', { name: /修复登录问题/ });
    within(runningRow).getByText('网页');
    expect(screen.getByText('main')).toBeTruthy();
    expect(screen.getByText('1 分钟前')).toBeTruthy();

    const waitingRow = screen.getByRole('button', { name: /重构搜索逻辑/ });
    within(waitingRow).getByText('外部');
    within(waitingRow).getByText('已排队 2');
    expect(screen.getByText('feature/search')).toBeTruthy();

    within(screen.getByRole('button', { name: /数据分析脚本/ })).getByText('内部');
    within(screen.getByRole('button', { name: /终端里的会话/ })).getByText('外部');

    expect(screen.getByText('1 运行中')).toBeTruthy();
    expect(screen.getByText('1 等待审批')).toBeTruthy();
  });

  it('搜索框按 title/cwd/branch 过滤列表', async () => {
    const user = userEvent.setup();
    render(<SearchHarness />);

    const input = screen.getByLabelText('搜索会话');
    await user.type(input, 'feature');

    expect(screen.getByText('重构搜索逻辑')).toBeTruthy();
    expect(screen.queryByText('修复登录问题')).toBeNull();
    expect(screen.queryByText('数据分析脚本')).toBeNull();
    expect(screen.queryByText('崩溃修复')).toBeNull();

    await user.clear(input);
    await user.type(input, 'repo/beta');
    expect(screen.getByText('数据分析脚本')).toBeTruthy();
    expect(screen.getByText('崩溃修复')).toBeTruthy();
    expect(screen.queryByText('修复登录问题')).toBeNull();

    await user.clear(input);
    await user.type(input, '登录');
    expect(screen.getByText('修复登录问题')).toBeTruthy();
    expect(screen.queryByText('重构搜索逻辑')).toBeNull();
  });

  it('筛选 chips：运行中仅显示运行中，等待审批仅显示等待审批', async () => {
    const user = userEvent.setup();
    render(<SearchHarness />);

    await user.click(screen.getByRole('button', { name: '运行中' }));
    expect(screen.getByText('修复登录问题')).toBeTruthy();
    expect(screen.queryByText('重构搜索逻辑')).toBeNull();
    expect(screen.queryByText('数据分析脚本')).toBeNull();

    await user.click(screen.getByRole('button', { name: '等待审批' }));
    expect(screen.getByText('重构搜索逻辑')).toBeTruthy();
    expect(screen.queryByText('修复登录问题')).toBeNull();

    await user.click(screen.getByRole('button', { name: '全部' }));
    expect(screen.getByText('修复登录问题')).toBeTruthy();
    expect(screen.getByText('数据分析脚本')).toBeTruthy();
  });

  it('点击会话行调用 onSelect', async () => {
    const user = userEvent.setup();
    const props = makeProps();
    render(<Sidebar {...props} />);

    await user.click(screen.getByRole('button', { name: /修复登录问题/ }));
    expect(props.onSelect).toHaveBeenCalledWith('a1');

    await user.click(screen.getByRole('button', { name: /崩溃修复/ }));
    expect(props.onSelect).toHaveBeenCalledWith('b2');
  });

  it('点击项目名选中该项目最近的会话', async () => {
    const user = userEvent.setup();
    const props = makeProps();
    render(<Sidebar {...props} />);

    await user.click(screen.getByRole('button', { name: 'alpha' }));
    expect(props.onSelect).toHaveBeenCalledWith('a1');

    await user.click(screen.getByRole('button', { name: 'beta' }));
    expect(props.onSelect).toHaveBeenCalledWith('b1');
  });

  it('chevron 折叠 / 展开项目组', async () => {
    const user = userEvent.setup();
    render(<Sidebar {...makeProps()} />);

    await user.click(screen.getByRole('button', { name: '折叠 alpha' }));
    expect(screen.queryByText('修复登录问题')).toBeNull();
    expect(screen.queryByText('重构搜索逻辑')).toBeNull();
    expect(screen.getByText('数据分析脚本')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '展开 alpha' }));
    expect(screen.getByText('修复登录问题')).toBeTruthy();
  });

  it('范围开关调用 onScopeChange', async () => {
    const user = userEvent.setup();
    const props = makeProps();
    render(<Sidebar {...props} />);

    await user.click(screen.getByLabelText('显示内部会话'));
    expect(props.onScopeChange).toHaveBeenCalledWith(true, false);

    await user.click(screen.getByLabelText('显示已归档'));
    expect(props.onScopeChange).toHaveBeenCalledWith(false, true);
  });

  it('刷新按钮调用 onRefreshSessions', async () => {
    const user = userEvent.setup();
    const props = makeProps();
    render(<Sidebar {...props} />);

    await user.click(screen.getByRole('button', { name: '刷新' }));
    expect(props.onRefreshSessions).toHaveBeenCalledTimes(1);
  });

  it('通知按钮调用对应回调', async () => {
    const user = userEvent.setup();
    const props = makeProps();
    render(<Sidebar {...props} />);

    await user.click(screen.getByRole('button', { name: '开启通知' }));
    expect(props.onEnableNotifications).toHaveBeenCalledTimes(1);
  });

  it('每个项目组的 + 按钮传入该组 cwd，且没有全局新建会话按钮', async () => {
    const user = userEvent.setup();
    const props = makeProps();
    render(<Sidebar {...props} />);

    expect(screen.queryByRole('button', { name: '新建会话' })).toBeNull();

    await user.click(screen.getByRole('button', { name: '在 alpha 新建会话' }));
    expect(props.onNewSession).toHaveBeenLastCalledWith('C:/repo/alpha');

    await user.click(screen.getByRole('button', { name: '在 beta 新建会话' }));
    expect(props.onNewSession).toHaveBeenLastCalledWith('C:/repo/beta');
  });

  it('没有 cwd 的项目组不显示新建按钮', () => {
    const props = makeProps();
    const orphan = session('o1', { title: '孤儿会话', cwd: undefined });
    render(<Sidebar {...props} sessions={[orphan]} projects={[]} />);

    expect(screen.getByRole('button', { name: '未指定目录' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /新建会话/ })).toBeNull();
  });

  it('主题切换按钮按当前主题显示标签并调用 onToggleTheme', async () => {
    const user = userEvent.setup();
    const props = makeProps();
    const { rerender } = render(<Sidebar {...props} />);

    await user.click(screen.getByRole('button', { name: '切换到深色主题' }));
    expect(props.onToggleTheme).toHaveBeenCalledTimes(1);

    rerender(<Sidebar {...props} theme="dark" />);
    expect(screen.getByRole('button', { name: '切换到浅色主题' })).toBeTruthy();
  });

  it('底部显示 Claude Code 版本，未知时显示占位文案', () => {
    const props = makeProps();
    const { rerender } = render(<Sidebar {...props} />);
    expect(screen.getByText('Claude Code 2.1.347')).toBeTruthy();

    rerender(<Sidebar {...props} claudeCodeVersion={null} />);
    expect(screen.getByText('Claude Code 版本未知')).toBeTruthy();
  });

  it('搜索无结果时显示「没有匹配的会话」', async () => {
    const user = userEvent.setup();
    render(<SearchHarness />);

    await user.type(screen.getByLabelText('搜索会话'), '绝对匹配不到');
    expect(screen.getByText('没有匹配的会话')).toBeTruthy();
  });
});
