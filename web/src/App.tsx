/**
 * 三栏布局骨架占位（Task 11）。
 * 真实会话列表 / 消息流 / 文件面板由 Task 12–15 的组件接入 store 后替换。
 */
export default function App() {
  return (
    <div className="app-shell">
      {/* 左栏：项目 / 会话 */}
      <aside className="pane pane-side">
        <header className="pane-head">
          <span className="font-medium">会话</span>
          <span className="ml-auto text-[12px]" style={{ color: 'var(--muted)' }}>
            0 运行中
          </span>
        </header>
        <div className="flex gap-2" style={{ padding: '10px 12px', borderBottom: '1px solid var(--line)' }}>
          <input
            type="search"
            placeholder="搜索会话…"
            aria-label="搜索会话"
            className="w-full rounded px-2 py-1 text-[13px]"
            style={{ background: 'var(--bg)', color: 'var(--text)', border: '1px solid var(--line)' }}
          />
          <button
            type="button"
            className="rounded px-2 py-1 text-[13px] whitespace-nowrap"
            style={{ background: 'var(--accent-soft)', color: 'var(--accent)', border: '1px solid var(--line-strong)' }}
          >
            + 新建
          </button>
        </div>
        <div className="pane-body" style={{ color: 'var(--muted)', fontSize: 13 }}>
          <div className="mb-2 flex items-center gap-2">
            <span className="status-dot is-idle" />
            <span>选择一个项目</span>
          </div>
          <p style={{ color: 'var(--faint)' }}>暂无会话。点击「+ 新建」创建第一个会话。</p>
        </div>
      </aside>

      {/* 中栏：会话头 + 消息流 + 输入区 */}
      <main className="pane">
        <header className="pane-head">
          <span className="status-dot is-idle" />
          <span className="font-medium">未选择会话</span>
          <span className="mono text-[12px]" style={{ color: 'var(--faint)' }}>
            路径 · 模型 · 权限模式
          </span>
        </header>
        <div
          className="pane-body flex flex-col items-center justify-center gap-2 text-center"
          style={{ color: 'var(--muted)' }}
        >
          <p>从左侧选择一个会话，或新建一个会话。</p>
          <p className="text-[13px]" style={{ color: 'var(--faint)' }}>
            消息流（用户 / 助手 / 工具卡 / 权限卡）将在这里显示。
          </p>
        </div>
        <footer className="pane-foot flex items-end gap-2">
          <textarea
            rows={2}
            placeholder="输入消息，Enter 发送，Shift+Enter 换行"
            aria-label="消息输入框"
            className="w-full resize-none rounded px-2 py-1 text-[13px]"
            style={{ background: 'var(--bg)', color: 'var(--text)', border: '1px solid var(--line)' }}
          />
          <button
            type="button"
            disabled
            className="rounded px-3 py-1 text-[13px]"
            style={{ background: 'var(--accent-soft)', color: 'var(--accent)', border: '1px solid var(--line-strong)' }}
          >
            发送
          </button>
          <button
            type="button"
            disabled
            className="rounded px-3 py-1 text-[13px]"
            style={{ background: 'transparent', color: 'var(--muted)', border: '1px solid var(--line)' }}
          >
            打断
          </button>
        </footer>
      </main>

      {/* 右栏：文件树 + 预览 */}
      <aside className="pane pane-files">
        <header className="pane-head">文件树</header>
        <div className="pane-body flex flex-col gap-3" style={{ fontSize: 13 }}>
          <div className="flex flex-col gap-2">
            <div className="placeholder-line" style={{ width: '60%' }} />
            <div className="placeholder-line" style={{ width: '80%' }} />
            <div className="placeholder-line" style={{ width: '45%' }} />
          </div>
          <p style={{ color: 'var(--faint)' }}>选择会话后浏览项目文件（只读）。</p>
        </div>
        <div className="pane-head" style={{ borderTop: '1px solid var(--line)', borderBottom: 'none' }}>
          预览
        </div>
        <div className="pane-body" style={{ color: 'var(--faint)', fontSize: 13 }}>
          文件内容将显示在这里。
        </div>
      </aside>
    </div>
  );
}
