import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { PERMISSION_MODES } from '../../../shared/types';
import type { DirsResponse, DirEntry, PermissionMode } from '../../../shared/types';

export interface CreateSessionInput {
  sessionId: string;
  clientMessageId: string;
  cwd: string;
  prompt: string;
  model?: string;
  permissionMode?: PermissionMode;
}

export interface NewSessionDialogProps {
  open: boolean;
  browseDirs: (path?: string) => Promise<DirsResponse>;
  generateId?: () => string;
  onCreate(input: CreateSessionInput): void;
  onClose(): void;
}

const MODEL_OPTIONS = [
  { value: '', label: 'CLI 默认' },
  { value: 'fable', label: 'fable' },
  { value: 'opus', label: 'opus' },
  { value: 'sonnet', label: 'sonnet' },
  { value: 'haiku', label: 'haiku' },
] as const;

const PERMISSION_LABEL: Record<PermissionMode, string> = {
  default: '每次询问（默认）',
  acceptEdits: '自动接受文件编辑、其他仍询问',
  plan: '计划模式',
  auto: '自动模式（尽量不打扰）',
  dontAsk: '不询问、直接拒绝本会询问的操作',
  bypassPermissions: '跳过全部权限检查（红色警告）',
};

const DIR_ERROR_TEXT = '无法读取目录，请检查路径是否可用。';

function defaultGenerateId(): string {
  return crypto.randomUUID();
}

const fieldStyle: CSSProperties = {
  background: 'var(--bg)',
  color: 'var(--text)',
  border: '1px solid var(--line)',
  borderRadius: 4,
  padding: '5px 8px',
  fontSize: 13,
  fontFamily: 'inherit',
};

const labelBlockStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  fontSize: 12,
  color: 'var(--muted)',
};

const sectionStyle: CSSProperties = {
  padding: '12px 14px',
  borderBottom: '1px solid var(--line)',
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
};

