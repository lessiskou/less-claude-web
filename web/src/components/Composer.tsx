import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import type { SessionSummary } from '../../../shared/types';

export interface ComposerProps {
  session: SessionSummary | null;
  disabled: boolean;
  queuedCount: number;
  externalConfirmed: boolean;
  generateId?: () => string; // defaults crypto.randomUUID; injected in tests
  onSend(text: string, clientMessageId: string): void;
  onInterrupt(): void;
  onExternalConfirm(): void; // marks the external session warning as accepted
}

function defaultGenerateId(): string {
  return crypto.randomUUID();
}

const TEXTAREA_STYLE: CSSProperties = {
  background: 'var(--bg)',
  color: 'var(--text)',
  border: '1px solid var(--line)',
  borderRadius: 4,
  padding: '6px 8px',
  fontSize: 13,
  lineHeight: 1.55,
  fontFamily: 'inherit',
  resize: 'none',
  minHeight: 34,
  maxHeight: 180,
};

const buttonBase: CSSProperties = {
  borderRadius: 4,
  padding: '6px 12px',
  fontSize: 13,
  cursor: 'pointer',
  border: '1px solid var(--line)',
};

/** 输入区：排队状态、打断、错误恢复与外部会话首条警告。 */
export default function Composer({
  session,
  disabled,
  queuedCount,
  externalConfirmed,
  generateId = defaultGenerateId,
  onSend,
  onInterrupt,
  onExternalConfirm,
}: ComposerProps) {
  const [text, setText] = useState('');
  const [warningOpen, setWarningOpen] = useState(false);
  const pendingTextRef = useRef<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const status = session?.status;
  const busy = status === 'running' || status === 'waiting_permission';
  const isError = status === 'error';
  const needsExternalConfirm =
    session !== null && session.source === 'external' && !externalConfirmed;
  const canType = !disabled && session !== null;

  // 文本变化时自动增高（上限 180px）。
  useEffect(() => {
    const element = textareaRef.current;
    if (element === null) {
      return;
    }
    element.style.height = 'auto';
    const next = Math.min(element.scrollHeight, 180);
    element.style.height = `${Math.max(next, 34)}px`;
  }, [text]);

  const sendDraft = (draft: string): void => {
    const trimmed = draft.trim();
    if (trimmed.length === 0 || session === null || disabled) {
      return;
    }
    if (needsExternalConfirm) {
      pendingTextRef.current = trimmed;
      setWarningOpen(true);
      return;
    }
    setText('');
    onSend(trimmed, generateId());
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key !== 'Enter' || event.shiftKey) {
      return;
    }
    // 中文等输入法组字中的 Enter 用于上屏，不发送。
    if (event.nativeEvent.isComposing) {
      return;
    }
    if (warningOpen) {
      event.preventDefault();
      return;
    }
    event.preventDefault();
    sendDraft(event.currentTarget.value);
  };

  const handleRecover = (): void => {
    const element = textareaRef.current;
    if (element !== null) {
      element.focus();
    }
    // 不自动发送：新消息会以 resume 重建运行时，由用户自己决定内容。
  };

  const handleConfirmExternal = (): void => {
    const draft = pendingTextRef.current;
    pendingTextRef.current = null;
    setWarningOpen(false);
    onExternalConfirm();
    if (draft !== null && draft.trim().length > 0) {
      setText('');
      onSend(draft.trim(), generateId());
    }
  };

  const handleCancelExternal = (): void => {
    pendingTextRef.current = null;
    setWarningOpen(false);
  };

  const sendDisabled = disabled || session === null || text.trim().length === 0;

  return (
    <>
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          width: '100%',
        }}
      >
        {isError && (
          <div
            role="alert"
            style={{
              border: '1px solid var(--err)',
              background: 'rgba(224, 108, 117, 0.10)',
              borderRadius: 4,
              padding: '6px 10px',
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              fontSize: 12,
              color: 'var(--err)',
            }}
          >
            <span className="min-w-0 flex-1">
              会话出错。输入新消息将以 resume 重建运行时并恢复会话。
            </span>
            <button
              type="button"
              onClick={handleRecover}
              style={{
                ...buttonBase,
                flex: 'none',
                background: 'transparent',
                borderColor: 'var(--err)',
                color: 'var(--err)',
              }}
            >
              恢复会话
            </button>
          </div>
        )}

        {busy && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              fontSize: 11.5,
              color: 'var(--warn)',
            }}
          >
            <span>当前回合结束后发送</span>
            {queuedCount > 0 && (
              <span style={{ color: 'var(--faint)' }}>已排队 {queuedCount} 条</span>
            )}
          </div>
        )}

        <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8 }}>
          <textarea
            ref={textareaRef}
            rows={1}
            value={text}
            disabled={!canType}
            aria-label="消息输入框"
            placeholder={
              session === null
                ? '选择一个会话后输入消息'
                : '输入消息，Enter 发送，Shift+Enter 换行'
            }
            onChange={(event) => setText(event.target.value)}
            onKeyDown={handleKeyDown}
            style={{
              ...TEXTAREA_STYLE,
              flex: 1,
              minHeight: 34,
              color: canType ? 'var(--text)' : 'var(--faint)',
            }}
          />
          <button
            type="button"
            disabled={sendDisabled}
            onClick={() => sendDraft(text)}
            style={{
              ...buttonBase,
              flex: 'none',
              background: busy ? 'var(--raised)' : 'var(--accent-soft)',
              borderColor: busy ? 'var(--line-strong)' : 'var(--line-strong)',
              color: busy ? 'var(--warn)' : sendDisabled ? 'var(--faint)' : 'var(--accent)',
              cursor: sendDisabled ? 'default' : 'pointer',
            }}
          >
            {busy ? '已排队' : '发送'}
          </button>
          {busy && (
            <button
              type="button"
              onClick={onInterrupt}
              style={{
                ...buttonBase,
                flex: 'none',
                background: 'transparent',
                color: 'var(--muted)',
              }}
            >
              打断
            </button>
          )}
        </div>
      </div>

      {warningOpen && (
        <div
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              handleCancelExternal();
            }
          }}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 40,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
            background: 'rgba(4, 7, 12, 0.66)',
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="external-warning-title"
            onMouseDown={(event) => event.stopPropagation()}
            style={{
              width: 'min(460px, 100%)',
              background: 'var(--panel)',
              border: '1px solid var(--line-strong)',
              borderRadius: 6,
              overflow: 'hidden',
            }}
          >
            <header
              style={{
                padding: '10px 14px',
                background: 'var(--raised)',
                borderBottom: '1px solid var(--line)',
              }}
            >
              <h2
                id="external-warning-title"
                style={{ margin: 0, fontSize: 14, fontWeight: 600, color: 'var(--warn)' }}
              >
                外部会话警告
              </h2>
            </header>
            <div style={{ padding: '12px 14px', fontSize: 13, color: 'var(--text)' }}>
              该会话可能仍在终端运行，同时续写可能导致记录丢消息。
            </div>
            <footer
              className="flex justify-end gap-2"
              style={{
                padding: '10px 14px',
                background: 'var(--raised)',
                borderTop: '1px solid var(--line)',
              }}
            >
              <button
                type="button"
                onClick={handleCancelExternal}
                style={{
                  ...buttonBase,
                  background: 'transparent',
                  color: 'var(--muted)',
                }}
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleConfirmExternal}
                style={{
                  ...buttonBase,
                  background: 'var(--accent-soft)',
                  borderColor: 'var(--line-strong)',
                  color: 'var(--accent)',
                }}
              >
                确认发送
              </button>
            </footer>
          </div>
        </div>
      )}
    </>
  );
}
