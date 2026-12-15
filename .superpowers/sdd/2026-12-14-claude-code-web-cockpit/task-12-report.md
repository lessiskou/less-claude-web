# Task 12 报告：侧栏、新建会话对话框、空状态与 App 接线

**Status: DONE** — brief 十步全部按序完成（TDD），七个门禁全绿，提交 `ec42304` 恰好包含 Step 10 列出的七个文件。

**Commit:** `ec42304 feat: 侧栏、新建会话与空状态`（7 files, +1864/−48；`-m "Co-Authored-By: Claude Code <noreply@anthropic.com>"` 结尾）

## 实现内容

### Step 1/5 — 测试（先写）
- `web/src/components/Sidebar.test.tsx`（16 tests）：纯函数 `filterSessions`（kind 过滤、title/cwd/branch 大小写不敏感、组合）、`groupProjects`（按 cwd 分组、组内/组间 lastModified 降序、known 项目提供 key/name、无 cwd 归入「未指定目录」）；DOM 覆盖 brief Step 1 清单——搜索过滤（带 state 的 SearchHarness 驱动受控 filter）、运行中/等待审批 chips、行点击 `onSelect`、项目名点击选最近会话、chevron 折叠、范围开关 `onScopeChange`、刷新 `onRefreshSessions`、新建/通知回调、`没有匹配的会话`、状态点/来源 chip（网页/外部/内部）/分支/相对时间/`已排队 2`/`1 运行中`·`1 等待审批` 计数。
- `web/src/components/EmptyState.test.tsx`（5 tests）：运行中/等待审批计数、最多 5 条最近会话（第 6/7 条不渲染）、按 lastModified 降序、行点击 `onSelect`、快捷新建 `onNewSession`、空列表 0 计数且仅 1 个按钮。
- `web/src/components/NewSessionDialog.test.tsx`（8 tests）：`open=false` 不渲染；假 `browseDirs` 返回两个目录 → 点目录 + 输入提示词 → `onCreate` 携带 `cwd='C:/work/alpha'`、trim 后 prompt、`sessionId='sid-1'`/`clientMessageId='cmid-1'`（注入的确定性 `generateId` 序列）、**无 `model` 键**（`not.toHaveProperty('model')`）、`permissionMode:'default'`；模型下拉 `opus` 生效；「其他模型」自由文本优先；`bypassPermissions` 未勾选禁用创建、勾选后可用且 `permissionMode:'bypassPermissions'`；无目录/仅空白提示词禁用；取消触发 `onClose`；目录加载失败内联 role=alert 中文错误且不抛出。

### Step 3 — `Sidebar.tsx` / `EmptyState.tsx`
- `filterSessions(sessions, filter)`、`groupProjects(sessions, known?)` 导出且纯（不改输入数组；组内/组间 `lastModified` 降序；known 按 cwd 匹配提供服务端 key/name，无 cwd → `未指定目录`）。
- `SidebarProps` 与 brief 逐字一致。布局：pane-head（会话 + `N 运行中`/`N 等待审批` + 通知按钮）→ 搜索框 + 新建会话 → chips 全部/运行中/等待审批 + 刷新 → 显示内部会话/显示已归档 复选 → 分组列表（chevron 折叠、组名点击选最近会话、计数徽标）→ 行（状态点、来源 chip、标题、分支、相对时间、已排队徽标、选中态 accent-soft）→ 空列表 `没有匹配的会话`。
- 状态点：绿 `is-running`/琥珀 `is-waiting`/灰 `is-idle`/红 `is-error`，`external` 为内联空心样式（`styles.css` 不在提交清单内，未改）。
- `EmptyState`：计数 + 最近 5 条（降序）+ 快捷新建，空列表引导文案。

### Step 7 — `NewSessionDialog.tsx`
- props/`CreateSessionInput` 与 brief 逐字一致；`generateId` 默认 `crypto.randomUUID()`（惰性，仅创建时调用两次）。
- 目录区：路径输入（Enter 可前往）+ 前往 + `..`（parent 为 null 时禁用）+ 当前路径显示 + 目录列表（仅 `kind==='dir'`，点击即进入并设为 cwd）+ 内联错误（role=alert，`无法读取目录…`，不抛出）。
- 打开时重置表单并载入初始目录；**初始路径不设 cwd**，cwd 仅由用户显式导航（点目录/前往/..）确立——对应 brief「Disable create until cwd + prompt + bypass confirmation」。
- 模型：下拉 `CLI 默认/fable/opus/sonnet/haiku` + 「其他模型」输入（自由文本优先）；权限模式六项中文说明（`default：每次询问（默认）` 等，spec 6.3 原文）；选 `bypassPermissions` 显示红色 role=alert 警告 + 必勾 `我明白风险，仅本会话生效`（切换模式时重置勾选）。创建仅在 cwd + trim(prompt) + bypass 确认齐备时可用；`model` 仅在非空时写入，`permissionMode` 恒带。

