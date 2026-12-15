# Claude Code 本地 Web 驾驶舱（less-claude-web）

`less-claude-web` 是一个纯本地的网页驾驶舱，用来浏览本机所有 Claude Code 会话、同时运行多个受管会话、实时查看流式对话、以卡片审批权限请求，并以只读方式预览当前项目文件。网页里由 Agent SDK 驱动的新会话仍然是真正的 Claude Code 会话，可用 `claude --resume <id>` 在终端继续。

版本 v0.2 的主要能力：

- 默认浅色主题，可在侧栏底部切换深色并记住浏览器偏好；代码高亮跟随主题。
- 每个项目分组标题旁提供「+」，以该项目目录新建会话；空状态不提供全局新建入口。
- 侧栏底部显示本机 `claude --version` 的 Claude Code 版本。
- 输入框支持终端风格的 `/` 命令补全与 `@` 项目文件补全；本地命令输出、提示与上下文压缩以系统消息展示。
- 会话头部显示输入、输出、缓存、平均缓存命中率与工具调用数。
- 左栏上方为项目/会话列表，左下角为项目目录树；右栏整栏为文件预览面板。
- 窗口小于布局最小尺寸时整页横向/纵向滚动，不被裁切。

- 设计文档：[docs/superpowers/specs/2026-12-14-claude-code-web-cockpit-design.md](docs/superpowers/specs/2026-12-14-claude-code-web-cockpit-design.md)、[docs/superpowers/specs/2026-12-15-v0.2-theme-commands-stats-layout-design.md](docs/superpowers/specs/2026-12-15-v0.2-theme-commands-stats-layout-design.md)
- 实施计划：[docs/superpowers/plans/2026-12-14-claude-code-web-cockpit.md](docs/superpowers/plans/2026-12-14-claude-code-web-cockpit.md)、[docs/superpowers/plans/2026-12-15-v0.2-theme-commands-stats-layout.md](docs/superpowers/plans/2026-12-15-v0.2-theme-commands-stats-layout.md)

## 环境要求

- Windows 11
- Node.js >= 22.12（已在 22.23.5 验证），npm 10+
- 本机 Claude Code 的认证配置：`~/.claude/settings.json` 的 `env` 中配置本地代理
  `ANTHROPIC_BASE_URL`（例如 `http://127.0.0.1:3425`）与 `ANTHROPIC_AUTH_TOKEN`。
  SDK 会继承用户 settings 完成认证；服务端启动时只做只读自检，若未检测到代理配置会打印警告并继续使用 Claude Code 默认认证。

## 安装

```bash
npm install
```

可选：先确认本机 SDK 认证与查询可用（会调用真实本地代理，不在自动化测试内）：

```bash
npm run smoke
```

## 开发模式

```bash
npm run dev
```

同时启动后端（`tsx watch server/index.ts --dev`，监听 `127.0.0.1:3000`）与 Vite 前端开发服务器（`127.0.0.1:5173`，代理 `/api` 与 `/ws` 到 3000）。打开：

```
http://127.0.0.1:5173
```

## 构建并启动（本地使用）

```bash
npm run build && npm start
```

`npm run build` 先做类型检查再构建前端到 `web/dist`；`npm start` 启动 Fastify，同时提供 REST、WebSocket 与静态前端。打开：

```
http://127.0.0.1:3000
```

端口默认 `3000`，可用环境变量 `PORT` 覆盖（PowerShell 示例：`$env:PORT=3100; npm start`）。若端口被占用，服务会打印中文提示并退出。

## 脚本

