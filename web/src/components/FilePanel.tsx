import { useEffect, useState } from 'react';
import { PanelRightClose, PanelRightOpen, RefreshCw } from 'lucide-react';
import type { FilePreviewResponse, TreeResponse } from '../../../shared/types';
import FilePreview from './FilePreview';
import FileTree from './FileTree';
import type { Theme } from '../theme';

export interface FilePanelProps {
  cwd: string | null;
  theme: Theme;
  loadTree(root: string, path: string, showHidden: boolean): Promise<TreeResponse>;
  loadFile(root: string, path: string): Promise<FilePreviewResponse>;
  rawUrl(root: string, path: string): string;
  /** 面板折叠状态变化时通知父级（App 据此收缩右栏宽度）；组件重挂载会回到展开态。 */
  onCollapsedChange?(collapsed: boolean): void;
}

const NO_SESSION_TEXT = '选择一个会话以查看项目文件';
const EMPTY_PREVIEW_TEXT = '从上方文件树选择文件预览。';

const iconButtonStyle = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  background: 'transparent',
  border: 'none',
  color: 'var(--muted)',
  cursor: 'pointer',
} as const;

/** 右栏：文件树 + 预览，可整体折叠为窄条。会话 cwd 变化时整块重置（App 还会按会话重新挂载）。 */
export default function FilePanel({
  cwd,
  theme,
  loadTree,
  loadFile,
  rawUrl,
  onCollapsedChange,
}: FilePanelProps) {
  const [showHidden, setShowHidden] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    setShowHidden(false);
    setRefreshKey(0);
    setSelectedPath(null);
  }, [cwd]);

  // 折叠只隐藏内容而不卸载，文件树缓存与已打开的预览在展开后原样恢复。
  // App 以 selectedSessionId 作为 key 重挂载本组件，因此切会话时自动回到展开态。
  useEffect(() => {
    onCollapsedChange?.(collapsed);
  }, [collapsed, onCollapsedChange]);

  if (cwd === null) {
    return (
      <div
        className="pane-body"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: 'var(--faint)',
          fontSize: 13,
          textAlign: 'center',
        }}
      >
        {NO_SESSION_TEXT}
      </div>
    );
  }

  // 隐藏开关或手动刷新都会让 FileTree 的 generation 变化，缓存的子目录一并失效。
  const handleToggleHidden = (): void => {
    setShowHidden((value) => !value);
    setRefreshKey((value) => value + 1);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
      {collapsed ? (
        <div
          className="pane-head"
          style={{
            flex: 1,
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'flex-start',
            gap: 10,
            padding: '10px 0',
            borderBottom: 'none',
          }}
        >
          <button
            type="button"
            aria-label="展开文件面板"
            title="展开文件面板"
            onClick={() => setCollapsed(false)}
            className="rounded p-1"
            style={iconButtonStyle}
          >
            <PanelRightOpen size={15} />
          </button>
          <span
            aria-hidden="true"
            style={{
              writingMode: 'vertical-rl',
              fontSize: 11.5,
              letterSpacing: 2,
              color: 'var(--faint)',
              userSelect: 'none',
            }}
          >
            文件
          </span>
        </div>
      ) : null}

      <div
        aria-hidden={collapsed ? true : undefined}
        style={{
          display: collapsed ? 'none' : 'flex',
          flexDirection: 'column',
          flex: 1,
          minHeight: 0,
        }}
      >
        <header className="pane-head">
          <span className="font-medium">文件树</span>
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
            <button
              type="button"
              aria-label="折叠文件面板"
              title="折叠文件面板"
              onClick={() => setCollapsed(true)}
              className="flex items-center rounded p-1"
              style={iconButtonStyle}
            >
              <PanelRightClose size={14} />
            </button>
          </span>
        </header>

        <div
          className="pane-body"
          style={{ padding: '6px 0', flex: '1 1 42%', minHeight: 0, overflow: 'auto' }}
        >
          <FileTree
            root={cwd}
            loadTree={loadTree}
            onOpenFile={setSelectedPath}
            showHidden={showHidden}
            onToggleHidden={handleToggleHidden}
            refreshKey={refreshKey}
          />
        </div>

        {selectedPath === null ? (
          <>
            <header
              className="pane-head"
              style={{ borderTop: '1px solid var(--line)', borderBottom: 'none' }}
            >
              预览
            </header>
            <div
              className="pane-body"
              style={{ color: 'var(--faint)', fontSize: 13, flex: '1 1 58%' }}
            >
              {EMPTY_PREVIEW_TEXT}
            </div>
          </>
        ) : (
          <FilePreview
            key={selectedPath}
            root={cwd}
            path={selectedPath}
            theme={theme}
            loadFile={loadFile}
            rawUrl={rawUrl}
            onClose={() => setSelectedPath(null)}
          />
        )}
      </div>
    </div>
  );
}