### Step 9 — `App.tsx` 接线
- `WsClient` 构造与 connect 在 mount effect 内（cleanup `close()`）；`onEvent → applyEvent`、`onStatus → setConnection`。
- 每次 WS `open`（首连与重连）：按当前范围 `fetchBootstrap → applyBootstrap` → 若有选中会话 `fetchMessages → setHistory` → `send({type:'subscribe'})`；回调内全部 `useAppStore.getState()` 重读，避免闭包过期。
- 范围：mount 时从 `localStorage['lcw.scope']`（JSON，损坏回退 false/false）`setScope`；`onScopeChange` → store + `saveScope` + `refresh_sessions{scope: showInternal?'all':'default', includeArchived: showArchived}`；刷新按钮同样按当前范围发送。
- 乐观创建：`title = prompt.slice(0,40)`、`source:'web'`、`status:'running'`、`runtimeActive:true`、`queuedCount:0`、`lastModified:Date.now()` → 插入 `sessions` 头部与同 cwd 项目组（无则新建组）→ `selectSession` → `send(create_session)` → 关闭对话框。
- 中栏：无选中渲染 `EmptyState`；有选中显示标题/cwd（消息流占位留给 Task 13）；右栏占位不动（Task 15）。通知按钮 → `Notification.requestPermission()`（Task 14 接管）。

## TDD 证据（RED → GREEN）

| Step | 命令 | 结果 |
|---|---|---|
| 2 RED (Sidebar+EmptyState) | `npm run test:web -- web/src/components/Sidebar.test.tsx web/src/components/EmptyState.test.tsx` | **FAIL** `Failed to resolve import "./Sidebar" from …`（EmptyState 同）→ `Test Files 2 failed (2)` / `Tests no tests`，exit 1 |
| 4 GREEN (Sidebar+EmptyState) | 同上 | `Test Files 2 passed (2)` / `Tests 21 passed (21)`，exit 0 |
| 6 RED (NewSessionDialog) | `npm run test:web -- web/src/components/NewSessionDialog.test.tsx` | **FAIL** `Failed to resolve import "./NewSessionDialog" …` → `Test Files 1 failed (1)` / `Tests no tests`，exit 1 |
| 8 中途失败（非组件缺陷） | `npm run test:web -- web/src/components/NewSessionDialog.test.tsx web/src/components/EmptyState.test.tsx` | `3 failed / 10 passed`：`Invalid Chai property: toBeEnabled / toBeDisabled` —— 仓库未装 `@testing-library/jest-dom`。修正断言为 `toHaveProperty('disabled', …)`（见 Deviations） |
| 8 GREEN (Dialog+EmptyState) | 同上 | `Test Files 2 passed (2)` / `Tests 13 passed (13)`，exit 0 |

## 最终门禁（Step 9 + 提交前）

| 门禁 | 结果 |
|---|---|
| `npm run test:web` | exit 0 — **6 files / 59 tests**（基线 3/30 → +3 files/+29：Sidebar 16、EmptyState 5、NewSessionDialog 8） |
| `npm test`（全量） | exit 0 — server **15 files / 148 tests** + web **6 files / 59 tests**（server 基线 15/148 不变） |
| `npm run build` | exit 0 — 先 typecheck 后 `vite build`：`index.html 0.40 kB`、CSS 10.24 kB、JS 253.29 kB，`✓ built` |
| `npm run lint` | exit 0（无输出） |
| `npm run typecheck` | exit 0（根 + web 两个 tsconfig） |
| 提交后复验 | `git status` 仅剩三个既有 `.superpowers` 未暂存修改；`git show --stat ec42304` 恰 7 文件；typecheck + lint 再跑均 exit 0 |

## 文件变更

提交 `ec42304`（仅这七个）：
- 新建 `web/src/components/Sidebar.tsx`、`EmptyState.tsx`、`NewSessionDialog.tsx`
- 新建 `web/src/components/Sidebar.test.tsx`、`EmptyState.test.tsx`、`NewSessionDialog.test.tsx`
- 修改 `web/src/App.tsx`

未触碰：`styles.css`、`main.tsx`、`store.ts`、`ws.ts`、`api.ts`、`format.ts`、`shared/`、`server/`、根配置；`.superpowers` 下的既有修改保持未暂存。

