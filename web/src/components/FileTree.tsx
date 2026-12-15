import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { DirEntry, TreeResponse } from '../../../shared/types';

export interface FileTreeProps {
  root: string;
  loadTree(root: string, path: string, showHidden: boolean): Promise<TreeResponse>;
  onOpenFile(path: string): void;
  showHidden: boolean;
  onToggleHidden(): void;
  refreshKey: number;
}

type DirState =
  | { status: 'loading' }
  | { status: 'loaded'; entries: DirEntry[] }
  | { status: 'error'; message: string };

interface TreeState {
  generation: string;
  root: DirState;
  dirs: Map<string, DirState>;
  expanded: ReadonlySet<string>;
}

/** 缓存键：目录路径之外，隐藏开关与刷新轮次也会让整棵树失效。 */
function generationOf(root: string, showHidden: boolean, refreshKey: number): string {
  return `${refreshKey}\u0000${showHidden ? '1' : '0'}\u0000${root}`;
}

function messageOf(error: unknown): string {
  return error instanceof Error && error.message.length > 0 ? error.message : '未知错误';
}

function indentStyle(depth: number): CSSProperties {
  return {
    padding: `2px 8px 2px ${6 + (depth - 1) * 14}px`,
    fontSize: 12,
    lineHeight: 1.55,
    whiteSpace: 'nowrap',
  };
}

const rowBaseStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 4,
  width: '100%',
  padding: '3px 8px',
  background: 'transparent',
  border: 'none',
  color: 'var(--muted)',
  font: 'inherit',
  fontSize: 12.5,
  lineHeight: 1.5,
  textAlign: 'left',
  cursor: 'pointer',
};

