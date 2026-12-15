import { useState, type CSSProperties } from 'react';
import { PERMISSION_MODES } from '../../../shared/types';
import type { PermissionMode, SessionStatus, SessionSummary } from '../../../shared/types';

export interface SessionHeaderProps {
  session: SessionSummary;
  onSetModel(model: string | null): void;
  onSetPermissionMode(mode: PermissionMode): void;
  onReleaseForHandoff(): void; // sends release_session when a runtime is active
}

const MODEL_OPTIONS = ['', 'fable', 'opus', 'sonnet', 'haiku'] as const;

const MODEL_LABEL: Record<string, string> = {
  '': 'CLI 默认',
};

const PERMISSION_LABEL: Record<PermissionMode, string> = {
  default: '每次询问（默认）',
  acceptEdits: '自动接受文件编辑、其他仍询问',
  plan: '计划模式',
  auto: '自动模式（尽量不打扰）',
  dontAsk: '不询问、直接拒绝本会询问的操作',
  bypassPermissions: '跳过全部权限检查（红色警告）',
};

const STATUS_LABEL: Record<SessionStatus, string> = {
  running: '运行中',
  waiting_permission: '等待审批',
  idle: '空闲',
  error: '出错',
  external: '外部',
};

const STATUS_COLOR: Record<SessionStatus, string> = {
  running: 'var(--ok)',
  waiting_permission: 'var(--warn)',
  idle: 'var(--muted)',
  error: 'var(--err)',
  external: 'var(--muted)',
};

const SOURCE_LABEL: Record<string, string> = {
  web: '网页',
  external: '外部',
  internal: '内部',
};

const fieldStyle: CSSProperties = {
  background: 'var(--bg)',
  color: 'var(--text)',
  border: '1px solid var(--line)',
  borderRadius: 4,
  padding: '3px 6px',
  fontSize: 12,
  fontFamily: 'inherit',
};

const buttonStyle: CSSProperties = {
  borderRadius: 4,
  padding: '3px 10px',
  fontSize: 12,
  cursor: 'pointer',
  border: '1px solid var(--line)',
};

function statusDotClass(status: SessionStatus): string {
  if (status === 'running') {
    return 'status-dot is-running';
  }
  if (status === 'waiting_permission') {
    return 'status-dot is-waiting';
  }
  if (status === 'error') {
    return 'status-dot is-error';
  }
  if (status === 'external') {
    return 'status-dot';
  }
  return 'status-dot is-idle';
}