## frontend-design skill

按 Global Constraint + brief Step 3，在写任何组件样式**之前**通过 Skill 工具加载。遵循要点：
- **不另起主题**：只扩展 Task 11 的蓝调仪表盘语言——全部复用 `:root` tokens（`--bg/--panel/--raised/--line/--line-strong/--text/--muted/--faint/--accent/--ok/--warn/--err`）与既有 `.pane*`/`.status-dot` 类；结构靠发丝线与间距，不用卡片/阴影/渐变，不新增第二个色板。
- **饱和色只花在语义处**：状态点、等待计数（琥珀）、运行计数（绿）、bypass 红色警告块（唯一“大胆”元素：红边 + 10% 红底 + 必勾确认）；激活 chip/主按钮 = `--accent-soft` + accent 文字。
- **排版**：沿用系统 sans + CJK 栈，路径/分支/ID 用 `.mono`；11–13px 元信息层级，无全大写 eyebrow、无装饰标签。
- **交互态**：行 hover 用内联 `--raised`（避开不可改的 styles.css），`:focus-visible` 全局描边已覆盖；120ms 仅背景色过渡。
- **文案**：全部中文、动词直述（前往/刷新/创建会话/取消），失败态直说原因（`无法读取目录，请检查路径是否可用。`），空态给出下一步动作。

## 自查发现（已修复）

1. **`../shared/types` 路径笔误** — App.tsx 首次 typecheck 报 `TS2307`，改为 `../../shared/types` 后通过（typecheck 抓住，未流入提交）。
2. **`React.CSSProperties` 未导入** — 三个组件初稿引用了未导入的 React 命名空间类型，改为 `import { …, type CSSProperties }`。
3. **jest-dom 匹配器不存在** — `toBeEnabled/toBeDisabled` 在 RED 阶段以 `Invalid Chai property` 失败；改用原生 `toHaveProperty('disabled', …)`，不引入新依赖（依赖清单属 Task 11 基线，不应本任务改动）。
4. **`font: 'inherit'` 简写覆盖 `fontSize: 13`** — 对象键序导致对话框字段字号被 inherit 吞掉；改为 `fontFamily: 'inherit'`。
5. **列表末行双发丝线** — 目录列表与 EmptyState 列表最后一行去掉 `borderBottom`，与容器边框不叠加。
6. 上述 4/5 在 GREEN 后完成，随即重跑 `test:web`(59)、`lint`、`build`、全量 `npm test` 全绿后才提交；提交后又复验 typecheck + lint。

## 偏差（Deviations）

- **无（对照 brief 字面接口）**：三个 props 接口、`CreateSessionInput`、七文件提交清单、提交信息（含 trailer）均逐字遵守。
- 测试断言工具的替换（jest-dom → 原生属性断言）属测试写法调整，不改任何行为要求。

## 关注点（Concerns）

1. **`App.tsx` 接线本身无 RTL 覆盖** — brief Step 9 没有要求 App 测试；乐观创建、`lcw.scope` 读写、重连 resync（bootstrap/messages/subscribe）目前仅靠类型与代码走查保证。建议 Task 16 手动清单覆盖：建会话后列表即时出现、断网重连后选中会话历史与订阅恢复、范围开关刷新后刷新页面仍保留。
2. **重连时序** — resync 先 REST 拉历史再 `subscribe`：若拉取与订阅之间有事件到达，`setHistory` 整体替换可能丢该窗口内事件（随后的 `sessions_updated`/实时事件可部分弥补）。Task 13 接入消息流后可在真实环境观察；若发现问题，可调整为先订阅后合并。
3. **初始范围首帧** — `lcw.scope` 在 mount effect 中应用，首帧侧栏复选显示默认值随后修正（仅外观一帧，bootstrap 一定在 setScope 之后发起，数据范围正确）。
4. **`create_session` 在 WS 未打开时发送会被 `WsClient.send` 静默丢弃** — 乐观行会保留在本地直到下次 bootstrap 被服务器列表覆盖（服务器从未记录该会话）。极窄竞态（服务恰好在点击创建时宕机），可接受；Task 16 可留意。

---

## Fix round 1（review: Needs fixes — 两项 Important）

**Commit:** `d436a33 fix: WS 打开时恢复范围并先订阅后合并历史`（2 files, +196/−3；文件仅 `web/src/App.tsx` + `web/src/App.test.tsx`，无需提取函数，App 行为除裁定内容外不变）

### 改了什么

