import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { FilePreviewResponse, TreeResponse } from '../../../shared/types';
import FilePreview from './FilePreview';
import FileTree from './FileTree';

export interface FilePanelProps {
  cwd: string | null;
  loadTree(root: string, path: string, showHidden: boolean): Promise<TreeResponse>;
  loadFile(root: string, path: string): Promise<FilePreviewResponse>;
  rawUrl(root: string, path: string): string;
}

const NO_SESSION_TEXT = '选择一个会话以查看项目文件';
const EMPTY_PREVIEW_TEXT = '从上方文件树选择文件预览。';

/** 右栏：文件树 + 预览。会话 cwd 变化时整块重置（App 还会按会话重新挂载）。 */
export default function FilePanel({ cwd, loadTree, loadFile, rawUrl }: FilePanelProps) {
  const [showHidden, setShowHidden] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);

  useEffect(() => {
    setShowHidden(false);
    setRefreshKey(0);
    setSelectedPath(null);
  }, [cwd]);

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
      <header className="pane-head">
        <span className="font-medium">文件树</span>
        <span className="ml-auto flex items-center gap-1">
          <button
            type="button"
            aria-label="刷新文件树"
            title="刷新文件树"
            onClick={() => setRefreshKey((value) => value + 1)}
            className="flex items-center rounded p-1"
            style={{
              background: 'transparent',
              border: 'none',
              color: 'var(--muted)',
              cursor: 'pointer',
            }}
          >
            <RefreshCw size={14} />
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
          loadFile={loadFile}
          rawUrl={rawUrl}
          onClose={() => setSelectedPath(null)}
        />
      )}
    </div>
  );
}
