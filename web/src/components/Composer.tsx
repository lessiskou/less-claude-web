import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import type {
  DirEntry,
  SessionSummary,
  SlashCommandInfo,
  TreeResponse,
} from '../../../shared/types';

export interface ComposerProps {
  session: SessionSummary | null;
  disabled: boolean;
  queuedCount: number;
  externalConfirmed: boolean;
  commands: SlashCommandInfo[];
  mentionRoot: string | null;
  loadTree(root: string, path: string, showHidden: boolean): Promise<TreeResponse>;
  generateId?: () => string; // defaults crypto.randomUUID; injected in tests
  onSend(text: string, clientMessageId: string): void;
  onInterrupt(): void;
  onExternalConfirm(): void; // marks the external session warning as accepted
}

export interface CompletionContext {
  kind: 'command' | 'mention';
  start: number;
  end: number;
  query: string;
}

/** 解析光标前的补全上下文：行首 slash 命令或空白后的 @ 文件引用。 */
export function getCompletionContext(text: string, caret: number): CompletionContext | null {
  const clamped = Math.max(0, Math.min(caret, text.length));
  const before = text.slice(0, clamped);

  const commandMatch = /^[ \t]*\/(\S*)$/.exec(before);
  if (commandMatch !== null) {
    const query = commandMatch[1] ?? '';
    return {
      kind: 'command',
      start: commandMatch[0].length - 1 - query.length,
      end: clamped,
      query,
    };
  }

  const mentionMatch = /(^|\s)@([^\s]*)$/.exec(before);
  if (mentionMatch !== null) {
    const query = mentionMatch[2] ?? '';
    return {
      kind: 'mention',
      start: mentionMatch.index + (mentionMatch[1]?.length ?? 0),
      end: clamped,
      query,
    };
  }

  return null;
}

interface CompletionItem {
  key: string;
  label: string;
  detail: string;
  hint?: string;
  insert: string;
}

