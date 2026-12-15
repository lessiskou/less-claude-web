import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  AssistantBlock,
  AssistantItem,
  ChatItem,
  ToolResultItem,
} from '../../../shared/types';
import MessageList from './MessageList';

function assistant(id: string, blocks: AssistantBlock[]): AssistantItem {
  return { kind: 'assistant', id, blocks };
}

function toolResult(id: string, toolUseId: string, content: string): ToolResultItem {
  return { kind: 'tool_result', id, toolUseId, content, isError: false, truncated: false };
}

const baseProps = {
  sessionId: 's1',
  streaming: null,
  loadingEarlier: false,
  hasMore: false,
  onLoadEarlier: vi.fn(),
};

describe('MessageList', () => {
  it('渲染助手 markdown（粗体）与链接新标签打开', () => {
    const items: ChatItem[] = [
      assistant('a1', [
        { type: 'text', text: '这是 **粗体** 文本与 [文档](https://example.com/docs)。' },
      ]),
    ];
    const { container } = render(<MessageList {...baseProps} items={items} />);

    const strong = container.querySelector('strong');
    expect(strong).not.toBeNull();
    expect(strong?.textContent).toContain('粗体');

    const link = container.querySelector('a');
    expect(link).not.toBeNull();
    expect(link?.getAttribute('href')).toBe('https://example.com/docs');
    expect(link?.getAttribute('target')).toBe('_blank');
    expect(link?.getAttribute('rel')).toContain('noopener');
    expect(link?.getAttribute('rel')).toContain('noreferrer');
  });

  it('思考内容默认折叠，点击摘要后可见', async () => {
    const user = userEvent.setup();
    const items: ChatItem[] = [
      assistant('a1', [
        { type: 'thinking', text: '先分析目录结构再决定命令' },
        { type: 'text', text: '完成' },
      ]),
    ];
    render(<MessageList {...baseProps} items={items} />);

    const details = screen.getByText('先分析目录结构再决定命令').closest('details');
    expect(details).not.toBeNull();
    expect((details as HTMLDetailsElement).open).toBe(false);

    await user.click(screen.getByText(/思考/));
    expect((details as HTMLDetailsElement).open).toBe(true);
  });

  it('工具卡与结果配对：头部显示命令，展开后出现结果', async () => {
    const user = userEvent.setup();
    const items: ChatItem[] = [
      assistant('a1', [
        { type: 'tool_use', toolUseId: 't1', name: 'Bash', input: { command: 'ls -la' } },
      ]),
      toolResult('r1', 't1', 'total 2\npackage.json'),
    ];
    render(<MessageList {...baseProps} items={items} />);

    // 头部一行摘要：命令可见。
    expect(screen.getByText(/ls -la/)).toBeTruthy();
    // 结果默认收起。
    expect(screen.queryByText(/total 2/)).toBeNull();

    await user.click(screen.getByRole('button', { name: /详情|展开|收起/ }));
    expect(screen.getByText(/total 2/)).toBeTruthy();
  });

  it('未配对的工具结果显示为独立小卡', () => {
    const items: ChatItem[] = [toolResult('r2', 'missing-use', '孤立的工具结果')];
    render(<MessageList {...baseProps} items={items} />);

    expect(screen.getByText('工具结果')).toBeTruthy();
    expect(screen.getByText(/孤立的工具结果/)).toBeTruthy();
  });

  it('系统错误备注可见', () => {
    const items: ChatItem[] = [
      { kind: 'system', id: 'sys1', text: '运行时崩溃，请重试', level: 'error' },
    ];
    render(<MessageList {...baseProps} items={items} />);

    expect(screen.getByText(/运行时崩溃，请重试/)).toBeTruthy();
  });

  it('回合结果显示耗时 / 费用 / 轮次', () => {
    const items: ChatItem[] = [
      {
        kind: 'turn_result',
        id: 'turn1',
        subtype: 'success',
        durationMs: 1200,
        costUsd: 0.01,
        numTurns: 3,
      },
    ];
    render(<MessageList {...baseProps} items={items} />);

    expect(screen.getByText(/耗时/)).toBeTruthy();
    expect(screen.getByText(/\$0\.0100/)).toBeTruthy();
    expect(screen.getByText(/1\.2s/)).toBeTruthy();
    expect(screen.getByText(/轮次/)).toBeTruthy();
  });

  it('被中断的回合显示“已打断”', () => {
    const items: ChatItem[] = [
      {
        kind: 'turn_result',
        id: 'turn2',
        subtype: 'interrupted',
        durationMs: 500,
        costUsd: 0,
        numTurns: 1,
      },
    ];
    render(<MessageList {...baseProps} items={items} />);

    expect(screen.getByText(/已打断/)).toBeTruthy();
  });

  it('hasMore 时点击“加载更早”回调', async () => {
    const user = userEvent.setup();
    const onLoadEarlier = vi.fn();
    render(
      <MessageList
        {...baseProps}
        items={[]}
        hasMore
        loadingEarlier={false}
        onLoadEarlier={onLoadEarlier}
      />,
    );

    const button = screen.getByRole('button', { name: '加载更早' });
    await user.click(button);
    expect(onLoadEarlier).toHaveBeenCalledTimes(1);
  });

  it('未知/畸形条目不渲染也不抛错', () => {
    const items = [
      { kind: 'mystery', id: 'x1' },
      { kind: 'user', id: 'u1' }, // 缺 text
      null,
      undefined,
      42,
    ] as unknown as ChatItem[];

    expect(() => render(<MessageList {...baseProps} items={items} />)).not.toThrow();
  });

  it('畸形 tool_use（input 为 null/undefined）渲染与展开都不抛错', async () => {
    const user = userEvent.setup();
    const items: ChatItem[] = [
      assistant('a1', [
        { type: 'tool_use', toolUseId: 't1', name: 'Bash', input: null },
        { type: 'tool_use', toolUseId: 't2', name: 'Read', input: undefined },
      ] as unknown as AssistantBlock[]),
    ];

    expect(() => render(<MessageList {...baseProps} items={items} />)).not.toThrow();
    expect(screen.getByText('Bash')).toBeTruthy();
    expect(screen.getByText('Read')).toBeTruthy();

    // 展开输入 JSON（safeJson 走 undefined 分支）同样不抛错。
    await user.click(screen.getAllByRole('button', { name: '展开详情' })[0]!);
    expect(screen.getByText('输入')).toBeTruthy();
  });

  it('切换 sessionId 时回到会话底部（上一会话上翻后不继承滚动位置）', () => {
    const itemsA: ChatItem[] = [
      { kind: 'user', id: 'a1', text: '会话 A 的消息' },
    ];
    const itemsB: ChatItem[] = [
      { kind: 'user', id: 'b1', text: '会话 B 的消息' },
    ];
    const { container, rerender } = render(
      <MessageList {...baseProps} sessionId="session-a" items={itemsA} />,
    );
    const scroller = container.firstElementChild as HTMLElement;
    expect(scroller).not.toBeNull();

    // jsdom 无布局：打桩高度，模拟一个 1000px 高、视口 400px 的滚动容器。
    Object.defineProperty(scroller, 'scrollHeight', { value: 1000, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { value: 400, configurable: true });

    // 用户在会话 A 上翻（距底 500px > 80px）。
    scroller.scrollTop = 100;
    fireEvent.scroll(scroller);
    expect(scroller.scrollTop).toBe(100);

    // 切到会话 B：必须重置为底部，而不是继承 A 的滚动位置。
    rerender(<MessageList {...baseProps} sessionId="session-b" items={itemsB} />);
    expect(scroller.scrollTop).toBe(scroller.scrollHeight);
    expect(scroller.scrollTop).toBe(1000);
  });

  it('渲染流式中的助手块', () => {
    render(
      <MessageList
        {...baseProps}
        items={[]}
        streaming={{
          messageId: 'm1',
          blocks: [
            { type: 'text', text: '流式输出的 **内容**' },
            { type: 'thinking', text: '流式思考' },
          ],
        }}
      />,
    );

    expect(screen.getByText('内容')).toBeTruthy();
    expect(screen.getByText(/流式思考/)).toBeTruthy();
  });
});
