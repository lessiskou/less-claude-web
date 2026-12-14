# Claude Code 本地 Web 驾驶舱（less-claude-web）设计

日期：2026-12-14
状态：待用户批准

## 1. 意图与原因

用户日常在 Windows 终端里使用 Claude Code。终端里同时只看得见一个会话，查看历史、切换会话都要靠 `/resume` 选择器来回找，不够直观。用户想要的不是"把终端搬进浏览器"，而是一个看得见、切得快的驾驶舱：

- 按项目浏览本机所有 Claude Code 会话，随时点开、查看完整历史、继续对话；
- 同时让多个会话在各自目录里跑任务，实时看到每条会话处于运行中 / 等待审批 / 空闲 / 出错哪个状态，随时切过去；
- 权限请求以卡片出现在网页里，点允许或拒绝后 Claude 继续；
- 右侧能看到当前会话项目的文件目录，点文件夹展开、点文件预览内容（只读）；
- 网页里新建的会话仍然是真正的 Claude Code 会话，终端里可以用 `claude --resume <id>` 接着用。

成功的样子：打开 `http://127.0.0.1:3000`，左侧是全部项目与会话，右侧是当前会话的实时对话和项目文件；关掉网页后后台会话继续跑，回来还能看到结果。

## 2. 目标、非目标、反目标

### 目标
1. 会话仪表盘：按项目分组的会话列表，搜索、按最近活动排序，展示标题、分支、相对时间、状态。
2. 多会话驾驶舱：网页可为任意目录新建会话；多个会话可同时运行；可切换到任意会话实时查看。
3. 实时对话：流式显示回复文本、工具调用、工具结果；显示本轮耗时、token、成本；可随时打断。
4. 权限审批：工具需要授权时，网页弹出卡片（命令、文件路径、diff 等），可允许一次 / 拒绝（可带理由）/ 按建议规则本会话放行；`AskUserQuestion` 以选择题卡片呈现。
5. 状态与提醒：会话列表实时显示运行中 / 等待审批 / 空闲 / 出错；窗口不在前台且某会话开始等待审批时发浏览器通知。
6. 历史与恢复：点开会话即读取完整历史（分页加载）；继续时用同一 session ID 恢复，上下文完整。
7. 文件浏览：右侧面板跟随当前会话的工作目录，懒加载目录树，点击预览文本/代码/图片；只读。
8. 纯本地：服务端只绑定 127.0.0.1，无鉴权、无外部网络请求；除 CLI 自己的 transcript 外不保存会话内容（应用只存会话 ID 标记与偏好）。

### 非目标
- 网页内编辑、重命名、删除项目文件。
- 完整终端 TUI：不提供 `/login`、`/theme`、键盘快捷方式、终端选择器等终端专属交互。
- 远程访问 / 局域网访问 / 多用户 / 登录。
- 云端同步、跨机器恢复会话。
- 文件 checkpoint / 回滚 / 分支编辑。
- 删除或重命名会话（后续可用 SDK 的 `renameSession` 扩展，不进 MVP）。
- 自动放行所有权限；`bypassPermissions` 只能被显式选择并带警告。

### 反目标（即使功能能跑也算失败）
- 自建一份会话数据库或自己解析 JSONL 内容作主数据源（必须以 SDK 的 `listSessions` / `getSessionMessages` 为准；JSONL 是内部格式，会随版本变化）。允许保存少量应用状态（网页会话 ID 标记、模型/模式偏好），但绝不复制 transcript 内容。
- 浏览器里实际只是一个黑漆漆的终端，失去"直观"。
- 静默自动批准危险命令，或让权限请求无人应答却继续执行。
- 同一会话被网页与终端同时续写，损坏记录（必须警告用户）。
- 为了跑起来要求用户额外申请 API key（本机已有可用认证）。

## 3. 约束（已核实 2026-12-14）

