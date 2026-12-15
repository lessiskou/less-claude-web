import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PermissionRequest, ToolCallDetail } from '../../../shared/types';
import PermissionCard from './PermissionCard';

function request(
  detail: ToolCallDetail,
  overrides: Partial<PermissionRequest> = {},
): PermissionRequest {
  return {
    requestId: 'req-1',
    sessionId: 's1',
    toolUseId: 'tu-1',
    toolName: 'Bash',
    canAllowForSession: true,
    detail,
    createdAt: 1_700_000_000_000,
    ...overrides,
  };
}

function renderCard(item: PermissionRequest, onRespond = vi.fn<(decision: unknown) => void>()) {
  render(<PermissionCard request={item} onRespond={onRespond} />);
  return onRespond;
}

describe('PermissionCard', () => {
  it('渲染工具名、标题、说明与 Bash 命令，并给出三个审批按钮', () => {
    const onRespond = renderCard(
      request(
        { kind: 'bash', command: 'npm test', description: '运行测试命令' },
        { title: '是否允许运行 npm test？', description: '需要执行命令' },
      ),
    );

    expect(screen.getByText('Bash')).toBeTruthy();
    expect(screen.getByText('是否允许运行 npm test？')).toBeTruthy();
    expect(screen.getByText('需要执行命令')).toBeTruthy();
    expect(screen.getByText('运行测试命令')).toBeTruthy();
    expect(screen.getByText('npm test')).toBeTruthy();

    expect(screen.getByRole('button', { name: '允许一次' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '本会话允许' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '拒绝' })).toBeTruthy();
    expect(onRespond).not.toHaveBeenCalled();
  });

  it('允许一次 → allow，本会话允许 → allow_session', async () => {
    const user = userEvent.setup();
    const onRespond = renderCard(request({ kind: 'bash', command: 'npm test' }));

    await user.click(screen.getByRole('button', { name: '允许一次' }));
    expect(onRespond).toHaveBeenCalledTimes(1);
    expect(onRespond).toHaveBeenCalledWith({ decision: 'allow' });

    await user.click(screen.getByRole('button', { name: '本会话允许' }));
    expect(onRespond).toHaveBeenCalledTimes(2);
    expect(onRespond).toHaveBeenLastCalledWith({ decision: 'allow_session' });
  });

  it('填写拒绝理由后点拒绝：携带 message', async () => {
    const user = userEvent.setup();
    const onRespond = renderCard(request({ kind: 'bash', command: 'rm -rf build' }));

    await user.type(screen.getByLabelText('拒绝原因（可选）'), '命令太危险');
    await user.click(screen.getByRole('button', { name: '拒绝' }));

    expect(onRespond).toHaveBeenCalledTimes(1);
    expect(onRespond).toHaveBeenCalledWith({ decision: 'deny', message: '命令太危险' });
  });

  it('拒绝原因为空：只发 deny，不带 message', async () => {
    const user = userEvent.setup();
    const onRespond = renderCard(request({ kind: 'bash', command: 'npm test' }));

    await user.click(screen.getByRole('button', { name: '拒绝' }));

    expect(onRespond).toHaveBeenCalledTimes(1);
    const decision = onRespond.mock.calls[0]![0] as { decision: string; message?: string };
    expect(decision).toEqual({ decision: 'deny' });
    expect(Object.prototype.hasOwnProperty.call(decision, 'message')).toBe(false);
  });

  it('canAllowForSession=false 时隐藏「本会话允许」，拒绝仍可用', () => {
    renderCard(request({ kind: 'bash', command: 'npm test' }, { canAllowForSession: false }));

    expect(screen.queryByRole('button', { name: '本会话允许' })).toBeNull();
    expect(screen.getByRole('button', { name: '允许一次' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '拒绝' })).toBeTruthy();
  });

  it('Edit 展示文件路径与旧/新内容', () => {
    renderCard(
      request({
        kind: 'edit',
        filePath: 'C:/repo/src/app.ts',
        oldText: '旧版本内容',
        newText: '新版本内容',
      }),
    );

    expect(screen.getByText('C:/repo/src/app.ts')).toBeTruthy();
    expect(screen.getByText('旧版本内容')).toBeTruthy();
    expect(screen.getByText('新版本内容')).toBeTruthy();
    expect(screen.getByText('旧')).toBeTruthy();
    expect(screen.getByText('新')).toBeTruthy();
  });

  it('Write 展示路径、内容预览与截断提示', () => {
    renderCard(
      request({
        kind: 'write',
        filePath: 'C:/repo/notes.md',
        contentPreview: '第一行内容',
        truncated: true,
      }),
    );

    expect(screen.getByText('C:/repo/notes.md')).toBeTruthy();
    expect(screen.getByText('第一行内容')).toBeTruthy();
    expect(screen.getByText(/内容已截断，仅显示前段/)).toBeTruthy();
  });

  it('Read 只展示文件路径', () => {
    renderCard(request({ kind: 'read', filePath: 'C:/repo/package.json' }));

    expect(screen.getByText('C:/repo/package.json')).toBeTruthy();
  });

  it('Plan 展示计划文本', () => {
    renderCard(request({ kind: 'plan', plan: '1. 修改配置\n2. 运行测试' }));

    expect(screen.getByText(/1\. 修改配置/)).toBeTruthy();
  });

  it('Generic 展示摘要与输入 JSON', () => {
    renderCard(
      request({
        kind: 'generic',
        summary: '自定义工具调用',
        input: { query: '精妙的输入' },
      }),
    );

    expect(screen.getByText('自定义工具调用')).toBeTruthy();
    expect(screen.getByText(/精妙的输入/)).toBeTruthy();
  });

  it('展示决策原因与被阻止路径', () => {
    renderCard(
      request(
        { kind: 'bash', command: 'npm test' },
        { decisionReason: '匹配了询问规则', blockedPath: 'C:/repo/秘钥.txt' },
      ),
    );

    expect(screen.getByText(/匹配了询问规则/)).toBeTruthy();
    expect(screen.getByText(/C:\/repo\/秘钥\.txt/)).toBeTruthy();
  });

  it('工具输入一律按文本渲染：HTML 字符串不会变成 DOM 标签', () => {
    const { container } = render(
      <PermissionCard
        request={request({ kind: 'bash', command: '<img src=x onerror=alert(1)>' })}
        onRespond={vi.fn()}
      />,
    );

    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeTruthy();
    expect(container.querySelector('img')).toBeNull();
  });
});