**Important #1 — 打开时恢复范围同步给服务端：** `web/src/App.tsx` WS `onStatus('open')` 处理器现在**同步先发** `refresh_sessions`，携带 store 当前范围（`showInternal ? 'all' : 'default'`、`showArchived`）。此前每个新客户端记录以 `scope:'default', includeArchived:false` 初始化（server/ws-hub.ts:120-121），`refresh_sessions` 是唯一更新途径（ws-hub.ts:418-427），而 10s 广播的按客户端范围 `sessions_updated` 会整体替换 store 列表（web/src/store.ts:323-326）——导致 REST bootstrap 正确、≤10s 后内部/归档会话被静默丢弃而复选框仍勾选。现在 open 即上报，服务端客户端记录与 `lcw.scope` 一致，后续广播不丢会话，同时服务端回一个按范围过滤的 `sessions_updated`。

**Important #2 — 先订阅后合并历史（按裁定，spec 6.9 绑定）：** open 处理器序列改为严格：
1. `fetchBootstrap` → `applyBootstrap`（不变）；
2. 选中会话时**先** `send({type:'subscribe', sessionId})`；
3. 再 `fetchMessages` → **`mergeHistory`**（原为 `setHistory` 整体替换）。
`handleSubscribe` 只回放 `session_state` 不回放历史，因此旧顺序（快照 → 订阅）会把快照与订阅落地之间到达的消息永久丢弃；新顺序中实时事件先于历史快照排队，`mergeHistory` 只插入未见过的页条目并保留既有直播消息（store.ts mergeHistory 语义，plan 标注其用于 reconnect/history refresh）。除序列与 `setHistory→mergeHistory` 外无其他行为变化。

### 覆盖测试（新建 `web/src/App.test.tsx`，TDD）

mock `./ws`（捕获构造参数、`send` 调用与调用顺序，手动触发 `onStatus('open')`）与 `./api`（`fetchBootstrap`/`fetchMessages`/`fetchDirs`）；真实 store + 真实子组件。

- **Test A** `恢复的范围在 open 时通过 refresh_sessions 同步给服务端客户端记录`：预置 `lcw.scope={showInternal:true,showArchived:true}` → render → `onStatus('open')` → 断言 `send` 收到 `{type:'refresh_sessions', scope:'all', includeArchived:true}`、`fetchBootstrap('all', true)`、connection=open、无 subscribe/无历史请求。
- **Test A2** `默认范围上报 default/false`：无存储 → `{scope:'default', includeArchived:false}`。
- **Test B** `先发 subscribe 再拉历史，历史用 mergeHistory 合并`：选中 `s1` 且预置直播消息 `live-1`，`fetchMessages` 返回受控 deferred → open → 在历史 promise 挂起期间断言 `subscribe` 已发出，且 `send` 的 `invocationCallOrder` **早于** `fetchMessages` 的调用顺序 → resolve 历史 `[hist-1]` → 断言 `messages.s1` ids 为 `['hist-1','live-1']`（整体替换会丢 `live-1`，直接钉死 mergeHistory）。

### TDD 证据

| Step | 命令 | 结果 |
|---|---|---|
| RED | `npm run test:web -- web/src/App.test.tsx` | **FAIL 3/3**：A/A2 `expected "vi.fn()" to be called with arguments: [ { type: 'refresh_sessions', …} ] Number of calls: 0`；B `expected -1 to be greater than or equal to 0`（subscribeCallIndex=-1，历史挂起时尚未发送）。恰对应两项 review 发现 |
| GREEN | 同上 | `Test Files 1 passed (1)` / `Tests 3 passed (3)`，exit 0 |

### 门禁（提交前）

- `npm run test:web` → exit 0 — **7 files / 62 tests**（62 = 59 + 本文件 3）
- `npm run build` → exit 0（typecheck + vite build，`✓ built`，JS 253.42 kB）
- `npm run lint` → exit 0
- `npm run typecheck` → exit 0
- 提交仅 `web/src/App.tsx`（+15/−3 区域）与新建 `web/src/App.test.tsx`；`.superpowers` 既有修改仍未暂存。

### 关注点

- `mergeHistory` 不写 `history` 分页记录（offset/total/hasMore）——裁定要求“仅改这两点”，分页状态由 Task 13 的 `setHistory` 路径负责；重连后首屏分页元数据在 Task 13 接入时需确认是否有影响。
- `refresh_sessions` 在 open 时同步发送：若 WS 刚 open 即发送即服务端处理正常；发送仍受 `WsClient.send` 的 open 保护，无风险。