- 环境：Windows 11，Node v22.23.5，npm 10.9.9，Claude Code CLI 2.1.346。
- SDK：`@anthropic-ai/claude-agent-sdk` 0.3.346（npm latest），通过 npm optional deps 内置同版本 Claude Code 二进制，支持 win32-x64 / arm64；`engines.node >= 18.14`。
- 认证：本机 CLI 的 `~/.claude/settings.json` `env` 中配置了本地代理：
  `ANTHROPIC_BASE_URL=http://127.0.0.1:3425`、`ANTHROPIC_AUTH_TOKEN`，模型别名（fable/opus/sonnet/haiku）指向 volcengine 系列。SDK 默认 `settingSources` 会加载用户设置，CLI 会应用 settings 的 env 块；实现时必须验证 SDK 会话能用这套认证。退路：`pathToClaudeCodeExecutable` 指向已安装的 `claude` 可执行文件（同一套认证），再退路是直接驱动 CLI 的 `--input-format stream-json --output-format stream-json`（更原始）。
- SDK 无头限制：没有 TUI、没有 `/resume` 选择器；SDK / `claude -p` 创建的会话**不会出现在终端交互式 `/resume` 选择器**里，也不被 `claude --continue` 遇到，但可用 `claude --resume <session-id>` 恢复。反之，网页通过 `listSessions()` 读取本机全部项目的会话（该函数省略 `dir` 时跨所有项目）。
- `systemPrompt` 在 SDK 里默认是极简提示；必须传 `{ type: "preset", preset: "claude_code" }` 才与 CLI 行为等价。
- `options.env` 一旦设置会**替换**子进程环境，需 `{ ...process.env, ...额外 }`；settings 文件的 env 块可覆盖它。
- `listSessions()` 不传 `dir` 时返回全项目会话，按 `lastModified` 降序；`getSessionMessages()` 不传 `dir` 时跨项目查找。字段见 SDK 参考（summary/customTitle/firstPrompt/cwd/gitBranch/lastModified/createdAt 等）。
- SDK 支持：streaming input 多轮（`query()` + AsyncIterable 输入）、`interrupt()`（仅 streaming input 模式）、`setModel()` / `setPermissionMode()`（仅 streaming input 模式）、`canUseTool` 权限回调（含 `AskUserQuestion`）、`includePartialMessages` 流式增量、`resume` / `sessionId` / `forkSession`。
- 原生 Windows 不支持 SDK sandbox（文档明确要求 WSL 2），因此权限审批链必须可靠。
- 会话传输文件位于 `~/.claude/projects/<编码后的cwd>/<session-id>.jsonl`；其条目格式为内部格式，不直接解析内容。
- 同一会话若被两个进程同时续写，历史可能丢消息（官方文档）；本地单用户场景需提示。

## 4. 方案对比（已选择 A）

### A. 官方 Agent SDK 结构化驾驶舱（选定）
服务端用 Agent SDK 驱动 Claude Code 无头会话，网页收到结构化事件（文本、工具调用、工具结果、权限请求、结果统计），据此做状态、审批卡、文件预览、多会话切换。
- 优点：能实现用户要的全部"直观"能力；会话仍写入原 transcript；进程内可中断、切模型、切权限模式；官方支持路径。
- 代价：失去终端 TUI 专属交互；SDK 会话不进终端 `/resume` 选择器（可按 ID 恢复）；需要验证本地代理认证。

### B. 浏览器真终端（node-pty + xterm.js）
跑交互式 `claude` 的 PTY，浏览器里渲染终端。终端保真但"驾驶舱"价值消失：状态只能猜，审批只能发生在终端里，做不成卡片；Windows 需原生模块，复杂度高。

### C. 混合（A 为主 + 单会话可切真终端）
兼顾，但要维护两套运行与两套 UI，工作量最大。作为后续可选升级，不进本期。

选择 A 的理由：用户的动机是"直观看到会话和切换"，结构化事件正好提供状态、审批卡、可点击的会话；B 无法做到，C 超出本期价值。

## 5. 用户已决定

- 多会话驾驶舱形态（不是单窗口专注型）。
- 需要当前项目的文件目录树 + 点击预览文件内容。
- 采用方案 A。

## 6. 架构与行为（实现决定）

### 6.1 技术栈
- 全 TypeScript。Node 22 单服务进程。
- 服务端：Fastify（HTTP + 静态资源）+ `ws`（WebSocket）。生产模式由 Fastify 提供前端构建产物；开发模式 Vite dev server + 代理。
- 前端：React + Vite + TypeScript；Tailwind CSS 做布局；`react-markdown` + `remark-gfm` 渲染助手文本；代码高亮库由实现者选（Shiki 或轻量替代）。
- 无数据库：会话内容以磁盘 transcript 为唯一真源（经 SDK helper 读取）；服务端内存只保存运行时状态与待审批请求。
- 前端仓库结构：`server/`、`web/`、共享 `shared/` 类型；根目录 `npm run dev` / `npm run build` / `npm start`。