/** 懒加载只读文件树：根目录初始加载，目录首次展开时拉取并按 generation 缓存。 */
export default function FileTree({
  root,
  loadTree,
  onOpenFile,
  showHidden,
  onToggleHidden,
  refreshKey,
}: FileTreeProps) {
  const generation = generationOf(root, showHidden, refreshKey);
  const loadTreeRef = useRef(loadTree);
  loadTreeRef.current = loadTree;
  const tokenRef = useRef(0);
  const [tree, setTree] = useState<TreeState>(() => ({
    generation,
    root: { status: 'loading' },
    dirs: new Map<string, DirState>(),
    expanded: new Set<string>(),
  }));
  const [selectedPath, setSelectedPath] = useState<string | null>(null);

  // 根目录在挂载或 generation（showHidden / refreshKey / root）变化后重新加载；
  // token 让迟到的旧响应不会覆盖新树。
  useEffect(() => {
    const token = tokenRef.current + 1;
    tokenRef.current = token;
    let active = true;
    setTree({
      generation,
      root: { status: 'loading' },
      dirs: new Map<string, DirState>(),
      expanded: new Set<string>(),
    });
    loadTreeRef
      .current(root, root, showHidden)
      .then((response) => {
        if (!active || tokenRef.current !== token) {
          return;
        }
        setTree((current) =>
          current.generation === generation
            ? { ...current, root: { status: 'loaded', entries: response.entries } }
            : current,
        );
      })
      .catch((error: unknown) => {
        if (!active || tokenRef.current !== token) {
          return;
        }
        setTree((current) =>
          current.generation === generation
            ? { ...current, root: { status: 'error', message: messageOf(error) } }
            : current,
        );
      });
    return () => {
      active = false;
    };
  }, [generation, root, showHidden]);

  const loadDir = (path: string): void => {
    const token = tokenRef.current;
    loadTreeRef
      .current(root, path, showHidden)
      .then((response) => {
        if (tokenRef.current !== token) {
          return;
        }
        setTree((current) => {
          if (current.generation !== generation) {
            return current;
          }
          const dirs = new Map(current.dirs);
          dirs.set(path, { status: 'loaded', entries: response.entries });
          return { ...current, dirs };
        });
      })
      .catch((error: unknown) => {
        if (tokenRef.current !== token) {
          return;
        }
        setTree((current) => {
          if (current.generation !== generation) {
            return current;
          }
          const dirs = new Map(current.dirs);
          dirs.set(path, { status: 'error', message: messageOf(error) });
          return { ...current, dirs };
        });
      });
  };

  const toggleDir = (path: string): void => {
    if (tree.expanded.has(path)) {
      setTree((current) => {
        if (current.generation !== generation) {
          return current;
        }
        const expanded = new Set(current.expanded);
        expanded.delete(path);
        return { ...current, expanded };
      });
      return;
    }

    const cached = tree.dirs.get(path);
    const needsLoad = cached === undefined || cached.status === 'error';
    setTree((current) => {
      if (current.generation !== generation) {
        return current;
      }
      const expanded = new Set(current.expanded);
      expanded.add(path);
      if (needsLoad) {
        const dirs = new Map(current.dirs);
        dirs.set(path, { status: 'loading' });
        return { ...current, dirs, expanded };
      }
      return { ...current, expanded };
    });
    if (needsLoad) {
      loadDir(path);
    }
  };

  const renderDirBody = (path: string, depth: number): ReactNode => {
    const dir = tree.dirs.get(path);
    if (dir === undefined || dir.status === 'loading') {
      return <div style={{ ...indentStyle(depth), color: 'var(--faint)' }}>加载中…</div>;
    }
    if (dir.status === 'error') {
      return (
        <div style={{ ...indentStyle(depth), color: 'var(--err)' }}>
          加载失败：{dir.message}
        </div>
      );
    }
    if (dir.entries.length === 0) {
      return <div style={{ ...indentStyle(depth), color: 'var(--faint)' }}>（空目录）</div>;
    }
    return dir.entries.map((entry) => renderEntry(entry, depth));
  };

  const renderEntry = (item: DirEntry, depth: number): ReactNode => {
    const isDir = item.kind === 'dir';
    const isExpanded = isDir && tree.expanded.has(item.path);
    const isSelected = !isDir && item.path === selectedPath;
    return (
      <div key={item.path}>
        <button
          type="button"
          aria-expanded={isDir ? isExpanded : undefined}
          aria-current={isSelected ? 'true' : undefined}
          title={item.path}
          onClick={() => {
            if (isDir) {
              toggleDir(item.path);
              return;
            }
            setSelectedPath(item.path);
            onOpenFile(item.path);
          }}
          style={{
            ...rowBaseStyle,
            paddingLeft: 6 + (depth - 1) * 14,
            background: isSelected ? 'var(--accent-soft)' : 'transparent',
            color: isSelected
              ? 'var(--text)'
              : isDir
                ? 'var(--text-dim)'
                : 'var(--muted)',
            fontWeight: isSelected ? 600 : 400,
          }}
        >
          <span
            aria-hidden="true"
            style={{ flex: 'none', width: 13, display: 'inline-flex', alignItems: 'center' }}
          >
            {isDir ? (
              isExpanded ? (
                <ChevronDown size={13} />
              ) : (
                <ChevronRight size={13} />
              )
            ) : null}
          </span>
          <span className="truncate">{item.name}</span>
        </button>
        {isDir && isExpanded && renderDirBody(item.path, depth + 1)}
      </div>
    );
  };

  const renderRoot = (): ReactNode => {
    if (tree.root.status === 'loading') {
      return <div style={{ ...indentStyle(1), color: 'var(--faint)' }}>加载中…</div>;
    }
    if (tree.root.status === 'error') {
      return (
        <div style={{ ...indentStyle(1), color: 'var(--err)', whiteSpace: 'normal' }}>
          加载文件树失败：{tree.root.message}
        </div>
      );
    }
    if (tree.root.entries.length === 0) {
      return <div style={{ ...indentStyle(1), color: 'var(--faint)' }}>（空目录）</div>;
    }
    return tree.root.entries.map((entry) => renderEntry(entry, 1));
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
      <label
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          padding: '2px 8px 6px',
          color: 'var(--muted)',
          fontSize: 11.5,
          userSelect: 'none',
          cursor: 'pointer',
        }}
      >
        <input type="checkbox" checked={showHidden} onChange={onToggleHidden} />
        显示隐藏文件
      </label>
      {renderRoot()}
    </div>
  );
}