/** 新建会话对话框：目录浏览 + 首条消息 + 模型 + 权限模式。 */
export default function NewSessionDialog({
  open,
  browseDirs,
  generateId = defaultGenerateId,
  onCreate,
  onClose,
}: NewSessionDialogProps) {
  const browseRef = useRef(browseDirs);
  browseRef.current = browseDirs;

  const [path, setPath] = useState('');
  const [pathInput, setPathInput] = useState('');
  const [parent, setParent] = useState<string | null>(null);
  const [entries, setEntries] = useState<DirEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [cwd, setCwd] = useState('');
  const [prompt, setPrompt] = useState('');
  const [modelChoice, setModelChoice] = useState('');
  const [customModel, setCustomModel] = useState('');
  const [mode, setMode] = useState<PermissionMode>('default');
  const [bypassConfirmed, setBypassConfirmed] = useState(false);

  const navigate = async (target: string | undefined, select: boolean): Promise<void> => {
    setError(null);
    try {
      const result = await browseRef.current(target);
      setPath(result.path);
      setPathInput(result.path);
      setParent(result.parent);
      setEntries(result.entries);
      if (select) {
        setCwd(result.path);
      }
    } catch {
      setError(DIR_ERROR_TEXT);
    }
  };

  // 打开时重置表单并载入初始目录（初始路径不作为 cwd，需用户显式选择）。
  useEffect(() => {
    if (!open) {
      return;
    }
    setPath('');
    setPathInput('');
    setParent(null);
    setEntries([]);
    setError(null);
    setCwd('');
    setPrompt('');
    setModelChoice('');
    setCustomModel('');
    setMode('default');
    setBypassConfirmed(false);
    let cancelled = false;
    void (async () => {
      try {
        const result = await browseRef.current(undefined);
        if (cancelled) {
          return;
        }
        setPath(result.path);
        setPathInput(result.path);
        setParent(result.parent);
        setEntries(result.entries);
      } catch {
        if (!cancelled) {
          setError(DIR_ERROR_TEXT);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) {
    return null;
  }

  const dirEntries = entries.filter((entry) => entry.kind === 'dir');
  const custom = customModel.trim();
  const canCreate =
    cwd.length > 0 &&
    prompt.trim().length > 0 &&
    (mode !== 'bypassPermissions' || bypassConfirmed);

  const handleCreate = () => {
    if (!canCreate) {
      return;
    }
    const model = custom.length > 0 ? custom : modelChoice.length > 0 ? modelChoice : undefined;
    const input: CreateSessionInput = {
      sessionId: generateId(),
      clientMessageId: generateId(),
      cwd,
      prompt: prompt.trim(),
      permissionMode: mode,
    };
    if (model !== undefined) {
      input.model = model;
    }
    onCreate(input);
  };

  return (
    <div
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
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
        aria-labelledby="new-session-title"
        onMouseDown={(event) => event.stopPropagation()}
        style={{
          width: 'min(560px, 100%)',
          maxHeight: '88vh',
          display: 'flex',
          flexDirection: 'column',
          background: 'var(--panel)',
          border: '1px solid var(--line-strong)',
          borderRadius: 6,
          overflow: 'hidden',
        }}
      >
        <header
          className="flex items-center"
          style={{
            padding: '10px 14px',
            background: 'var(--raised)',
            borderBottom: '1px solid var(--line)',
          }}
        >
          <h2 id="new-session-title" style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>
            新建会话
          </h2>
        </header>

        <div className="min-h-0 flex-1 overflow-auto">
          <section style={sectionStyle}>
            <div style={{ fontSize: 12, color: 'var(--muted)' }}>工作目录</div>
            <div className="flex gap-1.5">
              <input
                aria-label="目录路径"
                value={pathInput}
                onChange={(event) => setPathInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    void navigate(pathInput.trim() || undefined, true);
                  }
                }}
                placeholder="输入路径后按前往"
                className="mono min-w-0 flex-1"
                style={fieldStyle}
              />
              <button
                type="button"
                onClick={() => void navigate(pathInput.trim() || undefined, true)}
                className="rounded px-2 py-1 text-[12px]"
                style={{
                  background: 'var(--accent-soft)',
                  border: '1px solid var(--line-strong)',
                  color: 'var(--accent)',
                  cursor: 'pointer',
                }}
              >
                前往
              </button>
              <button
                type="button"
                disabled={parent === null}
                onClick={() => {
                  if (parent !== null) {
                    void navigate(parent, true);
                  }
                }}
                className="mono rounded px-2 py-1 text-[12px]"
                style={{
                  background: 'transparent',
                  border: '1px solid var(--line)',
                  color: parent === null ? 'var(--faint)' : 'var(--muted)',
                  cursor: parent === null ? 'default' : 'pointer',
                }}
              >
                ..
              </button>
            </div>
            <div className="mono truncate text-[11px]" style={{ color: 'var(--faint)' }}>
              当前路径 {path.length > 0 ? path : '—'}
              {cwd.length > 0 && cwd !== path ? `（工作目录 ${cwd}）` : ''}
            </div>
            {error !== null && (
              <p role="alert" style={{ margin: 0, fontSize: 12, color: 'var(--err)' }}>
                {error}
              </p>
            )}
            <div
              className="min-h-0 overflow-auto"
              style={{ maxHeight: 156, border: '1px solid var(--line)', borderRadius: 4 }}
            >
              {dirEntries.length === 0 ? (
                <p
                  style={{
                    margin: 0,
                    padding: '8px 10px',
                    fontSize: 12,
                    color: 'var(--faint)',
                  }}
                >
                  没有子目录。可在上方输入路径前往。
                </p>
              ) : (
                dirEntries.map((entry, index) => (
                  <button
                    key={entry.path}
                    type="button"
                    onClick={() => void navigate(entry.path, true)}
                    className="mono block w-full px-2.5 py-1 text-left text-[12px]"
                    style={{
                      background: 'transparent',
                      border: 'none',
                      borderBottom:
                        index === dirEntries.length - 1
                          ? 'none'
                          : '1px solid var(--line)',
                      color: 'var(--text-dim)',
                      cursor: 'pointer',
                    }}
                  >
                    {entry.name}
                  </button>
                ))
              )}
            </div>
          </section>

          <section style={sectionStyle}>
            <label htmlFor="new-session-prompt" style={labelBlockStyle}>
              首条消息
              <textarea
                id="new-session-prompt"
                rows={4}
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
                placeholder="要让 Claude 做什么…"
                className="resize-y"
                style={{ ...fieldStyle, lineHeight: 1.5 }}
              />
            </label>
          </section>

          <section style={sectionStyle}>
            <div style={{ fontSize: 12, color: 'var(--muted)' }}>模型</div>
            <div className="flex gap-1.5">
              <label htmlFor="new-session-model" className="sr-only">
                模型
              </label>
              <select
                id="new-session-model"
                value={modelChoice}
                onChange={(event) => setModelChoice(event.target.value)}
                className="min-w-0 flex-1"
                style={fieldStyle}
              >
                {MODEL_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <input
                aria-label="其他模型"
                value={customModel}
                onChange={(event) => setCustomModel(event.target.value)}
                placeholder="其他模型"
                className="min-w-0 flex-1"
                style={fieldStyle}
              />
            </div>
          </section>

          <section style={{ ...sectionStyle, borderBottom: 'none' }}>
            <label htmlFor="new-session-mode" style={labelBlockStyle}>
              权限模式
              <select
                id="new-session-mode"
                value={mode}
                onChange={(event) => {
                  setMode(event.target.value as PermissionMode);
                  setBypassConfirmed(false);
                }}
                style={fieldStyle}
              >
                {PERMISSION_MODES.map((value) => (
                  <option key={value} value={value}>
                    {value}：{PERMISSION_LABEL[value]}
                  </option>
                ))}
              </select>
            </label>
            {mode === 'bypassPermissions' && (
              <div
                role="alert"
                style={{
                  border: '1px solid var(--err)',
                  background: 'rgba(224, 108, 117, 0.10)',
                  borderRadius: 4,
                  padding: '8px 10px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <p style={{ margin: 0, fontSize: 12, color: 'var(--err)' }}>
                  警告：跳过全部权限检查，Claude 可在此目录执行任何操作；该设置仅本会话生效，运行时重建后回到默认。
                </p>
                <label
                  className="flex items-center gap-1.5"
                  style={{ fontSize: 12, color: 'var(--text)', cursor: 'pointer' }}
                >
                  <input
                    type="checkbox"
                    checked={bypassConfirmed}
                    onChange={(event) => setBypassConfirmed(event.target.checked)}
                  />
                  我明白风险，仅本会话生效
                </label>
              </div>
            )}
          </section>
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
            onClick={onClose}
            className="rounded px-3 py-1.5 text-[13px]"
            style={{
              background: 'transparent',
              border: '1px solid var(--line)',
              color: 'var(--muted)',
              cursor: 'pointer',
            }}
          >
            取消
          </button>
          <button
            type="button"
            onClick={handleCreate}
            disabled={!canCreate}
            className="rounded px-3 py-1.5 text-[13px]"
            style={{
              background: canCreate ? 'var(--accent-soft)' : 'var(--raised)',
              border: '1px solid var(--line-strong)',
              color: canCreate ? 'var(--accent)' : 'var(--faint)',
              cursor: canCreate ? 'pointer' : 'default',
            }}
          >
            创建会话
          </button>
        </footer>
      </div>
    </div>
  );
}
