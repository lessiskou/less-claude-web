import type {
  PermissionDecision,
  PermissionRequest,
  QuestionRequest,
} from '../../../shared/types';
import PermissionCard from './PermissionCard';
import QuestionCard from './QuestionCard';

export interface PendingRequestsProps {
  sessionId: string;
  permissions: PermissionRequest[];
  questions: QuestionRequest[];
  onPermission(request: PermissionRequest, decision: PermissionDecision): void;
  onQuestion(request: QuestionRequest, answers: Record<string, string>): void;
}

/**
 * 选中会话的待处理请求栈：权限卡（琥珀）与提问卡（蓝色）压在输入区上方。
 * 请求较多时限高滚动，避免吞掉对话区与输入框。
 */
export default function PendingRequests({
  sessionId,
  permissions,
  questions,
  onPermission,
  onQuestion,
}: PendingRequestsProps) {
  const sessionPermissions = permissions.filter((request) => request.sessionId === sessionId);
  const sessionQuestions = questions.filter((request) => request.sessionId === sessionId);

  if (sessionPermissions.length === 0 && sessionQuestions.length === 0) {
    return null;
  }

  return (
    <section
      aria-label="待审批请求"
      style={{
        flex: 'none',
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        maxHeight: '42vh',
        overflowY: 'auto',
        padding: '10px 16px',
        background: 'var(--panel)',
        borderTop: '1px solid var(--line)',
      }}
    >
      {sessionPermissions.map((request) => (
        <PermissionCard
          key={request.requestId}
          request={request}
          onRespond={(decision) => onPermission(request, decision)}
        />
      ))}
      {sessionQuestions.map((request) => (
        <QuestionCard
          key={request.requestId}
          request={request}
          onSubmit={(answers) => onQuestion(request, answers)}
        />
      ))}
    </section>
  );
}