| 脚本 | 实际命令 | 说明 |
| --- | --- | --- |
| `npm run dev` | `concurrently -k -n server,web -c blue,green "npm:dev:server" "npm:dev:web"` | 同时启动后端开发服务与 Vite 前端（5173） |
| `npm run dev:server` | `tsx watch server/index.ts --dev` | 仅启动后端开发服务（3000） |
| `npm run dev:web` | `vite --config web/vite.config.ts` | 仅启动前端开发服务（5173） |
| `npm start` | `tsx server/index.ts` | 启动生产模式服务，托管 `web/dist`（3000） |
| `npm run build` | `npm run typecheck && vite build --config web/vite.config.ts` | 类型检查并构建前端产物 |
| `npm run typecheck` | `tsc --noEmit -p tsconfig.json && tsc --noEmit -p web/tsconfig.json` | 检查服务端/共享/测试与前端类型 |
| `npm test` | `vitest run --config vitest.config.ts && vitest run --config web/vitest.config.ts` | 运行服务端与前端全部自动化测试（不访问真实 SDK/网络） |
| `npm run test:web` | `vitest run --config web/vitest.config.ts` | 仅运行前端测试 |
| `npm run lint` | `eslint .` | 运行 ESLint |
| `npm run smoke` | `tsx scripts/smoke-sdk.ts` | 真实 SDK 认证、会话列表与历史冒烟检查（需本地代理） |

## 架构

- 单进程 Node 22 TypeScript 服务端：Fastify 提供 REST 与静态构建产物，`ws` 在 `/ws` 提供结构化事件；前端为 React + Vite + Zustand，按项目展示会话与实时消息。
- 共享协议 `shared/types.ts` 版本化扩展：`SlashCommandInfo`、`SessionStats`、`BootstrapPayload.claudeCodeVersion`、`HistoryPage.stats`，以及 WS 事件 `commands_updated`、`system_note`、`conversation_reset`；`/` 与 `@` 文本原样送给 CLI 解释。
- 每个网页驱动的会话对应一个 Agent SDK `query()` 运行时（streaming input 模式）；`RuntimeManager` 维护温热运行时上限 6 个、15 分钟空闲释放、最后一个网页客户端断开 30 秒后释放空闲运行时，服务端自行管理待发队列、停止（清空队列后打断）与终端交接释放。
- 命令列表来自 SDK `supportedCommands()` / `system/init` / `commands_changed`，过滤终端专属命令后由 `RuntimeManager` 按会话与项目目录缓存并广播，`subscribe` 时重放；前端仅在服务端列表尚未到达时展示小型内置兜底命令。
- 会话统计由服务端基于 SDK 历史聚合（`computeSessionStats`）：跳过子代理、按 `message.id` 去重 assistant usage、按唯一 `tool_use.id` 统计工具调用，`GET /api/sessions/:id/stats` 提供独立刷新。
- 会话发现与历史只通过 SDK helper（`listSessions`、`getSessionInfo`、`getSessionMessages`）读取，不解析 JSONL、不建会话数据库；应用状态只在 `~/.less-claude-web/state.json` 保存网页会话 ID 与每会话模型/权限模式偏好，从不保存 transcript 内容。
- 权限请求由 `PermissionBroker` 统一挂起并广播，所有客户端可见、首个回答生效，其余客户端收到 `permission_resolved`；无客户端时请求保持挂起，重连后通过 bootstrap 快照与 `subscribe` 重放恢复。
- 布局拆分为三栏：左栏上方 `Sidebar`（项目/会话、版本与主题切换），左下角 `ProjectFilesPanel`（项目目录树）；中栏会话区；右栏 `PreviewPanel`（整栏预览，可折叠为窄条）。主题偏好存于浏览器 `localStorage`（键 `lcw.theme`），DOM 通过 `data-theme` 切换。
- 文件树与预览通过只读 `FsService` 访问允许根目录（会话 cwd 与运行中 cwd 的并集），校验 realpath 后必须仍在 root 内，拒绝 `..` 与 symlink 逃逸；文本预览上限 1 MB，图片走原始响应。

## 安全模型

- 服务端只绑定 `127.0.0.1`（回环地址），**不做登录鉴权**；设计前提是单用户、可信本机环境。请勿通过端口转发、反向代理或修改绑定地址把它暴露到局域网/公网。
- 网页端不会自动批准权限；`bypassPermissions` 不持久化，运行时释放或服务重启后回到 `default`。
- 文件 API 只读，所有路径都限制在允许的项目根目录内。
- 应用不发起额外网络请求；会话内容只由 Claude Code 写入本机磁盘。

## 已知限制

