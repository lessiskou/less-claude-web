import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { DirsResponse } from '../../../shared/types';
import NewSessionDialog, { type CreateSessionInput } from './NewSessionDialog';

/** 假目录服务：任意路径都返回 alpha / beta 两个子目录。 */
function makeBrowseDirs() {
  return vi.fn(async (path?: string): Promise<DirsResponse> => {
    const current = path ?? 'C:/work';
    return {
      path: current,
      parent: current === 'C:/work' ? null : 'C:/work',
      entries: [
        { name: 'alpha', path: `${current}/alpha`, kind: 'dir' },
        { name: 'beta', path: `${current}/beta`, kind: 'dir' },
      ],
    };
  });
}

function makeIdSequence() {
  const ids = ['sid-1', 'cmid-1', 'sid-2', 'cmid-2'];
  return vi.fn(() => ids.shift()!);
}

async function openAndPickDir(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'alpha' }));
}

describe('NewSessionDialog', () => {
  it('open=false 时不渲染', () => {
    render(
      <NewSessionDialog
        open={false}
        browseDirs={makeBrowseDirs()}
        onCreate={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('点击目录 + 输入提示词后创建：cwd、裁剪后的 prompt、两个 UUID、默认无 model', async () => {
    const user = userEvent.setup();
    const browseDirs = makeBrowseDirs();
    const generateId = makeIdSequence();
    const onCreate = vi.fn<(input: CreateSessionInput) => void>();
    const onClose = vi.fn();

    render(
      <NewSessionDialog
        open
        browseDirs={browseDirs}
        generateId={generateId}
        onCreate={onCreate}
        onClose={onClose}
      />,
    );

    await openAndPickDir(user);
    await user.type(screen.getByLabelText('首条消息'), '  你好，世界  ');

    const createButton = screen.getByRole('button', { name: '创建会话' });
    expect(createButton).toHaveProperty('disabled', false);
    await user.click(createButton);

    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(onCreate).toHaveBeenCalledWith({
      sessionId: 'sid-1',
      clientMessageId: 'cmid-1',
      cwd: 'C:/work/alpha',
      prompt: '你好，世界',
      permissionMode: 'default',
    });
    const input = onCreate.mock.calls[0]![0];
    expect(input).not.toHaveProperty('model');
    expect(generateId).toHaveBeenCalledTimes(2);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('选择模型后随创建带上 model', async () => {
    const user = userEvent.setup();
    const onCreate = vi.fn<(input: CreateSessionInput) => void>();

    render(
      <NewSessionDialog
        open
        browseDirs={makeBrowseDirs()}
        generateId={makeIdSequence()}
        onCreate={onCreate}
        onClose={vi.fn()}
      />,
    );

    await openAndPickDir(user);
    await user.type(screen.getByLabelText('首条消息'), '用 opus 跑');
    await user.selectOptions(screen.getByLabelText('模型'), 'opus');
    await user.click(screen.getByRole('button', { name: '创建会话' }));

    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'opus', cwd: 'C:/work/alpha' }),
    );
  });

  it('「其他模型」自由文本优先于下拉选择', async () => {
    const user = userEvent.setup();
    const onCreate = vi.fn<(input: CreateSessionInput) => void>();

    render(
      <NewSessionDialog
        open
        browseDirs={makeBrowseDirs()}
        generateId={makeIdSequence()}
        onCreate={onCreate}
        onClose={vi.fn()}
      />,
    );

    await openAndPickDir(user);
    await user.type(screen.getByLabelText('首条消息'), '自定义模型');
    await user.type(screen.getByLabelText('其他模型'), 'gpt-6');
    await user.click(screen.getByRole('button', { name: '创建会话' }));

    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ model: 'gpt-6' }));
  });

  it('bypassPermissions 需勾选确认后才能创建', async () => {
    const user = userEvent.setup();
    const onCreate = vi.fn<(input: CreateSessionInput) => void>();

    render(
      <NewSessionDialog
        open
        browseDirs={makeBrowseDirs()}
        generateId={makeIdSequence()}
        onCreate={onCreate}
        onClose={vi.fn()}
      />,
    );

    await openAndPickDir(user);
    await user.type(screen.getByLabelText('首条消息'), '跳过权限试试');

    const createButton = screen.getByRole('button', { name: '创建会话' });
    expect(createButton).toHaveProperty('disabled', false);

    await user.selectOptions(screen.getByLabelText('权限模式'), 'bypassPermissions');
    expect(createButton).toHaveProperty('disabled', true);
    expect(screen.getByRole('alert')).toBeTruthy(); // 红色警告可见

    await user.click(screen.getByLabelText('我明白风险，仅本会话生效'));
    expect(createButton).toHaveProperty('disabled', false);
    await user.click(createButton);

    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({ permissionMode: 'bypassPermissions' }),
    );
  });

  it('未选择目录或提示词为空时创建按钮禁用', async () => {
    const user = userEvent.setup();
    render(
      <NewSessionDialog
        open
        browseDirs={makeBrowseDirs()}
        generateId={makeIdSequence()}
        onCreate={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const createButton = screen.getByRole('button', { name: '创建会话' });
    expect(createButton).toHaveProperty('disabled', true);

    await openAndPickDir(user);
    expect(createButton).toHaveProperty('disabled', true); // 有目录、无提示词

    await user.type(screen.getByLabelText('首条消息'), '   ');
    expect(createButton).toHaveProperty('disabled', true); // 仅空白提示词
  });

  it('取消按钮触发 onClose', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <NewSessionDialog
        open
        browseDirs={makeBrowseDirs()}
        generateId={makeIdSequence()}
        onCreate={vi.fn()}
        onClose={onClose}
      />,
    );

    await screen.findByRole('button', { name: 'alpha' });
    await user.click(screen.getByRole('button', { name: '取消' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('目录加载失败时内联显示中文错误而不是抛出', async () => {
    const user = userEvent.setup();
    const browseDirs = vi.fn(async (): Promise<DirsResponse> => {
      throw new Error('boom');
    });
    render(
      <NewSessionDialog
        open
        browseDirs={browseDirs}
        generateId={makeIdSequence()}
        onCreate={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('目录');
    // 错误后仍可操作：路径输入与前往按钮存在
    expect(screen.getByLabelText('目录路径')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '前往' }));
    expect(screen.getByRole('alert')).toBeTruthy();
  });
});