### 6.2 会话运行时（SessionRuntime）
- 每个被网页驱动的会话对应一个运行时，**惰性创建**：用户发出第一条消息（新会话或续写旧会话）时才创建。
- 运行时使用 SDK `query()` + AsyncIterable 输入（streaming input 模式），保持输入流打开以便多轮、中断、`setModel`、`setPermissionMode`。
- 选项：`cwd`（会话工作目录）、`resume`（旧会话）、`systemPrompt: {type:'preset',preset:'claude_code'}`、`includePartialMessages: true`、`settingSources` 默认（加载用户设置以继承代理认证/CLAUDE.md/skills）、`canUseTool` 回调、`permissionMode`（来自 UI，默认 `default`）、`model`（可选）。
- 一轮结束后（`result` 消息）运行时保持温热；超过 **15 分钟**无活动且无待审批、无进行中回合则释放（不结束会话，transcript 已在磁盘）；下次发消息用 `resume` 重新拉起。温热运行时上限 **6 个**，超出时按最久空闲释放。
- 服务器进程重启会终止所有运行时；进行中的回合丢失，但会话可重新恢复。页面刷新/关闭不影响服务器和运行中的会话。
- 输入队列由服务端管理（不使用 SDK 自带的排队语义）：回合进行中用户可继续输入，消息进入该会话的待发队列，UI 显示"已排队"；当前回合以 `result` 结束后，服务端才把下一条消息推入输入流。这样"停止"不会留下在 SDK 里仍会执行的排队消息。
- 停止按钮：调用 `Query.interrupt()`，同时清空该会话的待发队列。被中断的回合以 `error_during_execution` 结束，标记为 `idle` 并在消息流显示"已打断"，不进入错误态。
- 真正失败（认证/代理不可用、进程异常退出、`error_max_turns`、`error_max_budget_usd` 等）才进入 `error`。"恢复会话"只重新创建运行时并以 `resume` 打开，不自动重发失败提示；重试由用户手动确认后发送，避免重复执行已经发生的工具动作。
- 新会话：用户在 UI 选择目录 + 输入首条消息（可选模型/权限模式）。sessionId 从 init 系统消息中捕获并注册。
- 续写外部会话：从 `listSessions` 列表点开、发消息时以 `resume: sessionId` 拉起；若该会话可能仍在本机终端运行，UI 在首次续写前显示一次警告（同时写入一个 transcript 可能丢消息），用户可取消。
- 状态模型（服务端内存）：
  - `running`：有回合进行中；
  - `waiting_permission`：`canUseTool` 或 `AskUserQuestion` 等待网页回答；
  - `idle`：无进行中回合（温热或已释放）；
  - `error`：上一回合错误结束（可重试/恢复）。
  - 非网页驱动的外部历史会话：状态 `external`（仅历史可读，首次发消息后转为受管）。
- UI 提供停止按钮；回合结束后展示 cost / 时长 / turns。
- 模型与权限模式偏好：应用状态文件按会话保存"模型"和"权限模式"（`bypassPermissions` 除外）。运行时释放后重建、或服务重启后，按保存值恢复；外部会话首次打开时模型显示"CLI 默认"、权限模式显示"未选择"，首次发送按 `default` 建立运行时。
- `bypassPermissions` 不持久化：运行时重建或服务重启后一律回到 `default`，必须再次显式选择并确认警告。

### 6.3 权限与提问
- `canUseTool(toolName, input, options)` → 服务端创建权限请求（requestId 用 SDK 提供的 `requestId`），状态切 `waiting_permission`，向所有已连接客户端广播。
- 卡片内容：工具名、关键参数（Bash 命令；Write/Edit 文件路径与 diff 预览；Read 路径等）、风险提示。按钮：
  - 允许一次 → `{behavior: "allow"}`；
  - 拒绝（可填理由）→ `{behavior: "deny", message}`；
  - 若 SDK 提供 session 级 `suggestions`，额外提供"本会话允许同类操作" → `{behavior:"allow", updatedPermissions: [session 建议]}`。
