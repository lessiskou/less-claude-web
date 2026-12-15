import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PermissionRequest, QuestionRequest } from '../../../shared/types';
import { shouldNotify, usePermissionNotifications } from './useNotifications';

type HookInput = Parameters<typeof usePermissionNotifications>[0];

class FakeNotification {
  static permission: NotificationPermission = 'granted';
  static requestPermission = vi.fn<() => Promise<NotificationPermission>>();
  static instances: FakeNotification[] = [];

  readonly title: string;
  readonly options: NotificationOptions | undefined;
  onclick: (() => void) | null = null;
  closed = false;

  constructor(title: string, options?: NotificationOptions) {
    this.title = title;
    this.options = options;
    FakeNotification.instances.push(this);
  }

  close(): void {
    this.closed = true;
  }
}

function permissionRequest(overrides: Partial<PermissionRequest> = {}): PermissionRequest {
  return {
    requestId: 'req-1',
    sessionId: 's1',
    toolUseId: 'tu-1',
    toolName: 'Bash',
    canAllowForSession: false,
    detail: { kind: 'bash', command: 'npm test' },
    createdAt: 1_700_000_000_000,
    ...overrides,
  };
}

function questionRequest(overrides: Partial<QuestionRequest> = {}): QuestionRequest {
  return {
    requestId: 'question-1',
    sessionId: 's1',
    toolUseId: 'tu-2',
    createdAt: 1_700_000_000_000,
    questions: [
      {
        question: '继续吗？',
        header: '确认',
        options: [
          { label: '继续', description: '继续执行' },
          { label: '停止', description: '停止执行' },
        ],
        multiSelect: false,
      },
    ],
    ...overrides,
  };
}

function makeInput(overrides: Partial<HookInput> = {}): HookInput {
  return {
    permissions: [],
    questions: [],
    selectedSessionId: null,
    titleOf: (sessionId: string) => (sessionId === 's1' ? '会话 s1' : sessionId),
    onSelectSession: vi.fn<(sessionId: string) => void>(),
    ...overrides,
  };
}

function hideDocument(hidden: boolean): void {
  Object.defineProperty(document, 'hidden', {
    configurable: true,
    get: () => hidden,
  });
}

afterEach(() => {
  Reflect.deleteProperty(document, 'hidden');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  FakeNotification.instances.length = 0;
  FakeNotification.permission = 'granted';
  FakeNotification.requestPermission.mockReset();
  document.title = '';
});

describe('shouldNotify（纯函数）', () => {
  it('窗口隐藏 + 已授权 + 未通知 → true', () => {
    expect(shouldNotify(true, 'granted', false)).toBe(true);
  });

  it('窗口可见 → false', () => {
    expect(shouldNotify(false, 'granted', false)).toBe(false);
  });

  it('权限被拒绝 → false', () => {
    expect(shouldNotify(true, 'denied', false)).toBe(false);
  });

  it('该请求已通知过 → false', () => {
    expect(shouldNotify(true, 'granted', true)).toBe(false);
  });
});

describe('usePermissionNotifications', () => {
  it('隐藏 + 已授权：每个 requestId 只发一条通知，body 含会话标题与工具名', () => {
    vi.stubGlobal('Notification', FakeNotification);
    FakeNotification.permission = 'granted';
    hideDocument(true);
    const input = makeInput({
      permissions: [permissionRequest()],
      selectedSessionId: 's1',
    });

    const { rerender } = renderHook(
      (props: HookInput) => usePermissionNotifications(props),
      { initialProps: input },
    );

    expect(FakeNotification.instances).toHaveLength(1);
    const notification = FakeNotification.instances[0]!;
    expect(notification.title).toBe('等待审批');
    expect(notification.options?.body).toContain('会话 s1');
    expect(notification.options?.body).toContain('Bash');
    expect(notification.options?.tag).toBe('req-1');

    // 同一 requestId 再次渲染（新数组触发 effect 重跑）不应重复通知。
    rerender({ ...input, permissions: [permissionRequest()] });
    expect(FakeNotification.instances).toHaveLength(1);
  });

  it('权限请求与提问各发一条通知', () => {
    vi.stubGlobal('Notification', FakeNotification);
    FakeNotification.permission = 'granted';
    hideDocument(true);

    renderHook((props: HookInput) => usePermissionNotifications(props), {
      initialProps: makeInput({
        permissions: [
          permissionRequest({ requestId: 'p1' }),
          permissionRequest({ requestId: 'p2', toolName: 'Edit' }),
        ],
        questions: [questionRequest()],
        selectedSessionId: 's1',
      }),
    });

    expect(FakeNotification.instances).toHaveLength(3);
    const questionNotification = FakeNotification.instances[2]!;
    expect(questionNotification.title).toBe('需要回答');
    expect(questionNotification.options?.body).toContain('确认');
  });

  it('窗口可见时不发通知', () => {
    vi.stubGlobal('Notification', FakeNotification);
    FakeNotification.permission = 'granted';
    hideDocument(false);

    renderHook((props: HookInput) => usePermissionNotifications(props), {
      initialProps: makeInput({ permissions: [permissionRequest()], selectedSessionId: 's1' }),
    });

    expect(FakeNotification.instances).toHaveLength(0);
  });

  it('权限被拒绝时不发通知', () => {
    vi.stubGlobal('Notification', FakeNotification);
    FakeNotification.permission = 'denied';
    hideDocument(true);

    renderHook((props: HookInput) => usePermissionNotifications(props), {
      initialProps: makeInput({ permissions: [permissionRequest()], selectedSessionId: 's1' }),
    });

    expect(FakeNotification.instances).toHaveLength(0);
  });

  it('点击通知：聚焦窗口、选中对应会话并关闭通知', () => {
    vi.stubGlobal('Notification', FakeNotification);
    FakeNotification.permission = 'granted';
    hideDocument(true);
    const focusSpy = vi.spyOn(window, 'focus').mockImplementation(() => undefined);
    const onSelectSession = vi.fn<(sessionId: string) => void>();

    renderHook((props: HookInput) => usePermissionNotifications(props), {
      initialProps: makeInput({
        permissions: [permissionRequest()],
        selectedSessionId: 's1',
        onSelectSession,
      }),
    });

    const notification = FakeNotification.instances[0]!;
    act(() => {
      notification.onclick?.();
    });

    expect(focusSpy).toHaveBeenCalledTimes(1);
    expect(onSelectSession).toHaveBeenCalledWith('s1');
    expect(notification.closed).toBe(true);
  });

  it('待审批数量写入标题，归零后恢复挂载时的标题（标题只捕获一次）', () => {
    document.title = 'Claude Code 驾驶舱';
    const { rerender } = renderHook(
      (props: HookInput) => usePermissionNotifications(props),
      {
        initialProps: makeInput({
          permissions: [permissionRequest()],
          selectedSessionId: 's1',
        }),
      },
    );

    expect(document.title).toBe('(1 待审批) Claude Code 驾驶舱');

    rerender(
      makeInput({
        permissions: [permissionRequest({ requestId: 'p2' })],
        questions: [questionRequest()],
        selectedSessionId: 's1',
      }),
    );
    expect(document.title).toBe('(2 待审批) Claude Code 驾驶舱');

    // 待审批期间标题被外部改动，归零后仍回到挂载时捕获的原始标题。
    document.title = '外部改动';
    rerender(makeInput({ selectedSessionId: null }));
    expect(document.title).toBe('Claude Code 驾驶舱');
  });
});
