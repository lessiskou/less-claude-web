import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PermissionMode, SessionSummary } from '../../../shared/types';
import SessionHeader from './SessionHeader';

function session(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    sessionId: 's1',
    title: '会话 s1',
    lastModified: Date.now(),
    source: 'web',
    status: 'idle',
    runtimeActive: false,
    queuedCount: 0,
    ...overrides,
  };
}

function baseProps() {
  return {
    onSetModel: vi.fn<(model: string | null) => void>(),
    onSetPermissionMode: vi.fn<(mode: PermissionMode) => void>(),
    onReleaseForHandoff: vi.fn<() => void>(),
  };
}

function stubClipboard(): ReturnType<typeof vi.fn> {
  const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  });
  return writeText;
}

describe('SessionHeader', () => {
  it('复制会话 ID 调用 navigator.clipboard.writeText', async () => {
    const user = userEvent.setup();
    const writeText = stubClipboard();
    render(<SessionHeader session={session()} {...baseProps()} />);

    await user.click(screen.getByRole('button', { name: '复制会话 ID' }));
    expect(writeText).toHaveBeenCalledWith('s1');
  });

  it('running 状态点击在终端恢复：阻断提示，不显示命令', async () => {
    const user = userEvent.setup();
    const props = baseProps();
    render(<SessionHeader session={session({ status: 'running' })} {...props} />);

    await user.click(screen.getByRole('button', { name: '在终端恢复' }));
    expect(screen.getByText('先打断或处理审批后再交接')).toBeTruthy();
    expect(screen.queryByText(/claude --resume/)).toBeNull();
    expect(props.onReleaseForHandoff).not.toHaveBeenCalled();
  });

  it('waiting_permission 状态同样阻断交接', async () => {
    const user = userEvent.setup();
    render(
      <SessionHeader session={session({ status: 'waiting_permission' })} {...baseProps()} />,
    );

    await user.click(screen.getByRole('button', { name: '在终端恢复' }));
    expect(screen.getByText('先打断或处理审批后再交接')).toBeTruthy();
  });

  it('空闲且无运行时：直接显示恢复命令与复制', async () => {
    const user = userEvent.setup();
    const writeText = stubClipboard();
    render(<SessionHeader session={session({ status: 'idle', runtimeActive: false })} {...baseProps()} />);

    await user.click(screen.getByRole('button', { name: '在终端恢复' }));
    expect(screen.getByText(/claude --resume s1/)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '复制命令' }));
    expect(writeText).toHaveBeenCalledWith('claude --resume s1');
  });

  it('空闲且运行时活跃：先释放，runtimeActive 变 false 后才出现命令', async () => {
    const user = userEvent.setup();
    const props = baseProps();
    const { rerender } = render(
      <SessionHeader session={session({ status: 'idle', runtimeActive: true })} {...props} />,
    );

    await user.click(screen.getByRole('button', { name: '在终端恢复' }));
    // 释放前不显示命令。
    expect(screen.queryByText(/claude --resume/)).toBeNull();

    await user.click(screen.getByRole('button', { name: '释放并交接' }));
    expect(props.onReleaseForHandoff).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/claude --resume/)).toBeNull();

    // 服务端 session_state 回来后 runtimeActive=false，此时展示命令。
    rerender(
      <SessionHeader session={session({ status: 'idle', runtimeActive: false })} {...props} />,
    );
    expect(screen.getByText(/claude --resume s1/)).toBeTruthy();
  });

  it('开启 bypass 需要勾选确认，生效后显示红色横幅', async () => {
    const user = userEvent.setup();
    const props = baseProps();
    const { rerender } = render(
      <SessionHeader session={session({ runtimeActive: true })} {...props} />,
    );

    await user.selectOptions(screen.getByLabelText('权限模式'), 'bypassPermissions');
    expect(screen.getByLabelText('我明白这会跳过全部权限检查')).toBeTruthy();
    expect(props.onSetPermissionMode).not.toHaveBeenCalled();

    // 未勾选时确认无效。
    await user.click(screen.getByRole('button', { name: '确认开启' }));
    expect(props.onSetPermissionMode).not.toHaveBeenCalled();

    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: '确认开启' }));
    expect(props.onSetPermissionMode).toHaveBeenCalledTimes(1);
    expect(props.onSetPermissionMode).toHaveBeenCalledWith('bypassPermissions');

    rerender(
      <SessionHeader
        session={session({ runtimeActive: true, permissionMode: 'bypassPermissions' })}
        {...props}
      />,
    );
    expect(screen.getByText(/全部权限检查已被跳过/)).toBeTruthy();
  });

  it('选择非 bypass 模式立即发送', async () => {
    const user = userEvent.setup();
    const props = baseProps();
    render(<SessionHeader session={session({ runtimeActive: true })} {...props} />);

    await user.selectOptions(screen.getByLabelText('权限模式'), 'plan');
    expect(props.onSetPermissionMode).toHaveBeenCalledTimes(1);
    expect(props.onSetPermissionMode).toHaveBeenCalledWith('plan');
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('无运行时：bypass 选项禁用、显示提示、不会发送', () => {
    const props = baseProps();
    render(<SessionHeader session={session({ runtimeActive: false })} {...props} />);

    const select = screen.getByLabelText('权限模式') as HTMLSelectElement;
    const bypassOption = select.querySelector('option[value="bypassPermissions"]');
    expect(bypassOption).not.toBeNull();
    expect((bypassOption as HTMLOptionElement).disabled).toBe(true);
    expect(screen.getByText('发送一条消息后可在运行时中开启 bypass')).toBeTruthy();

    fireEvent.change(select, { target: { value: 'bypassPermissions' } });
    expect(props.onSetPermissionMode).not.toHaveBeenCalled();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('模型缺省显示 CLI 默认；选择 sonnet 立即发送', async () => {
    const user = userEvent.setup();
    const props = baseProps();
    render(<SessionHeader session={session()} {...props} />);

    expect((screen.getByLabelText('模型') as HTMLSelectElement).value).toBe('');
    expect(
      screen.getByRole('option', { name: 'CLI 默认' }),
    ).toBeTruthy();

    await user.selectOptions(screen.getByLabelText('模型'), 'sonnet');
    expect(props.onSetModel).toHaveBeenCalledWith('sonnet');
  });

  it('权限模式缺省显示未选择占位', () => {
    render(<SessionHeader session={session()} {...baseProps()} />);

    const select = screen.getByLabelText('权限模式') as HTMLSelectElement;
    expect(select.value).toBe('');
    expect(screen.getByText('未选择（首次发送按默认询问）')).toBeTruthy();
  });
});
