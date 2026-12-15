import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { TreeResponse } from '../../../shared/types';
import FileTree from './FileTree';

export interface ProjectFilesPanelProps {
  cwd: string | null;
  loadTree(root: string, path: string, showHidden: boolean): Promise<TreeResponse>;
  onOpenFile(path: string): void;
}

const NO_SESSION_TEXT = '选择一个会话以查看项目文件';

const iconButtonStyle = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  background: 'transparent',
  border: 'none',
  color: 'var(--muted)',
  cursor: 'pointer',
} as const;

/** 左下角项目目录树：只读懒加载，刷新与隐藏文件开关由本面板管理。 */
export default function ProjectFilesPanel({
  cwd,
  loadTree,
  onOpenFile,
}: ProjectFilesPanelProps) {
  const [showHidden, setShowHidden] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    setShowHidden(false);
    setRefreshKey(0);
  }, [cwd]);

  const panelStyle = {
    flex: '0 0 38%',
    minHeight: 160,
    minWidth: 0,
    display: 'flex',
    flexDirection: 'column',
    borderTop: '1px solid var(--line)',
  } as const;

  if (cwd === null) {
    return (
      <section style={panelStyle}>
        <div
          style={{
            flex: 1,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 12,
            color: 'var(--faint)',
            fontSize: 13,
            textAlign: 'center',
          }}
        >
          {NO_SESSION_TEXT}
        </div>
      </section>
    );
  }

  const handleToggleHidden = (): void => {
    setShowHidden((value) => !value);
    setRefreshKey((value) => value + 1);
  };

  return (
    <section style={panelStyle}>
      <header className="pane-head">
        <span className="font-medium">项目目录</span>
        <span className="ml-auto flex items-center gap-1">
          <button
            type="button"
            aria-label="刷新文件树"
            title="刷新文件树"
            onClick={() => setRefreshKey((value) => value + 1)}
            className="flex items-center rounded p-1"
            style={iconButtonStyle}
          >
            <RefreshCw size={14} />
          </button>
        </span>
      </header>
      <div
        className="pane-body"
        style={{ padding: '6px 0', flex: 1, minHeight: 0, overflow: 'auto' }}
      >
        <FileTree
          root={cwd}
          loadTree={loadTree}
          onOpenFile={onOpenFile}
          showHidden={showHidden}
          onToggleHidden={handleToggleHidden}
          refreshKey={refreshKey}
        />
      </div>
    </section>
  );
}
