# OhMyDSH 开发文档

这份文档说明代码怎么分层、改一个功能该动哪个文件、宿主与浏览器两边各守什么约定、提交前怎么验证。要动代码或审 diff 时看它；产品边界看[产品文档](product.md)，装机与发布看[运维文档](operations.md)。

## 运行形态

一个插件包，同时跑在两个运行时里：

- **Host 半边**在 Node 中执行，负责路由对齐、候选生成、会话创建、会话间消息、工作区目录迁移和工作区文件夹迁移。浏览器通过 Typert Remote 访问 `ohMyDsh` 的 `candidates`、`workspaces`、`moveWorkspace`、`previewWorkspaceTreeMove`、`moveWorkspaceTree`、`previewWorkspaceFolderMove` 与 `moveWorkspaceFolder` 方法。模型通过宿主工具注册表调用 `create_session`、`message_session` 和 `relocate_workspace`。输入框的 ↑ 历史由 DSH 自己提供（`recallHistory`），插件不再提供 `history` remote 方法或配置段。
- **浏览器半边**供 DSH Desktop 和 Web 的槽位加载。源入口在 `client/src/runtime/index.js`。DSH 仍以 `window.__ModuleLoader__.load` 载入随包提交的单文件 `client.js`，React、Zod 和界面原语由宿主模块工厂提供。TUI 没有这些浏览器槽位。
- 旧配置迁移是独立的本地 Python 命令行工具。安装补丁、图标、中英文元数据是静态资源。本项目没有独立服务器或自建实时连接。

## 架构约束与改动落点

### 装配和边界

- Host 由 `index.js` 装配。功能只向下依赖自身规则和共享能力，同层功能禁止互调。协议从 `remote.js` 到 `typert.js` 再到 `service.js`，控制器只适配参数、错误和注入的业务端口。共享工作区记录由入口创建，两类迁移分别提交自己的开关和授权条件。
- `lib/agent-tools.js` 管理按 Agent 准入、挂载、重新计算与同一步调用去重。创建会话、会话消息、仅迁移记录的三个工具分别在自己的 `tool.js` 核实具体权限与执行条件。沿用宿主事件和平台输入事件，进程内组合使用显式调用或状态订阅，禁止自建业务事件总线、反向依赖和依赖环。
- 浏览器 `runtime/index.js` 负责注册、注入和卸载，`runtime/settings.js` 组合八个板块，`runtime/styles.js` 汇合样式。功能只拿注册能力及所需的数据操作，不能把完整上下文、传输对象、通用请求或可变宿主表单传入组件、Store、辅助函数或逻辑。
- `features/<功能>/ui` 绑定槽位、输入事件和显示，依赖本功能的 `logic`。逻辑持有用户意图、草稿、选择、依赖条件和提交版本。会话切换重置当前输入意图，选择目标、取消或关闭后旧预览不能重开确认框。跨功能的视觉控件、折叠容器、滚动和弹层布局放在 `base/ui/`，视口尺寸与变化由 `base/platform/viewport.js` 提供。布局统一分配边距、安全区和可用空间，基础层不导入业务。
- 只有两份纯定义跨运行端复用。浏览器协议适配器使用 `lib/remote.js`，峰谷功能使用 `lib/peak-valley/period.js`。改动任一文件均需重新生成浏览器入口。

### 数据归属

1. 每次宿主注入远程服务时，由 `client/src/data/index.js` 建立一个作用域。只有 `data/api.js` 接触原始远程调用，供数据层内部使用。`data/settings.js` 与 `data/sidebar.js` 投影宿主已有快照，不复制整张可写表或会话列表。
2. 模型目录、工作区列表、按会话读取的候选由 `base/data/resource.js` 管理订阅和请求身份。同键共享读，异键互不影响。刷新、最后一次退订和作用域释放使旧请求失效，包括失败和收尾。浏览器恢复在线时只刷新活跃查询，重新注入从新作用域读取。Host 以会话、日志序号和生成参数复用候选，回合开始、关闭、失败或控制器释放时清理相应记录。
3. 配置按段串行写入，执行时重读权限与会话表。界面只合并本次仍在编辑的字段。文件夹预览按源和目标区分。一次迁移提交使旧读失效，重建索引前只补正已确认迁移的路径。列表确认后释放补正。连接失败只重读列表，不能自动重发移动命令。

## 目录职责

| 路径 | 职责 |
| --- | --- |
| `index.js` | Host 入口，装配各功能、配置 schema 和设置页 |
| `lib/peak-valley/index.js` | 峰谷宿主逻辑：配置摊平、15 秒巡检、轮次边界（`turnBoundaryOf`）、`agent.model.current` 读选择、`agent.model.select` 写模型位、手动改模型识别、状态落库 |
| `lib/peak-valley/period.js` | `HH:MM` 解析、时区换算、跨零点与周末判定 |
| `lib/peak-valley/state.js` | `routeAt` / `periodInfo`：唯一的时段决策点 |
| `lib/candidates/index.js` | 候选生成、按会话和日志序号及参数去重、中止 |
| `lib/candidates/candidates.js` | 纯函数：重建请求消息、拼指令、解析输出 |
| `lib/session-creation/index.js` / `tool.js` | 创建会话的宿主能力装配、工具准入、项目选择和首条消息投递 |
| `lib/session-messaging/index.js` / `tool.js` | `message_session`：目标会话解析、本轮授权投影、投递与回复通道、中继跳数上限；回执收件箱接受的消息 id |
| `lib/base/workspace/paths.js` | 会话目录约定：cwd → 项目目录名，必须与 DSH 持久化后端逐字一致 |
| `lib/base/workspace/jsonl.js` | zstd 多帧日志的帧扫描、只重压头部帧、回读校验 |
| `lib/base/workspace/core.js` | 迁移规则：校验、计划、写新日志、备份旧目录、改记录失败时回滚 |
| `lib/base/workspace/records.js`、`sessions.js`、`lookup.js`、`failure.js` | 持久化根互斥、事务操作、索引对齐、活会话判定、项目查找与拒绝结果 |
| `lib/workspace-move/index.js` / `tool.js` / `config.js` | 目录迁移开关、列表、`relocate_workspace` 工具 |
| `lib/workspace-tree-move/index.js` / `config.js` | 工作区文件夹迁移的 Host 编排：同一份只读计划供两种入口的预览与执行、整子树路径映射、运行中 Harness 检查、调用 DSH 迁移与失败回滚 |
| `lib/workspace-tree-move/paths.js` / `harness-util.js` | 路径前缀映射、Claude 项目目录名；JSON / JSONL 只改路径字段，TOML 只改表头路径键 |
| `lib/workspace-tree-move/codex.js` / `claude.js` | Codex 与 Claude Code 的只读计划与可回滚 apply 适配器 |
| `lib/workspace-tree-move/running.js` / `transaction.js` | 按 cwd 识别正在使用源子树的 Harness；文件写入与目录改名的备份、逆序回滚事务 |
| `lib/drag-reference/config.js` | 拖动引用的配置段：只有开关，逻辑在浏览器同名功能目录 |
| `lib/workspace-status/config.js` | 工作区状态的配置段：只有开关，逻辑在浏览器同名功能目录 |
| `lib/remote.js` / `lib/typert.js` / `lib/service.js` | `ohMyDsh/*` 的 spec、宿主清单与服务注册 |
| `lib/shipped.js` | 从 DSH 安装目录解析 `@deepseek-ai/*` 与 `zod`，避免 link 安装时缺依赖 |
| `lib/agent-tools.js` | 0.3.0 的按 Agent 工具准入：普通顶层会话的判定、`AgentToolRegistry` 的挂载与重算时机 |
| `client/src/features/peak-valley`、`candidates` | 峰谷开关与设置、模型选择、候选采纳及条数设置 |
| `client/src/features/drag-reference`、`workspace-status` | 行拖动、引用解析与插入，状态聚合与宿主行按钮回收 |
| `client/src/features/workspace-move`、`workspace-tree-move` | 目录编辑器，菜单与拖放、目标草稿、预览及确认 |
| `client/src/runtime/settings.js` | 合并设置页，包括两个仅 Host 执行的会话工具开关 |
| `tools/client.mjs`、`tools/architecture.mjs` | 生成并校验 `client.js`，检查模块方向、入口、脚本和插件资源 |
| `cordis.patch.yml` | bundle 安装行与默认配置 |
| `tools/migrate-profile.py` | 把三个旧插件的 profile 配置迁成 `oh-my-dsh` 一段 |
| `test/*.mjs` | 纯函数、宿主替身、jsdom 真实渲染三档测试 |

