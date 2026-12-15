import { useEffect, useRef } from 'react';
import type { PermissionRequest, QuestionRequest } from '../../../shared/types';

export interface PermissionNotificationsInput {
  permissions: PermissionRequest[];
  questions: QuestionRequest[];
  selectedSessionId: string | null;
  titleOf(sessionId: string): string;
  onSelectSession(sessionId: string): void;
}

/** 通知发送条件：窗口隐藏、已授权且该请求尚未通知过。纯函数便于单测。 */
export function shouldNotify(
  documentHidden: boolean,
  permission: NotificationPermission,
  notified: boolean,
): boolean {
  return documentHidden && permission === 'granted' && !notified;
}

function readPermission(): NotificationPermission {
  if (typeof Notification === 'undefined') {
    return 'default';
  }
  return Notification.permission;
}

function readDocumentHidden(): boolean {
  return typeof document !== 'undefined' && document.hidden === true;
}

interface PendingNotification {
  requestId: string;
  sessionId: string;
  title: string;
  label: string;
}

/**
 * 待审批请求的浏览器通知与页面标题计数。
 *
 * - 窗口隐藏且有权限时，每个 requestId 只发一条 Notification（useRef 集合去重），
 *   body 点名会话与工具/问题；点击聚焦窗口并选中该会话。
 * - 有任何待审批时标题为 `(<count> 待审批) Claude Code 驾驶舱`，归零恢复挂载时标题（只捕获一次）。
 * - 绝不自动申请权限：授权入口在侧栏（`Notification.requestPermission()`）。
 */
export function usePermissionNotifications(input: PermissionNotificationsInput): void {
  const notifiedRef = useRef<Set<string>>(new Set());
  const originalTitleRef = useRef<string>(typeof document === 'undefined' ? '' : document.title);
  const latestCallbacksRef = useRef({
    titleOf: input.titleOf,
    onSelectSession: input.onSelectSession,
  });
  latestCallbacksRef.current = {
    titleOf: input.titleOf,
    onSelectSession: input.onSelectSession,
  };

  const pendingPermissions = input.permissions;
  const pendingQuestions = input.questions;
  const total = pendingPermissions.length + pendingQuestions.length;
  // 在渲染期读取权限与可见性，使其成为 effect 依赖：点击授权后即使请求早已挂起，
  // 能重新求值并补发通知。
  const permission = readPermission();
  const documentHidden = readDocumentHidden();

  useEffect(() => {
    document.title = total > 0 ? `(${total} 待审批) Claude Code 驾驶舱` : originalTitleRef.current;
  }, [total]);

  useEffect(() => {
    if (typeof Notification === 'undefined' || permission !== 'granted') {
      return;
    }
    const items: PendingNotification[] = [
      ...pendingPermissions.map((request) => ({
        requestId: request.requestId,
        sessionId: request.sessionId,
        title: '等待审批',
        label: request.toolName,
      })),
      ...pendingQuestions.map((request) => ({
        requestId: request.requestId,
        sessionId: request.sessionId,
        title: '需要回答',
        label: request.questions[0]?.header ?? '提问',
      })),
    ];

    for (const item of items) {
      const alreadyNotified = notifiedRef.current.has(item.requestId);
      if (!shouldNotify(documentHidden, permission, alreadyNotified)) {
        continue;
      }
      const sessionTitle = latestCallbacksRef.current.titleOf(item.sessionId);
      try {
        const notification = new Notification(item.title, {
          body: `${sessionTitle} · ${item.label}`,
          tag: item.requestId,
        });
        notification.onclick = () => {
          try {
            window.focus();
          } catch {
            // 聚焦不可用时忽略，仍切换会话。
          }
          latestCallbacksRef.current.onSelectSession(item.sessionId);
          try {
            notification.close();
          } catch {
            // 关闭不可用时忽略（浏览器会自行处理生命周期）。
          }
        };
        notifiedRef.current.add(item.requestId);
      } catch {
        // 浏览器不支持构造通知时静默降级；不标记，允许后续重试。
      }
    }
  }, [pendingPermissions, pendingQuestions, permission, documentHidden, input.selectedSessionId]);
}
