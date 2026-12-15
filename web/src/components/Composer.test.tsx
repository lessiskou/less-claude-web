import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { SessionSummary } from '../../../shared/types';
import Composer from './Composer';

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

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function baseProps() {
  return {
    session: session(),
    disabled: false,
    queuedCount: 0,
    externalConfirmed: false,
    onSend: vi.fn<(text: string, clientMessageId: string) => void>(),
    onInterrupt: vi.fn<() => void>(),
    onExternalConfirm: vi.fn<() => void>(),
  };
}

function textarea(): HTMLTextAreaElement {
  return screen.getByLabelText('消息输入框') as HTMLTextAreaElement;
}

describe('Composer', () => {
  it('Enter 发送裁剪后的文本与 UUID clientMessageId', () => {
    const props = baseProps();
    render(<Composer {...props} />);
    const el = textarea();
    el.focus();
    fireEvent.change(el, { target: { value: '  你好，世界  ' } });
    fireEvent.keyDown(el, { key: 'Enter' });

    expect(props.onSend).toHaveBeenCalledTimes(1);
    const [text, clientMessageId] = props.onSend.mock.calls[0]!;
    expect(text).toBe('你好，世界');
    expect(clientMessageId).toMatch(UUID_RE);
  });

  it('Shift+Enter 不发送', () => {
    const props = baseProps();
    render(<Composer {...props} />);
    const el = textarea();
    el.focus();
    fireEvent.change(el, { target: { value: '多行' } });
    fireEvent.keyDown(el, { key: 'Enter', shiftKey: true });

    expect(props.onSend).not.toHaveBeenCalled();
  });

  it('IME 组字中的 Enter（isComposing）不发送', () => {
    const props = baseProps();
    render(<Composer {...props} />);
    const el = textarea();
    el.focus();
    fireEvent.change(el, { target: { value: '拼' } });
    fireEvent.keyDown(el, { key: 'Enter', isComposing: true });

    expect(props.onSend).not.toHaveBeenCalled();
  });

  it('纯空白不发送', () => {
    const props = baseProps();
    render(<Composer {...props} />);
    const el = textarea();
    el.focus();
    fireEvent.change(el, { target: { value: '   \n  ' } });
    fireEvent.keyDown(el, { key: 'Enter' });

    expect(props.onSend).not.toHaveBeenCalled();
  });

  it('运行中显示排队提示，打断按钮触发 onInterrupt', async () => {
    const user = userEvent.setup();
    const props = baseProps();
    props.session = session({ status: 'running' });
    props.queuedCount = 2;
    render(<Composer {...props} />);

    expect(screen.getByText('当前回合结束后发送')).toBeTruthy();
    expect(screen.getByRole('button', { name: '已排队' })).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '打断' }));
    expect(props.onInterrupt).toHaveBeenCalledTimes(1);
  });

  it('等待审批同样显示排队提示与打断', () => {
    const props = baseProps();
    props.session = session({ status: 'waiting_permission' });
    render(<Composer {...props} />);

    expect(screen.getByText('当前回合结束后发送')).toBeTruthy();
    expect(screen.getByRole('button', { name: '打断' })).toBeTruthy();
  });

  it('error 状态显示恢复会话按钮：聚焦输入框且不发送', async () => {
    const user = userEvent.setup();
    const props = baseProps();
    props.session = session({ status: 'error' });
    render(<Composer {...props} />);

    const recover = screen.getByRole('button', { name: '恢复会话' });
    expect(recover).toBeTruthy();
    await user.click(recover);

    expect(props.onSend).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(textarea());
  });

  it('外部会话首次发送弹出警告，确认后才 onExternalConfirm + onSend', async () => {
    const user = userEvent.setup();
    const props = baseProps();
    props.session = session({ source: 'external', status: 'external' });
    render(<Composer {...props} />);

    const el = textarea();
    await user.type(el, '继续任务');
    await user.keyboard('{Enter}');

    expect(props.onSend).not.toHaveBeenCalled();
    expect(screen.getByText(/该会话可能仍在终端运行，同时续写可能导致记录丢消息。/)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '确认发送' }));
    expect(props.onExternalConfirm).toHaveBeenCalledTimes(1);
    expect(props.onSend).toHaveBeenCalledTimes(1);
    expect(props.onSend.mock.calls[0]![0]).toBe('继续任务');
  });

  it('外部会话警告点取消：既不确认也不发送', async () => {
    const user = userEvent.setup();
    const props = baseProps();
    props.session = session({ source: 'external', status: 'external' });
    render(<Composer {...props} />);

    const el = textarea();
    await user.type(el, '继续任务');
    await user.keyboard('{Enter}');
    expect(screen.getByRole('dialog')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '取消' }));
    expect(props.onExternalConfirm).not.toHaveBeenCalled();
    expect(props.onSend).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('externalConfirmed 后直接发送，不再弹警告', async () => {
    const user = userEvent.setup();
    const props = baseProps();
    props.session = session({ source: 'external', status: 'external' });
    props.externalConfirmed = true;
    render(<Composer {...props} />);

    const el = textarea();
    await user.type(el, '第二条');
    await user.keyboard('{Enter}');

    expect(props.onExternalConfirm).not.toHaveBeenCalled();
    expect(props.onSend).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