/** 会话头：状态、模型/权限选择、会话 ID 复制与终端交接。 */
export default function SessionHeader({
  session,
  onSetModel,
  onSetPermissionMode,
  onReleaseForHandoff,
}: SessionHeaderProps) {
  const [bypassDialogOpen, setBypassDialogOpen] = useState(false);
  const [bypassAck, setBypassAck] = useState(false);
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [handoffBlocked, setHandoffBlocked] = useState(false);
  const [customModel, setCustomModel] = useState('');

  const busy = session.status === 'running' || session.status === 'waiting_permission';
  const isBypass = session.permissionMode === 'bypassPermissions';
  const modelInList =
    session.model === undefined || (MODEL_OPTIONS as readonly string[]).includes(session.model);
  const derivedCustom = session.model !== undefined && !modelInList ? session.model : '';
  const shownCustom = customModel.length > 0 ? customModel : derivedCustom;
  const modeValue = session.permissionMode ?? '';

  const commitCustomModel = (): void => {
    const trimmed = customModel.trim();
    if (trimmed.length > 0) {
      onSetModel(trimmed);
    } else if (derivedCustom.length > 0) {
      onSetModel(null);
    }
    setCustomModel('');
  };

  const handleModeChange = (value: string): void => {
    if (value === '' || value === modeValue) {
      return;
    }
    const mode = value as PermissionMode;
    if (mode === 'bypassPermissions') {
      if (!session.runtimeActive) {
        return; // 无运行时不允许开启 bypass。
      }
      setBypassAck(false);
      setBypassDialogOpen(true);
      return;
    }
    onSetPermissionMode(mode);
  };

  const confirmBypass = (): void => {
    if (!bypassAck) {
      return;
    }
    setBypassDialogOpen(false);
    setBypassAck(false);
    onSetPermissionMode('bypassPermissions');
  };

  const openHandoff = (): void => {
    if (busy) {
      setHandoffBlocked(true);
      return;
    }
    setHandoffBlocked(false);
    setHandoffOpen(true);
  };

  const copySessionId = (): void => {
    void navigator.clipboard?.writeText(session.sessionId);
  };

  const copyCommand = (): void => {
    void navigator.clipboard?.writeText(`claude --resume ${session.sessionId}`);
  };

  const handoffCommand = `claude --resume ${session.sessionId}`;

  return (
    <header
      className="pane-head"
      style={{ flexWrap: 'wrap', rowGap: 6, alignItems: 'center', padding: '8px 12px' }}
    >
      <div
        className="flex min-w-0 flex-1 flex-wrap items-center gap-2"
        style={{ fontSize: 13 }}
      >
        <span
          aria-hidden="true"
          className={
            session.status === 'external'
              ? 'status-dot'
              : statusDotClass(session.status)
          }
          style={
            session.status === 'external'
              ? { background: 'transparent', border: '1.5px solid var(--muted)' }
              : undefined
          }
        />
        <span className="truncate font-medium" style={{ color: 'var(--text)' }}>
          {session.title}
        </span>
        <span
          style={{
            flex: 'none',
            fontSize: 11,
            padding: '0 6px',
            lineHeight: '16px',
            borderRadius: 3,
            border: '1px solid var(--line-strong)',
            color: 'var(--muted)',
          }}
        >
          {SOURCE_LABEL[session.source] ?? session.source}
        </span>
        <span style={{ flex: 'none', fontSize: 12, color: STATUS_COLOR[session.status] }}>
          {STATUS_LABEL[session.status]}
        </span>
        {session.cwd !== undefined && (
          <span
            className="truncate"
            style={{ fontFamily: 'var(--mono)', fontSize: 11.5, color: 'var(--faint)' }}
            title={session.cwd}
          >
            {session.cwd}
          </span>
        )}
        <span
          className="truncate"
          style={{ fontFamily: 'var(--mono)', fontSize: 11.5, color: 'var(--faint)' }}
          title={session.sessionId}
        >
          {session.sessionId}
        </span>
        <button
          type="button"
          aria-label="复制会话 ID"
          onClick={copySessionId}
          className="rounded"
          style={{ ...buttonStyle, background: 'transparent', color: 'var(--muted)' }}
        >
          复制
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2" style={{ fontSize: 12 }}>
        <label htmlFor="lcw-model" style={{ color: 'var(--muted)' }}>
          模型
        </label>
        <select
          id="lcw-model"
          value={modelInList ? (session.model ?? '') : ''}
          onChange={(event) => {
            const value = event.target.value;
            if (value === '') {
              if (derivedCustom.length > 0) {
                onSetModel(null);
              }
              setCustomModel('');
              return;
            }
            setCustomModel('');
            onSetModel(value);
          }}
          style={fieldStyle}
        >
          {MODEL_OPTIONS.map((value) => (
            <option key={value} value={value}>
              {MODEL_LABEL[value] ?? value}
            </option>
          ))}
        </select>
        <input
          aria-label="自定义模型"
          value={shownCustom}
          placeholder="自定义模型"
          onChange={(event) => setCustomModel(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              commitCustomModel();
            }
          }}
          onBlur={commitCustomModel}
          style={{ ...fieldStyle, width: 96 }}
        />

        <label htmlFor="lcw-mode" style={{ color: 'var(--muted)' }}>
          权限模式
        </label>
        <select
          id="lcw-mode"
          value={modeValue}
          onChange={(event) => handleModeChange(event.target.value)}
          style={fieldStyle}
        >
          <option value="">未选择（首次发送按默认询问）</option>
          {PERMISSION_MODES.map((value) => (
            <option key={value} value={value} disabled={value === 'bypassPermissions' && !session.runtimeActive}>
              {value}：{PERMISSION_LABEL[value]}
            </option>
          ))}
        </select>
        {!session.runtimeActive && (
          <span style={{ fontSize: 11, color: 'var(--faint)' }}>
            发送一条消息后可在运行时中开启 bypass
          </span>
        )}

        <button
          type="button"
          onClick={openHandoff}
          className="rounded"
          style={{
            ...buttonStyle,
            background: 'var(--raised)',
            color: 'var(--text-dim)',
            borderColor: 'var(--line-strong)',
          }}
        >
          在终端恢复
        </button>
      </div>

      {handoffBlocked && busy && (
        <div
          role="status"
          style={{
            flexBasis: '100%',
            fontSize: 12,
            color: 'var(--warn)',
            borderTop: '1px solid var(--line)',
            paddingTop: 4,
          }}
        >
          先打断或处理审批后再交接
        </div>
      )}

      {isBypass && (
        <div
          role="alert"
          style={{
            flexBasis: '100%',
            fontSize: 12,
            color: 'var(--err)',
            background: 'rgba(224, 108, 117, 0.10)',
            border: '1px solid var(--err)',
            borderRadius: 4,
            padding: '4px 8px',
          }}
        >
          警告：bypassPermissions 已开启——全部权限检查已被跳过。
        </div>
      )}

      {bypassDialogOpen && (
        <div
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              setBypassDialogOpen(false);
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
            aria-labelledby="bypass-dialog-title"
            onMouseDown={(event) => event.stopPropagation()}
            style={{
              width: 'min(460px, 100%)',
              background: 'var(--panel)',
              border: '1px solid var(--err)',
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
                id="bypass-dialog-title"
                style={{ margin: 0, fontSize: 14, fontWeight: 600, color: 'var(--err)' }}
              >
                开启 bypassPermissions
              </h2>
            </header>
            <div
              style={{
                padding: '12px 14px',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                fontSize: 13,
                color: 'var(--text)',
              }}
            >
              <p style={{ margin: 0 }}>
                警告：跳过全部权限检查后，Claude 可在此目录执行任何操作，无需逐项确认。
              </p>
              <label className="flex items-center gap-1.5" style={{ cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={bypassAck}
                  onChange={(event) => setBypassAck(event.target.checked)}
                />
                我明白这会跳过全部权限检查
              </label>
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
                onClick={() => setBypassDialogOpen(false)}
                style={{ ...buttonStyle, background: 'transparent', color: 'var(--muted)' }}
              >
                取消
              </button>
              <button
                type="button"
                onClick={confirmBypass}
                disabled={!bypassAck}
                style={{
                  ...buttonStyle,
                  background: bypassAck ? 'rgba(224, 108, 117, 0.16)' : 'var(--raised)',
                  borderColor: bypassAck ? 'var(--err)' : 'var(--line)',
                  color: bypassAck ? 'var(--err)' : 'var(--faint)',
                  cursor: bypassAck ? 'pointer' : 'default',
                }}
              >
                确认开启
              </button>
            </footer>
          </div>
        </div>
      )}

      {handoffOpen && (
        <div
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              setHandoffOpen(false);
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
            aria-labelledby="handoff-dialog-title"
            onMouseDown={(event) => event.stopPropagation()}
            style={{
              width: 'min(520px, 100%)',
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
              <h2 id="handoff-dialog-title" style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>
                在终端恢复
              </h2>
            </header>
            <div
              style={{
                padding: '12px 14px',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
                fontSize: 13,
                color: 'var(--text)',
              }}
            >
              <p style={{ margin: 0, color: 'var(--warn)' }}>
                警告：网页与终端同时写入同一会话可能互相覆盖，导致消息丢失。建议先停止一端再继续。
              </p>
              {session.runtimeActive ? (
                <>
                  <p style={{ margin: 0, color: 'var(--muted)' }}>
                    该会话的运行时仍在运行；先释放运行时，才能在终端恢复。
                  </p>
                  <div>
                    <button
                      type="button"
                      onClick={onReleaseForHandoff}
                      style={{
                        ...buttonStyle,
                        background: 'var(--accent-soft)',
                        borderColor: 'var(--line-strong)',
                        color: 'var(--accent)',
                      }}
                    >
                      释放并交接
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div
                    className="flex items-center gap-2"
                    style={{
                      background: 'var(--bg)',
                      border: '1px solid var(--line)',
                      borderRadius: 4,
                      padding: '6px 10px',
                    }}
                  >
                    <code
                      className="min-w-0 flex-1"
                      style={{ fontSize: 12.5, color: 'var(--text)', wordBreak: 'break-all' }}
                    >
                      {handoffCommand}
                    </code>
                    <button
                      type="button"
                      onClick={copyCommand}
                      style={{
                        ...buttonStyle,
                        flex: 'none',
                        background: 'transparent',
                        color: 'var(--accent)',
                        borderColor: 'var(--line-strong)',
                      }}
                    >
                      复制命令
                    </button>
                  </div>
                  <p style={{ margin: 0, fontSize: 12, color: 'var(--faint)' }}>
                    在终端执行上述命令接管该会话；继续在网页操作前请先关闭终端侧。
                  </p>
                </>
              )}
            </div>
            <footer
              className="flex justify-end"
              style={{
                padding: '10px 14px',
                background: 'var(--raised)',
                borderTop: '1px solid var(--line)',
              }}
            >
              <button
                type="button"
                onClick={() => setHandoffOpen(false)}
                style={{ ...buttonStyle, background: 'transparent', color: 'var(--muted)' }}
              >
                关闭
              </button>
            </footer>
          </div>
        </div>
      )}
    </header>
  );
}