## 逻辑入口：新增或修改功能改哪里

1. 配置字段：在对应功能的 `index.js` 或 `config.js` 的 `Config` 里加字段，设置页要改的标 `.volatile()`，同步 `cordis.patch.yml` 的默认值。
2. 宿主逻辑：放在 `lib/<功能>/`，纯规则抽成无 I/O 的函数，方便单测。
3. 浏览器要用宿主数据：在 `lib/remote.js` 加方法 spec、`lib/typert.js` 加清单、`lib/service.js` 加 `@Remote` 方法，在 `client/src/data/api.js` 适配调用，由数据层决定查询与写入归属。
4. 界面：在 `client/src/features/<功能>/ui/index.js` 对应 `register*` 里注册槽位，文案同时写中文与英文两份字典；在 `data/settings.js` 声明允许的开关，使用 `form.toggle`。
5. 合并设置页：新板块加进 `OhMyDshSettings` 的 `blocks`，标题、关闭提示、开关文案从该功能字典取。
6. 纯浏览器功能（拖动引用、工作区状态就是这样）：宿主只留 `lib/<功能>/config.js` 的 `enabled` 段接进 `index.js` 的 `Config`，界面与数据都在 `client/src/`，不需要 `lib/remote.js`。
7. 收尾：补测试，更新 `README.md` 字段表、`CHANGELOG.md` 与 `AGENTS.md` 的文档入口。

## 宿主 API 约定

