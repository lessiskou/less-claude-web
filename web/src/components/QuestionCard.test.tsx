import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { QuestionRequest } from '../../../shared/types';
import QuestionCard from './QuestionCard';

const request: QuestionRequest = {
  requestId: 'question-1',
  sessionId: 's1',
  toolUseId: 'tu-1',
  createdAt: 1_700_000_000_000,
  questions: [
    {
      question: '部署到哪个环境？',
      header: '环境',
      options: [
        { label: '预发', description: '预发布环境' },
        { label: '生产', description: '正式环境' },
      ],
      multiSelect: false,
    },
    {
      question: '要运行哪些任务？',
      header: '任务',
      options: [
        { label: '测试', description: '运行单元测试' },
        { label: '构建', description: '打包产物' },
      ],
      multiSelect: true,
    },
  ],
};

function renderCard(onSubmit = vi.fn<(answers: Record<string, string>) => void>()) {
  render(<QuestionCard request={request} onSubmit={onSubmit} />);
  return onSubmit;
}

function submitButton(): HTMLButtonElement {
  return screen.getByRole('button', { name: '提交回答' }) as HTMLButtonElement;
}

function summary() {
  return screen.getByLabelText('回答摘要');
}

describe('QuestionCard', () => {
  it('渲染两道问题、题干、header chip、单选/多选控件与选项说明；提交按钮初始禁用', () => {
    renderCard();

    expect(screen.getByText('部署到哪个环境？')).toBeTruthy();
    expect(screen.getByText('要运行哪些任务？')).toBeTruthy();

    const first = screen.getByLabelText('问题：部署到哪个环境？');
    within(first).getByText('环境');
    within(first).getByText('预发布环境');
    within(first).getByText('正式环境');
    const second = screen.getByLabelText('问题：要运行哪些任务？');
    within(second).getByText('任务');
    within(second).getByText('运行单元测试');

    expect(screen.getByRole('radio', { name: '预发' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: '生产' })).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: '测试' })).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: '构建' })).toBeTruthy();

    expect(submitButton()).toHaveProperty('disabled', true);
    within(summary()).getAllByText('未回答');
  });

  it('两题都回答后提交：多选用「, 」连接，答案按完整题干做键，只触发一次', async () => {
    const user = userEvent.setup();
    const onSubmit = renderCard();

    await user.click(screen.getByRole('radio', { name: '预发' }));
    // 只答了单选：仍不可提交。
    expect(submitButton()).toHaveProperty('disabled', true);
    within(summary()).getByText('预发');

    await user.click(screen.getByRole('checkbox', { name: '测试' }));
    await user.click(screen.getByRole('checkbox', { name: '构建' }));
    expect(submitButton()).toHaveProperty('disabled', false);
    within(summary()).getByText('测试, 构建');

    await user.click(submitButton());

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith({
      '部署到哪个环境？': '预发',
      '要运行哪些任务？': '测试, 构建',
    });
    // 仅一个参数：只发 answers map。
    expect(onSubmit.mock.calls[0]).toHaveLength(1);
    // 提交后按钮禁用，再次点击不会重复触发。
    expect(submitButton()).toHaveProperty('disabled', true);
    await user.click(submitButton());
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('多选取消选择后从答案中移除', async () => {
    const user = userEvent.setup();
    const onSubmit = renderCard();

    await user.click(screen.getByRole('radio', { name: '生产' }));
    await user.click(screen.getByRole('checkbox', { name: '测试' }));
    await user.click(screen.getByRole('checkbox', { name: '构建' }));
    within(summary()).getByText('测试, 构建');

    await user.click(screen.getByRole('checkbox', { name: '构建' }));
    expect(submitButton()).toHaveProperty('disabled', false);
    within(summary()).getByText('测试');

    await user.click(submitButton());
    expect(onSubmit).toHaveBeenCalledWith({
      '部署到哪个环境？': '生产',
      '要运行哪些任务？': '测试',
    });
  });

  it('「其他」文本成为该题答案值', async () => {
    const user = userEvent.setup();
    const onSubmit = renderCard();

    await user.type(screen.getByLabelText('其他：部署到哪个环境？'), '自定义环境');
    within(summary()).getByText('自定义环境');
    expect(submitButton()).toHaveProperty('disabled', true);

    await user.click(screen.getByRole('checkbox', { name: '构建' }));
    expect(submitButton()).toHaveProperty('disabled', false);

    await user.click(submitButton());
    expect(onSubmit).toHaveBeenCalledWith({
      '部署到哪个环境？': '自定义环境',
      '要运行哪些任务？': '构建',
    });
  });

  it('「其他」文本覆盖该题已选项；重新选择选项会清掉「其他」', async () => {
    const user = userEvent.setup();
    const onSubmit = renderCard();

    await user.click(screen.getByRole('radio', { name: '预发' }));
    await user.type(screen.getByLabelText('其他：部署到哪个环境？'), '测试集群');
    within(summary()).getByText('测试集群');
    expect((screen.getByRole('radio', { name: '预发' }) as HTMLInputElement).checked).toBe(false);

    await user.click(screen.getByRole('radio', { name: '生产' }));
    within(summary()).getByText('生产');
    expect(
      (screen.getByLabelText('其他：部署到哪个环境？') as HTMLInputElement).value,
    ).toBe('');

    await user.click(screen.getByRole('checkbox', { name: '测试' }));
    await user.click(submitButton());
    expect(onSubmit).toHaveBeenCalledWith({
      '部署到哪个环境？': '生产',
      '要运行哪些任务？': '测试',
    });
  });
});