- `AskUserQuestion` 走同一回调：渲染问题与选项（单选/多选），回答后返回 `{behavior:"allow", updatedInput:{questions, answers}}`。
- 无客户端连接时请求保持挂起（不自动批准、不自动拒绝）；该会话保持 `waiting_permission`，用户重连后重新显示卡片。
- 权限模式选择器提供 SDK 的六种模式，并附中文说明：
  - `default` 每次询问（默认）；`acceptEdits` 自动接受文件编辑、其他仍询问；`plan` 计划模式；`auto` 自动模式（尽量不打扰）；`dontAsk` 不询问、直接拒绝本会询问的操作；`bypassPermissions` 跳过全部权限检查（红色警告）。
  - 审批卡只在当前模式确实需要询问时出现；`acceptEdits` / `auto` / `dontAsk` / `bypassPermissions` 下部分或全部请求不会变成卡片，模式选择处要标注这一点。
- 计划模式下的 `ExitPlanMode` 审批卡展示计划文本后允许。
- `bypassPermissions` 只存在于当前温热运行时，不持久化；运行时重建或服务重启后回到 `default`，需重新显式选择并确认警告；激活期间会话头常驻红色状态。
- 拒绝理由会作为工具结果反馈给 Claude，让其调整方案。

### 6.4 会话发现与历史
- 会话列表的默认构成：
  - 基础集：`listSessions({ includeProgrammatic: false })`（终端等交互式会话，接近终端选择器范围）；
  - 加上应用状态里记录的本应用会话 ID，逐个用 `getSessionInfo()` 取回（服务重启后网页会话不会消失）；
  - 默认隐藏 `archived: true` 的会话，以及既不在基础集、也不在应用记录里的程序化/内部会话（子代理、daemon、其他工具启动）；
  - 提供"显示内部会话"开关（打开后取 `includeProgrammatic: true` 的全集）与"显示已归档"开关。
- 启动时及之后每 10 秒刷新上述列表，并在网页产生变更后立即刷新；提供手动刷新。
- 按 `cwd` 分组为项目。列表按 `lastModified` 降序；搜索按 title/summary/firstPrompt/cwd/分支做本地过滤。
- 行内展示：状态点 + 标题（customTitle → summary → firstPrompt）+ git 分支 + 相对时间；来源标记：网页（应用记录）/ 外部（终端等交互式会话）/ 内部（"显示内部会话"下出现）。状态颜色：绿=运行中、琥珀=等待审批、灰=空闲、红=出错。
- 点开会话：`getSessionMessages(sessionId)` 读取历史（默认最近 200 条，支持"加载更早"按 offset/limit 翻页）；不自动拉起进程。
- 会话详情头展示 cwd、session ID（可一键复制用于终端 `claude --resume <id>`）、模型、权限模式。
- 终端交接：会话头提供"在终端恢复"操作。若该会话有温热运行时：空闲时先释放运行时（等待进程退出）再允许复制命令；运行中或等待审批时拒绝交接，提示先打断或先处理审批。确认框提醒：同一会话不要同时被网页和终端续写，否则 transcript 可能丢消息。终端反向恢复（网页温热时终端 `claude --resume`）无法检测，作为已知限制。
- 最后一个网页连接断开超过 30 秒后，服务端立即释放空闲的温热运行时（见 6.8）。
- 删除/重命名/归档不进 MVP（归档后续可用 SDK 的 `archiveSession` 扩展）。实现时验证基础集是否覆盖 CLI、VS Code、桌面等终端入口；若有缺漏，作为已知限制记录，不引入 JSONL 内容解析。

### 6.5 文件浏览与预览
- 右侧面板跟随当前选中会话的 `cwd`（选中项目时跟随该项目最近会话；无会话时显示项目根）。
- 目录树懒加载：点文件夹才请求子目录；默认隐藏 `.git`、`node_modules` 等重目录与点文件，提供"显示全部/显示隐藏文件"开关。
- API 只读：列目录、读文件。文本预览上限 1MB（超出截断并提示）；图片（png/jpg/jpeg/gif/webp/svg）以原始响应内联展示；其他二进制显示大小/类型与"无法预览"。
- 预览渲染：代码高亮 + 行号；Markdown 默认渲染并可切"看源码"；纯文本等宽显示。
- 路径安全：请求的 root 必须属于允许根集合（`listSessions` 提供的 cwd + 用户为新会话选定的目录，选中即加入）；路径 normalize + realpath 后必须仍在 root 内（Windows 大小写不敏感），拒绝 `..` 越界与 symlink 逃逸。
- 文件树不自动 watcher（MVP）；切换会话时自动刷新，另提供手动刷新按钮。