- 配置只投影 `volatile` 字段给浏览器；静态字段改了要重载插件。不要把整份 `config` 再交给 `Config()` 校验——`apply` 收到的是已解析结果，volatile 字段是 `{ get() }` 引用，二次校验会直接加载失败。
- 峰谷动态只改**这个会话**的模型位：先 `ctx.llm.isModelInCatalog(provider, model)` + `ctx.llm.resolveCallConfig({ provider, model })`，再 `agent.model.select({ provider, model })`。不要用 `sessionController.selectModel`：它还会把全局默认模型保存成当前时段路由（并可能清掉全局显式 effort），连未开启峰谷动态的会话和以后新建的会话都会被改写。写前等校验结束后用 `agent.model.current()` 再确认一次没有被用户改掉，再写。只在轮次之间写：`preStep` 已按 `model.current()` 定死这一步的路由，轮次中途改会把别的路由的 `tool_use` 重放过去（thinking 签名不可移植）；轮次是否开着用 `ctx.agents.turnBoundaryOf(session).openTurnStartSeq` 判断（热重载时也不丢），旧事件的 `runningTurns` 只作兼容回退。读选择用 `agent.model.current()`（pending → lastUsed → AgentOptions），不要再用已弃用的 `session.snapshotEvents()`。换路由时不带 `reasoningEffort`。
- 用户手动换模型视为收回控制权：只关掉该会话，不改 `lastToggle`。若删键会导致再次继承，保留该会话的显式 `false`。只改 `reasoningEffort` 也算手动接管；比较时同路由但 effort 不同不能当成插件自己写的。
- 子代理会话不对齐；提示词候选不写会话日志。输入框的 ↑ 历史已由 DSH 自身提供（`recallHistory`，处理优先级在 `shortcuts.observeFixedInput` 之前），插件不再接管按键，也没有 `history` 段；旧配置字段被忽略。
- `create_session` 通过下面的按 Agent 注册表交给 agent。宿主投影记录当前回合的直接用户来源，在实际执行时检查。普通会话工厂 `agents.create` 的 `setup` 在 agent 发布前绑定发起者正在使用的预设版本，写入沙箱、审批、模型和标题。审批值用公开的 `approval.overrideOf(session) ?? approval.config.policy` 读取（只在缺少公开接口的旧候选版兼容读取 `effectivePolicy`）；非 `custom` 的权限预设用公开的 `permissionPresets.set(child.session, preset)` 复制，它会同时写 preset 身份与两个旋钮并走 auto admission，自己 append `permission/preset` 会绕过准入。`custom` 或没有该服务时才用 `setSandboxMode` / `setApprovalPolicy`。项目归属交给 `workspace.attachSession`，临时工作目录交给 `workingDirectory`。首条任务通过 `followup` 以 `agent-message` 投递，来源字段能正确区分这条消息。
- 0.3.0 的工具准入必须走 `AgentToolRegistry`（`@deepseek-ai/dsh-tools/pipeline`）：`ctx.tools.register(tool)` 只接受一个参数，旧的 `{ when }` 会被忽略，工具会出现在所有 Agent 的工具表里。`lib/agent-tools.js` 把这件事收在一处：先注册再 `ctx.tools.include(registry)`，在 `agent/created`、计划模式落盘的 `plan/mode` 事件、设置文档更新的 `settings/document-updated` 事件上重算，插件加载时对 `ctx.agents.list()` 补一次，`agent/disposed` 时清空。重算时机漏一个，开关或计划模式就会停在旧状态。
- 三个 agent 工具共用同一道「普通顶层会话」闸门：不是 `origin === 'subagent'` 的会话、不被 subagent 树托管、计划模式未生效。闸门本身也认等待落盘的 pending 选中，但 pending 没有独立事件，实际隐藏发生在它落盘为 `plan/mode` 之后（见「待确认」）。`ctx.agents.isOwnedBy` 在 0.3.0 已删除（`v0.2.1-rc.3/subagent-runtime-ownership`），运行归属改由 subagent Activation 表达；等价判定是 `ctx.subagents.rootOf(agent) !== agent`，抛 `UNAUTHORIZED` 时按托管处理，所以不会把异常漏给调用方。`create_session` 不再单独看父会话是否拥有运行实例，这道闸门已经覆盖。
- 会话 ID 由宿主插件生成。工具结果区分建好会话和首条任务投递成功，同一步重放同一调用可取得原结果。
- **会话消息是插件自己的通道**：`send_message` 只在同一棵 subagent 树里寻址，普通会话各是一棵树，宿主没有配置能放宽。`message_session` 用 `sessionController.resolveAgent` 取会话的实时 Agent（冷会话会被恢复），正文对齐宿主 `session_send_message`：两段 text block，第一段 `Session <senderId> sent a message: `，第二段是原文，`source` 保持 `{ kind: 'agent-message', form: 'relay', senderSessionId }`，再 `steer`。工具不再等 `ctx.sessions.flush`，结果回传 `{ sessionId, title, messageId }`：`messageId` 只是收件箱接受的 id，不承诺已处理或落盘。`resolveAgent` 与取消信号赛跑，回来后还要再查取消、子代理与归档（恢复期间目标可能已归档）。目标按精确 ID 或标题解析，只认普通会话；子代理会话提示改用 `send_message`，归档会话拒绝。
- 会话消息的授权用另一个投影（`ohMyDshSessionMessaging`）记录本回合的触发来源：用户本人发起的回合标 `owner`，可发给任意普通会话；中途收到中继也会记下 `replyTo`，在用户再次发言前只允许回复最近的发送方。中继深度按会话记在插件内存里，最多 8 跳，到顶后要求用户接手；深度只在回复中继时读取，所以用户发起的新回合不会误用旧值，重启后从 1 重新数。跳数只约束链长，不约束扇出，所以另有「每回合最多 4 条」的上限（按 `turnBoundaryOf().lastTurn` 计数）。投递用 `steer` 不用 `followup`：两者都进收件箱，但 `followup` 落 `next-turn` 队列，只有等收件方当前这一轮彻底结束才会被 claim；`steer` 落 `next-step` 队列，收件方下一个 step 边界就能读到，正卡在 `wait_agent` 时会立刻被唤醒。协作会话一轮常跑几十分钟，等回合边界的延迟是数量级的：实测一条消息在 `next-turn` 里躺了 13 分钟才投递。宿主的 `session_send_message` 用的也是 `steer`，这里与它对齐，代价是不再承诺「忙时排队不打断」。副作用要一并接受：`steer` 会把这条 relay 写进收件方**正在跑的那一轮**，于是本轮触发来源的授权判断会把 relay 当成当前的 `replyTo`，该回合此后只能回给这个发送方；多条并发消息只有最后一条能回。这与宿主 `session_send_message` 的口径一致，属于既定行为。
- **工作区迁移改的是 DSH 的记录，不是磁盘上的项目文件夹**。三处事实要同时改：日志所在的项目目录（由 cwd 推导）、每条日志头部记录的 `cwd`、工作区记录的 `path`。目录名算法抄自 `@deepseek-ai/dsh-session-persistence-jsonl` 的 `projectKey`，测试拿真实目录名对照——DSH 换算法时那条用例会先红。
- 日志是「一串独立 zstd 帧」：头部一行一帧，此后每批事件追加一帧。迁移只重压第一帧，其余字节原样搬运，因此历史内容不可能被重写，校验范围也只有第一帧。反过来，重压整份日志再合并成少帧虽然在格式上合法，却让代价与日志大小成正比，没有必要。
- **「在跑回合」才拒绝迁移，不是「会话被加载」**：判定口径收在 `lib/base/workspace/sessions.js`，两个入口共用。`ctx.get('sessions').list()` 返回的是**已 attach** 的会话——只要宿主进程里还有 Agent 持有写句柄，它就一直在列表里，哪怕回合早就结束了；被定时任务唤醒过一次的空闲会话正是这种情况（任务跑完、`turn/end completed`、状态回到 `idle`，但 Agent 不会自动卸载），按「在列表里」判定会让这类工作区再也迁不走。真正的运行状态在 Agent 上：`ctx.get('agents').get(session.id)?.status === 'running'`，与宿主 `dsh-api-session-controller` 的 `summaryFor` 同口径；只有明确读到 `idle` 才算空闲，认不出的状态一律按在跑处理。`agents` 服务缺席时退回「已 attach 就算在跑」——宁可误拒一次，也不能让正在写日志的会话被搬走。
- **空闲会话不挡迁移，但必须要求重启**：写句柄在打开时就把日志路径钉死在当时的 `header.cwd` 上（`dsh-session-persistence-jsonl` 的 `appendLines` 每次按句柄持有的 header 重算 `logPath`，`findLog`/`assertStoredIdentity` 也要求 header cwd 与物理路径一致）。旧目录被整目录 rename 进备份后，这个句柄的下一次 append 会以 ENOENT 失败。所以迁移结果用 `resident` 列出「被搬走的空闲会话」，两个界面的成功提示都要说明重启 DSH 前不要在这些会话里继续对话。只删掉 live 检查是不行的：那会让这类会话在迁移后静默写坏。
- **宿主没有卸载空闲 Agent 的公开路径**：`AgentRegistry` 没有 `release(id)`/`dispose(id)`，`dispose()` 在 AgentHandle 上、由 agent-loop 持有；`sessionController` 也没有 close/detach 方法。插件无法在迁移前主动释放这些写句柄，只能如实报告并要求重启。
- `workspaceRegistry` 的「会话 → cwd」索引仍指着旧路径，迁移必须一起对齐，否则下一次改名/归档会按旧索引把会话从工作区里剔掉。同理，迁移只是「把记录改到新目录」，磁盘上的项目文件夹由用户自己搬。
- 迁移只改日志头的 `cwd` 与工作区记录，不改事件帧。`workingDirectory` 的选择投影从 `header.cwd` 初始化，但会话内记录过 `workspace-root/change`（worktree、`cd` 等）时会以事件为准，`workingDirectory-context` 只在旧目录实际不存在时才回退到 `header.cwd`。所以「只改登记、旧文件夹还在」时，原来改过执行目录的会话可能仍以旧路径为有效工作目录。迁移是否要强改这种有效 cwd、或界面是否要在迁移前提示，见「待确认」。不要为此改事件帧破坏逐字节保留。
- 写工作区记录走宿主已打开的 `workspace` 域表（`ctx.storageDomain.get('workspace').table('workspaces')`），借它的原子落盘与 `domain/changed` 事件；不要自己改 `~/.dsh/storages/workspace.json`，运行中的宿主会用内存状态把它覆盖回去。
- `workspaceRegistry` 的内存索引（`sessionPaths`、`headers`、`missingSessionPaths`、`invalidSessionPaths`、实体的 `record`）不是公开 API。迁移后的 `reindex` 先完整预检这四个字段的形状与补齐 `headers` 所需的来源（缺条目的从 `plan.sessions[].header` 补），预检不过就一个字段都不动、直接返回 `reindexed: false`；随后写 `sessionPaths` / `headers` / `invalid` / `missing` 与 `entity.record`，最后回读 `entity.path`、成员列表与 `getSessionHeaders()`，任何一步不满足都按「需要重启」返回 false。0.3.0 的 `headers` 是 `getSessionHeaders()` 的来源，把条目里的 `cwd` 换成新目录，不能删条目；只改 `entity.record` 而索引没对齐时，下一次改名或归档的 `mutate()` 会按旧索引把会话从工作区里剔掉。数据本身已经落好，重启只是重建索引。
- **工作区文件夹迁移复用 `lib/base/workspace` 的记录操作，再用一份只读计划管住外部事实**。`workspace-tree-move/index.js` 的 `buildPlan` 同时供给两类预览/执行：拖动入口给 `targetWorkspaceId`，目标是 `<target workspace>/<baseName(source)>`，目标工作区必须存在；菜单入口给完整 `targetPath`，父目录必须存在、目标本身必须尚不存在。两种入口都要求源是已登记工作区且源目录存在，目标不能等于源也不能位于源内，新路径等于外面某个已登记工作区的路径就拒绝，并在预览阶段比较源与目标父目录的 `dev`，跨文件系统直接报 `target-cross-device`。受影响集合是源工作区加 `isSameOrInside(path, 源路径)` 的全部已登记子工作区，逐个 `remapPath` 到新前缀。`preview` 不写任何东西；`move` 会重新 `buildPlan`（预览到点击之间目标或会话可能变了）。执行前还要检查源子树下有正在跑回合的 DSH 会话（只被加载但空闲的不挡迁移，见上文判定口径），再用 `detectRunningHarnesses` 找 cwd 落入源子树的已知 Harness（Codex、Claude Code、OpenCode、Aider、Gemini CLI、Goose）；同目录 `/` 的 Codex 常驻 app-server 不能算，读不到 cwd 时只有命令行明确提到源路径（或 Windows 取不到 cwd）才保守视为相关。预览的 `harness-running` 结果同时带回完整预览字段，所以第一次就能弹警告并列出 PID。
- 文件夹迁移的适配器只写**路径字段/路径键**：Codex 覆盖 `config.toml` 的 `[projects."…"]` / `[hooks.state."…"]` 表头键、`.codex-global-state.json` 与 `.codex-global-state.sqlite` 的 `settings`、最高版本 `state_N.sqlite` 的 `threads.cwd` / `project_roots.path`、这些线程指向的 rollout JSONL；Claude Code 覆盖 `~/.claude.json` 的 `projects` 键与 `projects` 内的路径字段（少数已知顶层键如 `githubRepoPaths`；其余字段原样保留，不整份重写）、`~/.claude/projects/<编码路径>/`（改 `sessions-index.json` 与 JSONL）以及 `~/.claude/history.jsonl`。映射统一用 `remapPath`（Windows 的反斜杠与大小写按现有 DSH 规则），Claude 项目目录名是 `[A-Za-z0-9]` 以外的字符全换 `-`，与 DSH 的 `projectKey` 不是同一算法。**Claude 目录名有损**（`/a/b` 与 `/a-b` 同编码），所以归属必须用 `sessions-index.json` 的 `originalPath` 或 JSONL 的 `cwd` 确认，确认不了就不动。每个适配器先产出可序列化的计数与 `apply(tx)`；目标路径在 `.claude.json` / Claude 项目目录 / Codex 的 `threads`、`project_roots`、全局状态键里已有记录时抛 `harness-conflict`，先拒绝，不能合并。SQLite 的线程与项目根用逐行主键（`id` 或 `rowid`）更新与回滚，不能按 `WHERE cwd = ?` 批量往返。OpenCode 等其它 Harness 目前只参与运行检测、不改路径设置；格式变化时宁可拒绝也不猜。
- `move` 的顺序固定为：适配器 plan 写外部配置文件/改名 Claude 项目目录/注册 SQLite undo → 用一次 `rename` 移动项目文件夹（`EXDEV` 直接拒绝 `target-cross-device`，不做复制后删源，避免留下两份或半份）→ 用 `applyWorkspaceMove` 搬源子树里没有独立工作区登记的深层项目（备份在 `<stamp>-extra/`；这类会话没有工作区记录可重索引，结果 `reindexed` 一律为 `false`，必须重启 DSH）→ 深层工作区到浅层依次调用 当前排他操作的 `move`（共用同一 `stamp` 与 `backupDir`）→ `tx.commit()`。同一持久化根的迁移互斥。落盘前复核开关、路径、会话运行状态及日志版本。任一步失败先搬回项目文件夹，再由 `FileTransaction.rollback()` 逆序恢复登记工作区、深层项目和第三方数据。每个项目从原件备份还原，只清理本次创建的会话目录。外部文件或数据库行出现并发修改时保留外部版本并报告冲突。
- 浏览器侧的拖放必须与 DSH 原生的同父级排序共存。`installWorkspaceTreeDrag` 在 document 捕获阶段旁听 `dragstart`/`dragover`/`drop`，在 window 捕获阶段听 `dragend`；用与工作区状态同一套 `workspaceParentMap` 比较源与目标最近的已登记祖先，**只有祖先 id 不同**才 `preventDefault` / `stopPropagation` 并提示；同父级（包括都没有已登记祖先的根级工作区）一概不接管，让 DSH 原生的 before/after 排序照常完成。目标的查找先 `closest('[data-row-key^="workspace:"]')`，再从事件目标向上找带 `--dsh-workspace-indent` 样式变量的组容器，在该容器里取第一条 workspace 行；不能沿共同祖先一路 `querySelector` 到整个应用根——输入框和主区域也能通过共同根“找到”侧栏。`drop` 发起 `previewWorkspaceTreeMove`，弹窗确认才发 `moveWorkspaceTree`；工作区菜单的「移动到目标文件夹」走 `previewWorkspaceFolderMove` / `moveWorkspaceFolder`，表单拆成父目录与文件夹名，浏览按钮复用 `uiWorkspace.pickDirectory`，确认前同样只预览；`dragend` 在最后一次 dragover 已 armed 且 `dropEffect !== 'none'` 时补一次同样的预览，drop 后立即清状态避免双开。弹窗/DOM 提示会随开关即时失效，所有监听、高亮 class、React root 与提示节点在 effect 清理时移除。
- **拖动引用只借用宿主的行与芯片，不自建一套引用**。侧栏的行带 `data-row-key`（`session:<id>` / `workspace:<id>`）而且本来就可拖（排序），所以在文档层旁听 `dragstart` 就能知道拖的是谁；落点只认 `[data-composer-card]` 与 `[data-composer-seat]`，因为拖动期间宿主已经在文档层接住了所有落点，不自己划范围就会把整页都当成落点。拖动的 `effectAllowed` 是宿主设的：工作区行是 `move`，会话行在可排序时是 `copyMove`、不可排序时是 `copy`。0.3.0 起会话行还写专属 MIME `application/x-dsh-session`（不可排序的会话行只有它，不再有 `text/plain`），识别时优先读它、再退到 `text/plain`；普通纯文本拖动仍只认前两种 `effectAllowed`，避免把选中文字当成行。
- **0.3.0 的宿主自己也会接会话拖动**：`ui-reference` 在可接收的输入框卡片上盖一层 portal 到 `document.body` 的 `[data-drop-zone]` 浮层，松手时自己插一条会话引用。浮层在 DOM 上不属于任何会话，所以「这一格是谁的」用 `document.elementsFromPoint(x, y)` 取最上层非 `[data-drop-zone]` 元素，回溯 `[data-composer-card]`、本会话的 `[data-conversation-session]` 与 `[data-composer-input][contenteditable="true"]`；判不出来就放行给宿主。旧宿主没有 `elementsFromPoint` 时退回原来的矩形判断。插件开启时由插件在捕获阶段截住自己那格，否则宿主的插入会绕过本插件的开关、条数上限与提示（第 4 条会话引用会让宿主在 `agent/pre-step` 以 `SESSION_REFERENCE_TOO_MANY` 终止整个回合）；插件关闭时这个监听根本不挂，宿主的原生拖放照常工作，这是宿主功能，不受本插件开关控制。
- 拖动事件一律在**捕获阶段**听。React 把合成事件挂在根容器上，行为组件里只要有一处 `stopPropagation`，冒泡到 `document` 的 `dragover`、`drop` 就没了；捕获阶段在目标之前跑，谁都拦不住。同一原因还带来第二道保险：宿主的排序逻辑靠 `dragend` 提交最后一个标记，我们也在 `dragend` 里按「最后一次 `dragover` 落在卡片上」补一次插入，并用 `dropEffect` 区分松手和按 Esc 取消。第三道保险在 `drop` 里读 `dataTransfer`：会话行优先读 `application/x-dsh-session`，再读 `text/plain`，宿主给会话行写裸会话 id、给工作区行写裸工作区 id，所以就算没赶上 `dragstart` 也能在落点上认出这一行。
- 会话引用用宿主的 `dsh-session:` 语法（`@[标签](dsh-session:base64url(JSON.stringify(id)))`，标签里的反斜杠与 `]` 要转义），宿主在 `agent/pre-step` 里解析并校验规范编码。客户端本地编码是为了让落点同步完成：`dragstart` 里算完载荷，落点时不再查异步数据。这条路径因此与宿主的线格式耦合，`test/drag-reference.test.mjs` 用固定向量守住，DSH 改编码时那条用例会先红。
- 工作区在宿主里没有可解析的引用语法，所以芯片的模型侧文本是「目录引用 + 名字与 ID 注记」：`@/abs/path/ (workspace: 名字, workspaceId: id)`。带空格的目录写成 `@"…/"`，引号在这里必须闭合：`formatFileMention` 给目录留的开引号是「还在输入」的状态，不是一条能用的引用。
- 芯片的模型侧文本由宿主的 `reference` 源序列化，源缺席时插进去的芯片会让整条消息发不出去。所以这个功能的能力门是 `ctx.remote.fileReferences.list` 与 `ctx.remote.sessionReferenceResolver.candidates` 同时存在；缺一个就整体不提供落点，跟 `@` 菜单一起失效，不做降级芯片。
- 插入走 `conversation.input.for(ctx.sessions.scope(id))` 的 `SessionInput`：0.3.0 起优先 `canInsertReferences()` → `focus()` → `addReferences([ref])`（与宿主自己的会话拖放一致，先 focus 恢复草稿光标；它会保留选中的文字并拒绝提交中的草稿）；`canInsertReferences()` 为 false 或 `addReferences` 返回 false 时 `notify('error', …)`。旧宿主没有这对方法时回退 `insertReference(ref, caret)`：caret 拿 `captureInsertion()` 的 `draftRev`、收成选区末尾的一点；再没有门面才用 `inputActions.insertText` 放纯文本，那条只给精简 profile 兜底，不是芯片。
- 一条消息最多 3 个会话引用，这是宿主 `maxReferences` 的默认值（也是上限），超了会让 `agent/pre-step` 在用户消息之后终止整个回合，所以在插入前就挡住。客户端只数得清草稿里已有的会话芯片，用户手打的 mention 数不到，这是有意的启发式。
- 不支持「替换掉 DSH 自带的 `ui-workspace`」这条路：加载器 patch 的 `name` 是校验而不是覆盖，改自带 UI 要 `disabled: true` 再插入本地副本，代价远大于收益；只改记录的目录迁移放在设置页，移动磁盘文件夹的菜单项通过 `contextMenus` 注册。
- **工作区状态是浏览器侧对宿主工作区行的补充显示**：宿主没有给工作区行留客户端槽位（`sidebar.workspaces.session.row.action`、`sidebar.session.row.*` 只属于会话行），所以插件观察 `[data-row-key="workspace:<id>"]` 的宿主行，在 hover 操作区（最后一个子节点）之前插入自己的节点，用独立 React root 渲染宿主的 `StateDot` 与 `Tooltip`（`@deepseek-ai/dsh-client-ui-primitives`，缺包时退化成本地点）。数据只读宿主客户端快照：`workspaces.list` 的 `items`/`archivedSessionIds`、`sessions.list`（运行中的子代理要读 `projectionsBySession[id].values.subagentCatalog` 才数得到）、`uiSession.sessionStatus`（Map）；点击打开会话走 `uiWorkspace.openSession`。这些服务放在独立的 `ctx.inject([...])` 子上下文里：精简 profile 缺任一个时只是不显示状态点，不拖垮其它功能；子上下文随插件卸载释放，观察者、订阅、React root 与补的节点都由 `installWorkspaceStatusButtons` 的清理函数回收。
- 工作区状态按**注册路径**汇总，不按当前分组模式或展开状态：对每个工作区用与 DSH Workspace Tree 的 `owningParentFolder` 相同的规范化规则（Windows 盘符/UNC 忽略大小写，其他路径区分大小写，反斜杠换正斜杠、去尾斜杠）找最近的已注册祖先，子孙工作区的会话都算给祖先；折叠着的子工作区一样参与。每个会话只取会话行的主状态：待处理交互（`approval` / `plan-review` / `question`）> 运行中（`running` 或 `runningSubagentCount > 0`）> 未读完成（`completionFailed` 是 error，否则 done）。空白会话、`origin: 'subagent' | 'side'`、已归档会话和未分组桶（`workspace:` 空键）不参与。
- 一个工作区行只画一个聚合状态点，优先级固定为 **待用户处理 > 失败 > 运行中 > 未读完成**（一屏只能画一个，前两档要用户动手）；同类里取 `updatedAt` 最大的会话作为点击目标，`updatedAt` 并列时按会话 id 定序。悬停说明列出各状态的会话数并写明点击会打开哪个会话；点击只调 `openSession` 并 `stopPropagation`，不冒泡到工作区的展开/折叠。任何状态变化、语言切换、配置开关或宿主重建行都会重新对齐，没有状态/关掉功能/行被移除时把补的节点连同 root 一起卸载。
- 宿主版本要求与依赖解析方式见[运维文档](operations.md#运行形态与环境)。

## 技术选型与取舍

- **一个包而不是三个**：否决三包并行——三次挂载、三个服务、导航三页、配置三处。代价是 `client.js` 变大，合并层要自己写契约测试。
- **Typert Remote 而不是自建通道**：沿用宿主已有的远程方法协议，浏览器侧 `ctx.remote.ohMyDsh.*` 直接可用；否决 HTTP/IPC 自建。
- **Schemastery schema 而不是手写校验**：与宿主设置页共用同一套投影与写入机制。
- **单文件交付**。Host 直接使用 ESM 源文件，浏览器以 esbuild 合并源码和样式，产物入库使索引安装和本地链接都无需构建。
- **jsdom + React 18 真实渲染**：候选条、开关、设置页的行为用点击验证；否决只做字符串快照。
- **迁移只重压头部帧**：见「宿主 API 约定」；否决重写整份日志，也否决「删工作区再重建」（会丢顺序、置顶与归档状态）。
- **拖动引用的会话引用在客户端本地编码**：否决「落点时调宿主解析」——那要一次异步往返，`insertReference` 的 span 会在等待期间失效；也否决「自己定义引用语法」，模型与宿主只认 DSH 那套。
- **备份而不是删除**：旧项目目录整目录挪进 `~/.dsh/backups/workspace-move/<时间戳>/`。迁移改的是用户唯一一份历史，可回退比省磁盘重要。

## 验证与门禁

开发依赖跟着支持的 DSH 版本走：`@deepseek-ai/dsh-typert-protocol` 与 `@deepseek-ai/schemastery` 都是 0.3.0 线（`@deepseek-ai/cordis` 只是满足 protocol 的 peer，运行时用宿主那一份）。运行时插件本身不打包这些依赖，Host 通过 `lib/shipped.js` 从 DSH 安装目录解析，浏览器半边用宿主模块表；开发依赖还包括构建器与静态检查工具。

```bash
npm install
npm run build # 浏览器源码、样式或共享契约变化后生成并一并提交 client.js
npm test
npm run check
python3 -B test/test_migrate_profile.py # 旧配置迁移、预检与失败恢复
```

依赖齐备后日常执行 `make check-fast` 核验浏览器产物和架构。完整验收用 `make -j3 verify` 并行运行上面后三项，任意一项失败都会令命令失败。需要更新浏览器入口时先单独运行 `npm run build`，避免写入与读取并发。

`npm run check` 要求 Python 3。重新生成并逐字核对浏览器产物，遍历生产源码、工具和安装资源。用语法树检查模块方向、循环、未声明变量、传输与注入越界、平台事件、视口和本地迁移依赖。校验包导出、安装开关、图标和双语元数据。禁止按历史基线跳过违规。新目录或入口先确定职责，再更新检查及正反例。静态检查不能证明异步结果归属，需配合 `client-data`、组件和宿主行为测试。改布局时在隔离宿主夹具中检查桌面、触屏窄窗、缩放、长文本、键盘导航和滚动到底后的按钮。

`service` 用 Cordis 与 Typert 实际装配控制器，核对每个声明方法都已注册。`merge` 比对浏览器与 Host 参数、结果的 JSON Schema，并覆盖挂载失败清理、会话切换和设置状态变更。候选按日志序号在 Host 去重，浏览器仅保留当前槽位的结果。

纯函数用例覆盖时段、状态、候选与工作区树路径规则；`shipped` 验证从安装目录锚点解析包根与 `exports` 子路径（`@deepseek-ai/dsh-tools/pipeline` 就靠这条路）。`peak-valley-host`、`agent-tools`、`session-creation`、`session-messaging`、`workspace-move`、`workspace-tree-move` 验证宿主行为：按 Agent 的工具准入与生命周期清理，任务归属、首条消息、权限、取消和重试，峰谷直走 `agent.model.select` / `agent.model.current` / `turnBoundaryOf` 与新 effort 判定；消息的目标解析、回复通道、跳数上限、等待恢复期间取消或归档以及 `messageId` 回执；迁移部分覆盖项目目录编码与真实目录名对照、只改头部帧、断尾拒绝、拒绝场景、成功迁移、目标已有同 id 会话、写记录失败回滚、宿主端口的索引对齐（含 header 补齐、形状预检不留下半套状态）、运行中会话拒绝与空闲会话放行（含 `agents` 缺席时的保守退避）。`workspace-tree-move` 用临时目录和最小 SQLite 库验证路径前缀、Codex / Claude 适配器（含目标冲突拒绝、Claude 目录名有损时的归属确认、非路径文本不改）、文件事务、运行中的 Harness 检测（含 Windows `.exe`）、整子树预览与迁移（含没有独立工作区登记的深层项目）、完整目标路径（父目录 + 改名）预览与迁移、目标校验、DSH + 外部记录一起更新、中段失败的全链回滚与产物备份；`workspace-tree-client` 用 jsdom 验证跨树 dragover 接管与目标提示、确认前不调用 move、同父级不抢 DSH 排序、往自己子目录拖被拒绝、harness-running 名单与重新检测、工作区菜单的父目录/名称表单与预览、开关关闭与 `dragend` 兜底。`peak-valley-client`、`peak-valley-interaction`、`drag-reference`、`workspace-status`、`workspace-tree-client`、`merge` 在 jsdom 中验证界面，包括工作区板块的列表、禁选与确认迁移，以及按宿主的拖放流程派发事件后落成的引用文本、自引用与条数上限的拒绝、关掉开关后不理会拖动、`canInsertReferences` / `addReferences` 的新入口、会话 MIME 与 `elementsFromPoint` 的命中判断；`workspace-status` 另外验证按路径向祖先聚合、优先级与点击目标、点击不冒泡、归档/空白/子代理口径、语言与配置立即刷新、宿主重建行后的重挂以及卸载清理。仓库没有 lint、类型检查或 CI 配置。

## 常见改错方式

- 给 `apply` 的配置再做一次 `Config(config)`，插件直接加载失败。
- 新字段忘了 `.volatile()`，设置页能显示但写不进去。
- 继续用 `ctx.tools.register(tool, { when })` 写准入：0.3.0 会忽略 `when`，工具出现在所有 Agent 里；要按 Agent 注册，并记得在开关、计划模式和 Agent 生命周期事件上重算。
- 修改共享契约后忘记重新生成 `client.js`，会导致装包后前后端协议不一致。
- 槽位 id 没挂 `oh-my-dsh.*` 前缀，或 `settings.section` 注册了第二页，导航里出现重复入口。
- 只改中文字典，英文界面缺文案。
- 只靠 `drop` 给拖动引用收尾：宿主的排序在 `dragend` 里提交最后一个标记，`drop` 不保证送到，用户看到的就是「拖了半天什么都没进输入框，行却换了位置」。
- 一声不响地忽略一次拖动：能力门缺席、行对应的记录已经不在快照里、草稿刚好变了，都要在提示条或提示信息里说出来，否则用户只会以为功能没生效。
- 给拖动引用做一个「宿主源缺席时的降级芯片」：芯片没有序列化器，整条消息发不出去。
- 拖动引用落点时用 `inputActions.insertText` 插芯片：它只认纯文本，插完是一条死文字，不是引用。
- 为了让峰谷「立即生效」去改 `agent/request`，被宿主判成路由冲突。
- 迁移时重压整份日志，或只改日志头部而忘了把文件挪到新目录的项目键下——后者会话还在，但宿主扫描不到，表现为「工作区的会话全没了」。
- 直接改 `~/.dsh/storages/workspace.json` 而不对齐运行中的宿主：下一次工作区改名会把旧路径写回去，甚至按旧索引剔掉会话。
- 迁移完不重启还继续在工作区里改名、归档会话：`mutate()` 会按旧索引把会话从工作区里剔掉（`reindexed: false` 时尤其要注意）。
- 按当前展开状态或 DOM 嵌套算工作区状态：折叠的子工作区没有行可查，树形分组的 DOM 嵌套也不等价于注册路径；从 `workspaces.list` 的 `path` 与 `sessionIds` 算才是事实。
- 汇总工作区状态时把归档会话、隐藏的 subagent/side 会话或未分组会话算进去，或忘了父会话的 `runningSubagentCount`（子代理在跑也是 ongoing）。
- 只插工作区状态点不清理：行被宿主重建、功能被关掉或插件卸载后要卸载 React root、移除补的节点、断开 `MutationObserver` 与所有订阅；React root 用 `react-dom/client` 的 `createRoot`（React 19），不要再依赖 `ReactDOM.createRoot`。
- 工作区文件夹迁移只改 DSH 记录而忘了磁盘目录、或只搬目录不改 Codex / Claude Code 的路径：DSH 记录、项目文件夹和外部适配器的路径必须同批更新；`workspace-tree-move` 的预览/执行使用同一份计划，执行失败时按「文件夹搬回 → DSH 记录反向 → 文件事务回滚」恢复。也不要把 `workspaceMove.enabled` 拿来挡第二条入口：两种迁移各自通过 `records.exclusive` 校验自身开关。菜单入口的完整目标路径不要退化成「目标父目录 + 源名字」——用户就是靠改最后一段来重命名。
- 在文件夹迁移的 drag 里只要 `parents.get(source) !== parents.get(target)` 判断跨树，忘了 DSH 的根级工作区 `parents.get` 都是 `undefined`（同属隐式父级的兄弟）：这样会把所有根到根的排序误接管，失去原生排序。目标查找也只能在带 `--dsh-workspace-indent` 的组容器里找 workspace 行，不能沿整棵祖先链 `querySelector`。

## 开发历史

- 2026-12-23：工作区文件夹迁移新增「移动到目标文件夹」菜单入口。侧栏工作区右键/⋯菜单通过 `contextMenus.register({ target: 'workspace' })` 加一项，表单拆成目标父目录与文件夹名，浏览复用 `uiWorkspace.pickDirectory`；确认前只预览。Host 的 `buildPlan` 支持完整 `targetPath`，新增 `ohMyDsh/previewWorkspaceFolderMove` / `ohMyDsh/moveWorkspaceFolder` 两个 Remote；它与拖动入口共用同一套 DSH/Codex/Claude 同步、运行检测、备份与回滚，开关仍是 `workspaceTreeMove.enabled`。
- 2026-12-25：修正迁移的活会话判定。原实现把 `sessions.list()` 的**已 attach 会话**都算「正在运行」，于是被定时任务唤醒过一次的空闲会话（回合已结束、`status` 是 `idle`，但 Agent 不会卸载）会让工作区永久无法迁移。改成只认 `ctx.get('agents').get(id)?.status === 'running'`（与宿主 `dsh-api-session-controller` 的 `summaryFor` 同口径），口径收在 `lib/workspace-move/sessions.js` 供两个入口共用；`agents` 缺席时退回旧行为。空闲会话不挡迁移，但写句柄仍钉着旧目录（实测 `appendLines` 按句柄 header 现算路径，旧目录搬走后 append 报 ENOENT），所以迁移结果新增 `resident`、工作区列表新增 `residentCount`，两处界面都要求先重启 DSH 再继续使用这些会话。`npm run check` 同时补上 `lib/workspace-move/` 其余模块。
- 2026-12-23：新增工作区树迁移（`workspaceTreeMove.enabled`，默认开）。宿主先只读预览再确认执行：跨父树拖动被浏览器捕获，校验目标、子树路径映射、活动 DSH 会话与第三方 Harness；确认后移动项目文件夹，同时更新 DSH 工作区记录与会话日志、Codex 的配置 / 全局状态 / SQLite / rollout，以及 Claude Code 的 `.claude.json` / 编码项目目录 / 会话索引 / history，失败按逆序回滚并保留备份。新增 `ohMyDsh/previewWorkspaceTreeMove`、`ohMyDsh/moveWorkspaceTree` 两个 Remote；`workspaceMove` 增加不检查开关的 `moveUnchecked` 并让树迁移共用一个备份时间戳与同一套 DSH 内核。同父级（包括根级工作区）仍交给 DSH 原生排序。
- 2026-12-18：按 DSH 0.3.0-rc.3 复核接口与实现。输入历史改为 DSH 内置（官方处理器先运行并 `preventDefault`），删除 `lib/history/`、`history` 配置 / 设置 / remote 方法 / `ohMyDsh/history`，旧配置字段被忽略；峰谷动态改用 `agent.model.current()` / `agent.model.select()`（避免 `sessionController.selectModel` 改全局默认模型）、`turnBoundaryOf` 判轮次、effort-only 手动接管；消息工具改用官方两段正文、`messageId` 回执并去掉 `sessions.flush`，`resolveAgent` 与取消赛跑且回来重查归档；会话创建用公开的 `overrideOf` / `config.policy` 和 `permissionPresets.set`；拖动引用优先 `canInsertReferences` → `focus` → `addReferences`，并支持 `application/x-dsh-session` 与 `elementsFromPoint`；工作区迁移的 reindex 改为完整预检（含从计划 header 补齐）后再写并回读验证。
- 2026-11-12：单提交 `93ef922` 把三个插件合并成一个包。Host 三个服务合成 `ohMyDsh` 一个；浏览器侧一次 `$mount`；槽位统一 `oh-my-dsh.*`；配置分三段并各加 `enabled`；新增 `history.limit`（来源：提交与 CHANGELOG）。
- 2026-11-12：三个设置页合成一页、开关统一成胶囊控件、输入历史只收 `user` 来源；这部分改动 2026-11-14 20:06 提交（`97cd3dd`、`90c1d78`；来源：提交记录，对应[产品文档](product.md#产品发展历史)的三条反馈）。
- 2026-11-26：新增会话间消息。用户问「一个会话能不能给不是自己创建的会话发消息」，确认 DSH 的 `send_message` 只认同一个 subagent 树、普通会话之间没有可放宽的设置后，在插件里补了一条通道：`message_session`，授权投影区分「用户发起的回合」与「relay 触发的回合」，中继 8 跳、单回合 4 条封顶。
- 2026-11-24：新增工作区目录迁移。起源是改工作区目录的需求：先查清 DSH 把「会话属于哪个工作区」拆成三处状态（项目目录名、日志头部 cwd、工作区记录 path），再定下「只重压头部帧 + 备份旧目录 + 失败回滚 + 活动会话拒绝」的做法，并把它放进插件自己的设置页；当时侧栏工作区菜单没有接入插件的扩展点。
- 2026-11-28：新增拖动引用。用户要求「允许拖动会话或工作区至输入框，表现为一个引用」，并明确工作区引用要带名字、路径与 ID、会话引用用原生引用。做法是旁听侧栏行的 `dragstart`、在输入框座位里接住落点、用 `insertReference` 插芯片；会话走 `dsh-session:` 语法，工作区写成目录引用加名字与 ID 注记。
- 2026-11-29：用户反馈「好像没能拖到输入框中，似乎被手动排序相应优先了」。原来的实现只靠冒泡阶段的 `drop` 收尾，而宿主的排序在 `dragend` 里提交最后一个标记，所以拖动事件漏一环就表现为「什么都没插进去，行却换了位置」。改成捕获阶段监听，并补上 `dragend` 与 `dataTransfer` 两道兜底；取不到载荷时把原因写进提示条和提示信息，不再一声不响。
- 2026-12-14：Host 半边迁移到 DSH 0.3.0-rc.1。三处 `ctx.tools.register(tool, { when })` 改成 `AgentToolRegistry` 的按 Agent 注册（新增 `lib/agent-tools.js`），并补上开关、计划模式、Agent 生命周期上的重算与清理；`ctx.agents.isOwnedBy` 被 0.3.0 删除，改用 subagent 树根判定；`engines.dsh` 改成 `^0.3.0-rc.1`。同一轮核对确认 `sessionProjections.register` + `stateOf`、`sessionTitle.config`、`sessionQuery`、`sessionController.resolveAgent`、`workspaceRegistry`、`workingDirectory`、`llm.prepareCall`、`typert.register`、`ctx.plugin(Class)` 在 0.3.0 仍成立。
- 2026-12-14：浏览器半边迁移到 DSH 0.3.0-rc.1。模型目录改用 `remote.models.catalog()`（原 `remote.session.modelCatalog()` 已移走），客户端注入的服务名同步成 `remote.models`；候选采纳后的还焦点改走 `conversation.input.for(actx).focus()`；折叠板块的 `inert` 写成 React 19 认的形式；用 `cordis_inspect` 的 client Slots 实查四个槽位的注册参数与标准 prop，并处理宿主 0.3.0 新增的会话拖动落区与拖动引用重叠的问题。
- 2026-12-17：新增工作区状态（`workspaceStatus.enabled`，默认开）。宿主的工作区行没有客户端槽位，所以在 `client.js` 里用 `MutationObserver` 给 `[data-row-key="workspace:<id>"]` 补状态按钮；数据取 `workspaces.list` / `sessions.list` / `uiSession.sessionStatus` 三个客户端快照，按注册路径把子孙工作区递归汇总到祖先，优先级为待用户处理 > 失败 > 运行中 > 未读完成，点击走 `uiWorkspace.openSession`。复用了宿主的 `StateDot` / `Tooltip`（缺包时退化），并新增独立的 `ctx.inject` 子上下文保证缺服务时不拖垮其它功能。

## 待确认

- 根级工作区没有已登记的父工作区，按 DSH 的父节点算法它们彼此就是同父级兄弟；根到根拖动仍保留原生排序，不弹迁移。侧栏菜单的「移动到目标文件夹」已经能给根级工作区改名或换目录；是否还要给拖动本身加一种手势，待用户确认。
- 宿主的侧栏工作区行没有可供插件挂载的客户端槽位，工作区状态目前依赖宿主 DOM 的 `data-row-key="workspace:<id>"` 与「最后一个子节点是操作区」这个结构。是否向宿主申请一个工作区行 trailing 的正式槽位，替代 DOM 补充与 `MutationObserver`？
- `workspaceRegistry` 的内存索引字段不是公开 API：DSH 改结构时迁移后的即时对齐会静默退回「需要重启」。是否值得在宿主侧提一个正式的 reindex 接口？
- 迁移只改日志头中的 cwd，不改事件帧；`workingDirectory` 的选择投影在会话有 `workspace-root/change`（worktree、`cd`）时会以事件为准，旧目录仍然存在时可能继续指向旧路径。这是否需要迁移前提示或单独处理，待确认。
- 计划模式的 pending 选中（用户在回合中途打开计划模式、还没落到 `plan/mode`）没有对外事件；当前只在该状态落盘后的 `plan/mode` 事件上重算，所以那一小段时间里工具仍可能对下一步可见。旧 `{ when }` 每一步现算时是立刻隐藏的，是否需要额外的公开事件要问宿主。
- `ctx.sessionTitle.config` 在 0.3.0 是运行时存在的字段，但类型里标成 `private`；插件用它读回退标题的长度上限。若宿主把它真正私有化，这里会先坏。
- 是否引入 lint、类型检查与 CI；目前门禁覆盖测试、架构、资源和生成文件一致性。

## 不写在本文档的内容

- 产品定位、能力边界与误解：见[产品文档](product.md)。
- 安装卸载、版本兼容、设置迁移、发布回滚与排障：见[运维文档](operations.md)。
- 面向用户的安装与字段表：见 [README](../README.md)。

## 组件间距归属与验证

组件定义并实现边框到内容的内边距。调用方只选择组件提供的紧凑、嵌入等语义形态，不穿透子组件改写留白。直接父布局分配可用空间、对齐起点和相邻项间隔，优先用 `gap`。普通控件根默认不自带外边距。确因自身行为需要外部空间的组件自行声明，注明原因，父级不重复补偿。

新增组件无需登记组件名。检查器从页面、视图生成代码和样式规则推导控件归属，检查跨文件内边距覆盖和普通根节点的非零外边距。确实依赖外部空间时，在规则前用 `@layout-outer` 注释说明原因。运行时生成的选择器、间接样式和真实渲染仍需在页面核对。

运行 `npm run check` 检查间距边界。静态检查只覆盖可识别的控件与显式声明。另用长文本和空状态核对单放、组合、隐藏首末项、窄屏换行与点击区域，不把同名选择器直接认定为缺陷。
