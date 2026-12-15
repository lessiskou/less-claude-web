import { useEffect, useState } from 'react';
import { PanelRightClose, PanelRightOpen } from 'lucide-react';
import type { FilePreviewResponse } from '../../../shared/types';
import type { Theme } from '../theme';
import FilePreview from './FilePreview';

export interface PreviewPanelProps {
  cwd: string | null;
  selectedPath: string | null;
  loadFile(root: string, path: string): Promise<FilePreviewResponse>;
  rawUrl(root: string, path: string): string;
  theme: Theme;
  onClose(): void;
  /** 面板折叠状态变化时通知父级（App 据此收缩右栏宽度）。 */
  onCollapsedChange?(collapsed: boolean): void;
}

const EMPTY_PREVIEW_TEXT = '从左侧项目目录选择文件预览';

const iconButtonStyle = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  background: 'transparent',
  border: 'none',
  color: 'var(--muted)',
  cursor: 'pointer',
} as const;

/** 右栏预览面板：整栏展示文件预览，可折叠为窄条且不卸载已选文件。 */
export default function PreviewPanel({
  cwd,
  selectedPath,
  loadFile,
  rawUrl,
  theme,
  onClose,
  onCollapsedChange,
}: PreviewPanelProps) {
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    onCollapsedChange?.(collapsed);
  }, [collapsed, onCollapsedChange]);

  const hasFile = cwd !== null && selectedPath !== null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, minWidth: 0 }}>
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
            aria-label="展开预览面板"
            title="展开预览面板"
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
            预览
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
          minWidth: 0,
        }}
      >
        <header className="pane-head">
          <span className="font-medium">预览</span>
          <span className="ml-auto flex items-center gap-1">
            <button
              type="button"
              aria-label="折叠预览面板"
              title="折叠预览面板"
              onClick={() => setCollapsed(true)}
              className="flex items-center rounded p-1"
              style={iconButtonStyle}
            >
              <PanelRightClose size={14} />
            </button>
          </span>
        </header>
        {hasFile ? (
          <FilePreview
            key={selectedPath}
            root={cwd}
            path={selectedPath}
            theme={theme}
            loadFile={loadFile}
            rawUrl={rawUrl}
            onClose={onClose}
          />
        ) : (
          <div className="pane-body" style={{ color: 'var(--faint)', fontSize: 13 }}>
            {EMPTY_PREVIEW_TEXT}
          </div>
        )}
      </div>
    </div>
  );
}