### 6.6 界面布局
```
┌────────────────────────┬─────────────────────────────────────┬──────────────────┐
│ 项目 / 会话              │ 标题 · 路径 · 模型 · 权限模式 · 状态    │ 文件树             │
│ [搜索…]      [+ 新建]    │ ┌─────────────────────────────────┐ │ ▸ src             │
│ ● less-claude-web (3)   │ │ 用户：…                          │ │   ▸ components    │
│   ● 驾驶舱设计   运行中   │ │ Claude：…（流式）                 │ │   index.tsx       │
│   ◐ 修测试       等待审批 │ │ ┌ 工具卡：Bash npm test ─────────┐ │ │   package.json    │
│ ○ chinese-web-novels(5) │ │ └────────────────────────────────┘ │ ├──────────────────┤
│   …                     │ │ ┌ 权限卡：允许运行 npm test？─────┐ │ │ 预览区             │
│                         │ │ │ [允许一次][本会话允许][拒绝]      │ │ │ <文件内容/图片>     │
│                         │ │ └────────────────────────────────┘ │ │                  │
│                         │ │ [输入框…………………………] [发送][打断]   │ │                  │
│                         │ └─────────────────────────────────┘ │                  │
└────────────────────────┴─────────────────────────────────────┴──────────────────┘
```
- 左侧：搜索、项目分组（可折叠、显示会话数）、新建会话入口（打开对话框选择目录/模型/权限模式）。筛选：全部/运行中/等待审批。
- 中间：会话头（标题、路径、状态、来源标记、可复制 ID / "在终端恢复"、模型与权限模式选择器）+ 消息流 + 输入区。消息包含用户、助手（text/thinking 可折叠）、工具调用卡（参数、状态、结果可折叠）、权限卡、系统错误卡。输入框 Enter 发送、Shift+Enter 换行；回合进行中可继续输入（显示排队）；停止按钮清空队列并打断。
- 右侧：文件树 + 预览，可折叠。
- 空状态：驾驶舱摘要——正在运行/等待审批的会话、最近会话、快速新建。
- 通知：某受管会话进入 `waiting_permission` 且窗口未聚焦时，用浏览器 Notification（首次需用户授权），并在页面标题/侧栏计数提示。声音可选。
- UI 文案中文；路径/代码按原样；默认深色开发者风格，视觉细节在实现阶段按 frontend-design 指引确定。

### 6.7 接口契约（逻辑层）
REST（只读数据）：
- `GET /api/bootstrap?scope=default|all&includeArchived=0|1` → 会话列表（含运行时状态）、项目分组、默认模型/权限模式、允许根目录、待审批请求快照。`scope=default` 即 6.4 的默认构成。
- `GET /api/sessions/:id/messages?limit=&offset=` → 归一化历史消息。
- `GET /api/fs/tree?root=&path=` → 目录项（懒加载）。
- `GET /api/fs/file?root=&path=` → 文本内容/元数据；图片走独立原始响应。
- `GET /api/fs/dirs?path=` → 新建会话用的目录选择（或复用 tree 的目录模式）。

WebSocket `/ws`：
- 客户端 → 服务端：`prompt`、`interrupt`、`release_session`（终端交接前释放运行时）、`permission_response`、`question_answer`、`set_model`、`set_permission_mode`、`create_session`、`refresh_sessions`、`subscribe`。
- 服务端 → 客户端：`bootstrap`（连接时快照）、`session_state`、`assistant_message`、`stream_delta`、`tool_result`、`permission_request`、`question_request`、`permission_resolved`、`result`、`error`、`sessions_updated`。
- 所有事件带 `sessionId`；权限相关带 `requestId`；JSON 可序列化 DTO 定义在 `shared/`。
- 多客户端：广播事件；同一请求只由第一个响应的客户端解析，其他客户端收到 `permission_resolved` 后关闭卡片。