- SDK 创建的会话不会出现在终端交互式 `/resume` 选择器（`claude --continue` 也不会命中），需要在终端用 `claude --resume <id>` 恢复。
- 同一会话若在网页与终端同时续写，transcript 可能丢失消息；关闭网页 30 秒后释放空闲运行时与交接前释放可缓解，但不能完全避免。
- 终端反向恢复一个网页仍温热的会话无法被检测。
- 文件面板只读：不支持编辑、重命名、删除文件，也不使用文件 watcher（切换会话、展开目录或点击刷新时读取）。
- 服务重启会终止所有运行时，进行中的回合会丢失；会话历史仍在磁盘上，可重新恢复。
- 本机完全没有会话时没有项目分组，因此网页不提供新建会话入口（按用户要求不保留空状态入口）。
- CLI 命令列表在会话运行时不活跃且无同项目缓存时，前端只显示兜底常用内置命令列表；运行时启动/收到 `commands_changed` 后替换为真实列表。
- `/clear` 等触发 `conversation_reset` 时：前端清空当前显示；服务端在进程内维护 `sessionId -> activeConversationId` 别名，使本进程内的历史、统计与运行时重建都指向新会话记录。该别名不持久化：服务重启后回落为原 sessionId；也可能出现在 `/clear` 后点击会话 ID 复制到终端恢复时仍显示旧 ID 的边界。
- 会话统计在加载会话和回合 `result` 后刷新，回合进行中不逐 token 实时跳动；统计基于 transcript 中 assistant usage 去重汇总，不含子代理与辅助模型调用。
- 主题偏好仅按浏览器存储（localStorage），不是服务端同步偏好。
- 窄窗口不做移动端重排，只提供整页横向/纵向滚动（布局最小宽度 1080px，预览折叠时 744px；最小高度 560px）。

## 手动验收清单（19 项）

以下检查需要本机真实本地代理与浏览器，自动化测试不代替这一步。自动化回归见 `tests/server/app-integration.test.ts` 等测试。

1. New session in `less-claude-web`: prompt “列出当前目录文件”；tool card appears; permission card can 允许一次; streaming text continues.
2. Deny a Bash request with a reason; Claude’s next response reflects the denial.
3. Send a second prompt while the first turn runs; it shows 已排队 and runs after the result.
4. Click Stop with a queued prompt; the turn shows 已打断, status idle, queue cleared, no queued prompt executes.
5. Open a second session in another project; both statuses are visible; switching streams correctly.
6. Reload the page mid-run: history loads, live updates resume, a pending permission card reappears.
7. Close the page >30s while a session is idle: reopening shows it idle; a running session keeps running.
8. Terminal handoff: idle session → copy `claude --resume <id>` and run it in a terminal; the conversation continues. A running session refuses handoff.
9. External session: create one in a terminal, open it in the web, send a message after the one-time warning; the session continues.
10. File panel: expand folders, preview Ts/Markdown/image files, toggle hidden files, verify the refresh button.
11. Stop the local proxy (port 3425) and send a message: an error card appears with the self-check hint; restart the proxy and retry.
12. Notifications: unfocus the window, trigger a permission in another session; a browser notification and `(n) 待审批` title appear (after enabling notifications).
13. Port conflict: run a second server on the same port; it prints the friendly port-in-use message and exits.
14. Theme: first open is light; switching to dark survives reload; Markdown and code previews stay readable in both themes.
15. Per-project create: click “+” beside a project → the dialog shows that project directory, and the created session appears under that project; there is no global new-session button and the empty state has no create entry.
16. CLI version: the sidebar footer shows the same local version as terminal `claude --version`.
17. Slash/@ commands: type `/` to open the command menu and pick with the keyboard; `/usage` or `/context` output is visible; type `@` to complete a project file and send it; Claude reads the referenced file.
18. Session stats: input/output/cache/average cache hit rate/tool call count are shown; values survive reload and refresh after a new turn completes.
19. Small window and layout: shrinking the browser width/height scrolls the whole page horizontally/vertically; the bottom-left project tree and right preview scroll independently; clicking a file previews it on the right.
