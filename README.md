# Claude Code 本地 Web 驾驶舱（less-claude-web）

`less-claude-web` 是一个纯本地的网页驾驶舱，用来浏览本机所有 Claude Code 会话、同时运行多个受管会话、实时查看流式对话、以卡片审批权限请求，并以只读方式预览当前项目文件。网页里由 Agent SDK 驱动的新会话仍然是真正的 Claude Code 会话，可用 `claude --resume <id>` 在终端继续。

- 设计文档：[docs/superpowers/specs/2026-12-14-claude-code-web-cockpit-design.md](docs/superpowers/specs/2026-12-14-claude-code-web-cockpit-design.md)
- 实施计划：[docs/superpowers/plans/2026-12-14-claude-code-web-cockpit.md](docs/superpowers/plans/2026-12-14-claude-code-web-cockpit.md)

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
- 每个网页驱动的会话对应一个 Agent SDK `query()` 运行时（streaming input 模式）；`RuntimeManager` 维护温热运行时上限 6 个、15 分钟空闲释放、最后一个网页客户端断开 30 秒后释放空闲运行时，服务端自行管理待发队列、停止（清空队列后打断）与终端交接释放。
- 会话发现与历史只通过 SDK helper（`listSessions`、`getSessionInfo`、`getSessionMessages`）读取，不解析 JSONL、不建会话数据库；应用状态只在 `~/.less-claude-web/state.json` 保存网页会话 ID 与每会话模型/权限模式偏好，从不保存 transcript 内容。
- 权限请求由 `PermissionBroker` 统一挂起并广播，所有客户端可见、首个回答生效，其余客户端收到 `permission_resolved`；无客户端时请求保持挂起，重连后通过 bootstrap 快照与 `subscribe` 重放恢复。
- 文件面板通过只读 `FsService` 访问允许根目录（会话 cwd 与运行中 cwd 的并集），校验 realpath 后必须仍在 root 内，拒绝 `..` 与 symlink 逃逸；文本预览上限 1 MB，图片走原始响应。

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

## 手动验收清单（13 项）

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