const MAX_MENTION_ITEMS = 30;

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
  commands,
  mentionRoot,
  loadTree,
  generateId = defaultGenerateId,
  onSend,
  onInterrupt,
  onExternalConfirm,
}: ComposerProps) {
  const [text, setText] = useState('');
  const [caret, setCaret] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [mentionState, setMentionState] = useState<{
    key: string;
    entries: DirEntry[];
  } | null>(null);
  const [warningOpen, setWarningOpen] = useState(false);
  const pendingTextRef = useRef<string | null>(null);
  const pendingCaretRef = useRef<number | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const loadTreeRef = useRef(loadTree);
  loadTreeRef.current = loadTree;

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

  // 补全后把光标放到插入内容之后。
  useEffect(() => {
    const pending = pendingCaretRef.current;
    if (pending === null || textareaRef.current === null) {
      return;
    }
    pendingCaretRef.current = null;
    textareaRef.current.setSelectionRange(pending, pending);
  }, [text]);

  const completion = useMemo(
    () => (canType && !dismissed ? getCompletionContext(text, caret) : null),
    [canType, dismissed, text, caret],
  );
  const mentionQuery = completion?.kind === 'mention' ? completion.query : null;

  const mentionInfo = useMemo(() => {
    if (mentionQuery === null || mentionRoot === null) {
      return null;
    }
    const slash = mentionQuery.lastIndexOf('/');
    const dir = slash >= 0 ? mentionQuery.slice(0, slash) : '';
    const base = slash >= 0 ? mentionQuery.slice(slash + 1) : mentionQuery;
    const loadPath = dir.length > 0 ? dir : mentionRoot;
    return {
      dir,
      base,
      loadPath,
      key: `${mentionRoot}\u0000${loadPath}`,
    };
  }, [mentionQuery, mentionRoot]);

  const mentionLoadKey = mentionInfo?.key ?? null;
  const mentionLoadPath = mentionInfo?.loadPath ?? null;
  const mentionRootValue = mentionRoot;

  useEffect(() => {
    if (mentionLoadKey === null || mentionLoadPath === null || mentionRootValue === null) {
      setMentionState(null);
      return;
    }
    let cancelled = false;
    loadTreeRef.current(mentionRootValue, mentionLoadPath, false).then(
      (response) => {
        if (!cancelled) {
          setMentionState({ key: mentionLoadKey, entries: response.entries });
        }
      },
      () => {
        if (!cancelled) {
          setMentionState({ key: mentionLoadKey, entries: [] });
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [mentionLoadKey, mentionLoadPath, mentionRootValue]);

  const commandItems = useMemo<CompletionItem[]>(() => {
    if (completion?.kind !== 'command') {
      return [];
    }
    const query = completion.query.toLowerCase();
    return commands
      .filter(
        (command) =>
          query.length === 0 ||
          command.name.toLowerCase().includes(query) ||
          command.description.toLowerCase().includes(query) ||
          (command.aliases ?? []).some((alias) => alias.toLowerCase().includes(query)),
      )
      .map((command) => ({
        key: `command:${command.name}`,
        label: `/${command.name}`,
        detail: command.description,
        hint: command.argumentHint,
        insert: `/${command.name} `,
      }));
  }, [completion, commands]);

  const mentionItems = useMemo<CompletionItem[]>(() => {
    if (mentionInfo === null || mentionState === null || mentionState.key !== mentionInfo.key) {
      return [];
    }
    const prefix = mentionInfo.dir.length > 0 ? `${mentionInfo.dir}/` : '';
    const base = mentionInfo.base.toLowerCase();
    const matched = mentionState.entries.filter((entry) =>
      entry.name.toLowerCase().startsWith(base),
    );
    const dirs = matched.filter((entry) => entry.kind === 'dir');
    const files = matched.filter((entry) => entry.kind !== 'dir');
    return [...dirs, ...files].slice(0, MAX_MENTION_ITEMS).map((entry) => {
      const isDir = entry.kind === 'dir';
      const relative = `${prefix}${entry.name}`;
      return {
        key: `${isDir ? 'dir' : 'file'}:${entry.path}`,
        label: `@${relative}${isDir ? '/' : ''}`,
        detail: isDir ? '目录' : '文件',
        insert: `@${relative}${isDir ? '/' : ' '}`,
      };
    });
  }, [mentionInfo, mentionState]);

  const menuItems = completion?.kind === 'mention' ? mentionItems : commandItems;
  const menuOpen =
    canType && completion !== null && !warningOpen && menuItems.length > 0;
  const safeIndex =
    menuItems.length === 0 ? 0 : Math.min(selectedIndex, menuItems.length - 1);
  const resetKey =
    completion === null
      ? ''
      : `${completion.kind}:${completion.start}:${completion.end}:${completion.query}`;

  useEffect(() => {
    setSelectedIndex(0);
  }, [resetKey, mentionState]);

  const completeItem = (item: CompletionItem): void => {
    if (completion === null) {
      return;
    }
    const nextText =
      text.slice(0, completion.start) + item.insert + text.slice(completion.end);
    const nextCaret = completion.start + item.insert.length;
    pendingCaretRef.current = nextCaret;
    setText(nextText);
    setCaret(nextCaret);
    setDismissed(false);
    setSelectedIndex(0);
  };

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
    setCaret(0);
    setDismissed(false);
    setSelectedIndex(0);
    pendingTextRef.current = null;
    onSend(trimmed, generateId());
  };

  const handleChange = (event: ChangeEvent<HTMLTextAreaElement>): void => {
    const value = event.target.value;
    setText(value);
    setCaret(event.target.selectionStart ?? value.length);
    setDismissed(false);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    // 中文等输入法组字中的 Enter 用于上屏，不发送也不补全。
    if (event.key === 'Enter' && !event.shiftKey && event.nativeEvent.isComposing) {
      return;
    }

    if (!warningOpen && completion !== null && event.key === 'Escape') {
      event.preventDefault();
      setDismissed(true);
      return;
    }

    if (menuOpen && !warningOpen) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setSelectedIndex((safeIndex + 1) % menuItems.length);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setSelectedIndex((safeIndex - 1 + menuItems.length) % menuItems.length);
        return;
      }
      if (event.key === 'Tab') {
        event.preventDefault();
        const item = menuItems[safeIndex];
        if (item !== undefined) {
          completeItem(item);
        }
        return;
      }
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        const item = menuItems[safeIndex];
        if (item !== undefined) {
          completeItem(item);
        }
        return;
      }
    }

    if (event.key !== 'Enter' || event.shiftKey) {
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
      setCaret(0);
      setDismissed(false);
      setSelectedIndex(0);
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
              background: 'var(--err-soft)',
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

        <div style={{ position: 'relative' }}>
          {menuOpen && (
            <div
              role="listbox"
              aria-label={completion?.kind === 'mention' ? '文件补全' : '命令补全'}
              style={{
                position: 'absolute',
                left: 0,
                right: 0,
                bottom: '100%',
                marginBottom: 4,
                zIndex: 20,
                maxHeight: 220,
                overflowY: 'auto',
                background: 'var(--panel)',
                border: '1px solid var(--line-strong)',
                borderRadius: 4,
                boxShadow: 'var(--shadow)',
                padding: 4,
              }}
            >
              {menuItems.map((item, index) => (
                <div
                  key={item.key}
                  role="option"
                  aria-selected={index === safeIndex}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => completeItem(item)}
                  style={{
                    display: 'flex',
                    alignItems: 'baseline',
                    gap: 8,
                    padding: '5px 8px',
                    borderRadius: 3,
                    cursor: 'pointer',
                    fontSize: 12.5,
                    background: index === safeIndex ? 'var(--accent-soft)' : 'transparent',
                    color: 'var(--text)',
                  }}
                >
                  <span className="mono" style={{ color: 'var(--accent)', flex: 'none' }}>
                    {item.label}
                  </span>
                  {item.hint !== undefined && item.hint.length > 0 && (
                    <span style={{ color: 'var(--faint)', flex: 'none' }}>{item.hint}</span>
                  )}
                  <span
                    style={{
                      color: 'var(--muted)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      minWidth: 0,
                    }}
                  >
                    {item.detail}
                  </span>
                </div>
              ))}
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
              onChange={handleChange}
              onSelect={(event) => {
                const next = event.currentTarget.selectionStart;
                if (next !== null) {
                  setCaret(next);
                }
              }}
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
            background: 'var(--overlay)',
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