### 6.8 配置与启动
- 服务端读取 `~/.claude/settings.json` 的 `env` 仅用于启动自检（检测本地代理配置是否存在），不主动改写；SDK 默认加载用户 settings，因此继承认证与模型别名。若实测 SDK 未继承，则改传 `options.env: { ...process.env, ...settingsEnv }`；仍不行则 `pathToClaudeCodeExecutable` 指向已安装 `claude`。
- 只绑定 `127.0.0.1`；端口默认 3000（可用环境变量覆盖）；端口被占用则报错退出并提示。
- 启动方式：`npm run dev`（开发）、`npm run build && npm start`（本地使用）。不注册开机启动，不做安装器。
- 不做登录鉴权（仅本机回环地址）。
- 应用状态：`~/.less-claude-web/state.json` 只保存网页会话 ID 标记、每会话的模型/权限模式偏好和少量 UI 偏好；不保存 transcript 内容，会话内容真源仍是 CLI 磁盘记录。文件损坏时按空状态启动，网页会话标记可从会话列表补齐。
- 最后一个网页连接断开超过 30 秒后，释放所有空闲温热运行时；运行中/等待审批的会话保留。这是终端交接并发写风险的主要缓解。

### 6.9 错误处理
- 认证/代理失败（如本地 3425 代理未启动）：在会话内显示系统错误卡，提示检查代理与 settings，并给出 `claude -p "hi"` 自检建议。
- SDK 进程异常退出：标记 `error`，保留 transcript；提供"重试/恢复"操作。
- WebSocket 断线：自动重连，重连后发送快照并恢复待审批卡片；断线期间的流式增量丢弃，但完整消息以磁盘/快照为准。
- 文件读取越界、过大、二进制：返回可读的错误/提示，不抛栈。
- 历史过长：分页。

### 6.10 测试与验证
- 单元测试（Vitest）：路径安全校验（含 symlink/大小写）、事件归一化映射、状态机、配置读取。
- 服务端集成测试（假运行时，不碰真实网络）：WS 动作、权限请求往返、多客户端、重连快照、文件 API。
- 队列与打断测试：回合中排队、`result` 后投递下一条、停止清空队列且不再执行。
- 终端交接测试：空闲温热会话在交接前被释放；运行中/等待审批时拒绝交接。
- 列表范围测试：默认 = 交互式 + 应用记录会话，排除归档/内部；开关后包含内部与归档。
- 偏好恢复测试：模型/权限模式按保存值恢复，`bypassPermissions` 在运行时重建后回到 `default`。
- 手动端到端清单：新建会话 → 工具调用 → 允许/拒绝 → 继续；打断；多会话并行与切换；关页面后任务继续；恢复历史会话；终端 `claude --resume <id>` 可用；文件树/预览；代理断开时的错误卡。
- 合并前门槛：typecheck、lint、单测、构建通过；手动清单通过。

### 6.11 工作规模与里程碑
项目级工作，预计 25–35 个文件，分四段：
1. 脚手架 + 服务端 bootstrap + 会话列表/历史浏览；
2. 运行时 + 实时对话 + 权限审批 + 状态/通知；
3. 文件树与预览；
4. 多客户端/重连/错误处理加固与视觉打磨。

## 7. 留给构建者的
- 代码高亮库、Markdown 细节、通知声音等小实现选择。
- 前端具体视觉语言（实现时按 frontend-design 指引；布局骨架已定）。
- 分页大小、空闲释放时长、温热运行上限等常量（已有默认，可调）。
- 是否在后续版本加入会话重命名/标签（SDK 已有 `renameSession` / `tagSession`）。

## 8. 风险与缓解
- **本地代理认证与 SDK**：实现第一步就用 SDK 跑一次最小会话验证；失败按 6.8 的两级退路处理。
- **SDK 会话不进终端 `/resume` 选择器**：官方行为，文档与 UI 说明按 ID 恢复；不试图绕过。
- **终端与网页同时续写会话**：通过"在终端恢复"先释放空闲运行时、运行中拒绝交接、关闭全部网页后释放空闲运行时来降低风险；终端反向恢复无法检测，作为已知限制在 UI 说明。
- **列表范围与 archived 语义**：已核对 SDK 类型定义（`includeProgrammatic` 默认 true、`archived` 字段存在）；实现时用"交互式集 + 应用标记 + 内部开关"维护默认列表。
- **服务重启丢进行中回合**：接受并说明；transcript 仍可恢复。
- **SDK/CLI 版本演进**：以 SDK helper 为接口，避免依赖内部 JSONL 格式与内部控制帧。
