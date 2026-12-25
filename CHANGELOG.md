# 变更记录

## 未发布

- 浏览器按功能拆分源码，统一读写宿主数据。切换会话、连续编辑、重连或卸载时丢弃过期结果。模型列表读取失败可重试，迁移后刷新会保留尚未重建索引的新路径。
- 统一缩放、短窗口下的浮层定位和内部滚动。保持单文件浏览器入口，安装方式不变。
- Host 在入口装配工具与服务。两类迁移按持久化根互斥，开关保持独立。候选随控制器释放，同一步工具调用重放复用结果。
- 增加全项目架构、安装资源与生成文件一致性检查。

## 0.2.0

适用于 DSH `^0.3.0-rc.1`。仍使用 DSH 0.2 的用户请保留插件 0.1.0。升级后，输入历史由 DSH 自带的输入框处理。

- 修复侧栏「移动到目标文件夹」预览和执行方法漏注册。迁移会复核源日志、活动会话与目标，失败只撤销本次操作，保留目标原有会话和外部并发修改。修正 Windows 路径比较、深层项目重启提示、Codex 与 Claude Code 配置改写范围。
- 修复峰谷模型校验期间切换回合、关闭功能或卸载后仍可能改模型的问题。手动换模型只关闭当前会话。候选按会话与回合隔离，关闭后取消生成。链接安装从宿主解析运行时依赖。
- 创建会话在等待审批后重新确认项目和权限。会话消息拒绝按标题给自己发送，收件后限制回复目标，投递失败归还本回合名额。
- 修正设置页加载与只读状态、窄窗口长标题和路径、独立菜单样式、弹窗键盘导航和拖动落点。关闭或替换预览后，过期结果不再弹回。
- 旧配置迁移脚本的 `--dry-run` 现在只做预检。两份配置均通过校验才开始写入，第二份替换失败会尝试恢复第一份。

- 修复工作区迁移把「会话被加载」当成「会话正在运行」：被定时任务唤醒过一次的空闲会话（回合已结束、状态回到 `idle`，但 Agent 不会自动卸载）会让它的工作区永久无法迁移，设置页的「修改目标目录」一直灰着，侧栏拖动与「移动到目标文件夹」也被 `live-sessions` 拒绝。判定改走宿主的 Agent 状态（`ctx.get('agents').get(id)?.status === 'running'`，与 `dsh-api-session-controller` 的 `summaryFor` 同口径），两个入口共用 `lib/workspace-move/sessions.js`；`agents` 服务缺席时退回「已加载就算在跑」的保守口径。空闲会话不挡迁移，但它们的写句柄确实还钉着旧目录（日志路径按句柄持有的 `header.cwd` 现算，旧目录搬走后下一次 append 会 ENOENT），所以迁移结果用新增的 `resident` 列出这些会话，设置页与迁移弹窗都要求先重启 DSH 再继续使用；工作区列表另加 `residentCount`，`liveCount` 的含义收窄为「正在跑回合的数量」。`relocate_workspace` 的描述与输出同步，`npm run check` 补上 `lib/workspace-move/` 其余模块。

- `message_session` 改为立即投递：从 `agent.followup`（`next-turn` 队列，等收件方当前回合彻底结束才读）换成 `agent.steer`（`next-step` 队列，收件方下一个 step 边界就读取，卡在 `wait_agent` 时会当场醒来）。这条路径的延迟是数量级的——实测一条消息在 `next-turn` 里躺了 13 分钟才被投递，而协作会话一轮常跑几十分钟。与宿主 `session_send_message` 口径对齐，代价是不再承诺「忙时排队不打断」：消息可能插进对方正在进行的回合中段，并且该回合此后只能回给这个发送方。

- 新增工作区文件夹迁移（`workspaceTreeMove.enabled`，默认开）。把侧栏里的工作区行拖到另一个工作区树下时，先提示并显示只读预览，弹窗确认后才移动磁盘上的项目文件夹：源工作区连同全部已登记子工作区按路径前缀迁到 `<目标工作区目录>/<源目录名>`，并同步 DSH 工作区记录、会话日志头部、内存索引、Codex 的 `config.toml` / 全局状态 JSON+SQLite / `state_N.sqlite`（`threads.cwd`、`project_roots.path`）与 rollout JSONL，以及 Claude Code 的 `.claude.json` / 编码项目目录 / `sessions-index.json` / JSONL / `history.jsonl`。拖动目标工作区目录必须存在，菜单目标父目录必须存在且完整目标路径不能已存在；两者都不能落在源子树内、不能与已有项目或其它工作区撞路径；源子树有活动 DSH 会话时拒绝，检测到 Codex、Claude Code 等已知第三方 Harness 正在使用源目录时列出 PID 并提示关闭后重新检测。只做同文件系统的一次 `rename`，跨盘直接拒绝（`target-cross-device`），不会复制后删源；源子树里没有独立工作区登记的更深项目也一起搬。执行前重新规划，任何失败按文件夹搬回、DSH 记录反向、文件/Claude 目录事务回滚与 SQLite undo 恢复；备份沿用 `~/.dsh/backups/workspace-move/`（外部原文件在 `harness-files/files/`，深层项目在 `<时间戳>-extra/`）。Claude 项目目录按 `sessions-index.json` 的 `originalPath` 确认归属（目录名编码有损，不能只按名字前缀），`.claude.json` 只改 `projects` 键与路径字段，不重写提示等非路径文本。同父级（包括根级工作区）的拖动仍交给 DSH 原生排序。新增侧栏工作区右键/⋯菜单「移动到目标文件夹…」：表单拆成目标父目录与文件夹名，只改名字即重命名，换父目录即移动，浏览复用宿主的目录选择器；点「检查并继续」先显示同一份只读预览，确认后才执行。它复用拖动入口的全部校验、同步、运行检测与回滚，也受 `workspaceTreeMove.enabled` 控制。新增 `ohMyDsh/previewWorkspaceTreeMove`、`ohMyDsh/moveWorkspaceTree`、`ohMyDsh/previewWorkspaceFolderMove` 与 `ohMyDsh/moveWorkspaceFolder` 四个 Remote；`workspaceMove` 的 DSH 迁移内核新增 `moveUnchecked` 供文件夹迁移复用且两个开关彼此独立。
- 按 DSH 0.3.0-rc.3 复核并收敛重复实现。**移除已失效的输入历史功能**：DSH 输入框自己的 ↑/↓ 召回（`recallHistory`）优先级更高，旧插件处理器实际抢不到按键，`history.enabled=false` 也关不掉它。现在删掉 `history` 配置段、设置板块、按键监听、`lib/history/` 与 `ohMyDsh/history` Remote 方法；旧 profile 保留的 `history` 字段会被忽略，使用 DSH 内置输入历史即可。
- 峰谷动态改走 `agent.model.select`（`agent.model.current` 读选择），不再调用会把全局默认模型也改掉的 `sessionController.selectModel`；写前按模型目录与 `resolveCallConfig` 校验并复查等待期间用户有没有改选择，用 `turnBoundaryOf().openTurnStartSeq` 判断正在进行的轮次（插件重载后也准确），只改 `reasoningEffort` 也算用户手动接管。
- `message_session` 的正文对齐宿主 `session_send_message`（`Session <发送方 id> sent a message: ` 加原文，两段 text block），结果改为 `{ sessionId, title, messageId }`：只确认收件箱接受，不再用 `sessions.flush` 声称已落盘；等待 `resolveAgent` 时与取消信号赛跑，恢复回来后重新检查归档/子代理。
- `create_session` 不再调用私有的 `approval.effectivePolicy`，改用公开的 `overrideOf(session) ?? config.policy`；非 `custom` 的权限预设改用 `permissionPresets.set`，补回 `auto` 的准入检查。
- 拖动引用接入 0.3.0 的输入门面：优先 `canInsertReferences()` → `focus()` → `addReferences([ref])`，旧宿主回退 `insertReference`；识别 `application/x-dsh-session`（不可排序会话行只有它），宿主叠层用 `elementsFromPoint` 先找顶层非落区元素，再确认是本会话可编辑卡片。
- 工作区迁移的内存索引对齐加固：先检查 `sessionPaths` / `headers` / `invalidSessionPaths` / `missingSessionPaths` / `entity.record` 形状，预检不过不写任何字段；缺的 headers 从迁移计划补；写后回读 `entity.path`、成员列表与 `getSessionHeaders()`，失败则诚实返回 `reindexed: false` 交给重启。
- 新增工作区状态。侧栏的工作区行标题后显示一个与会话行状态点一致的聚合状态点：按已注册目录路径递归汇总该工作区和所有子孙工作区的会话（无论「按工作区」还是「工作区树」分组），优先级为待用户处理 > 失败 > 运行中 > 未读完成；悬停列出各状态会话数与点击目标，点击直接打开最需要关注的会话且不触发展开/折叠。子代理运行中、归档/空白/隐藏会话的口径和会话行一致。配置新增 `workspaceStatus.enabled`（默认开），设置页新增「工作区状态」板块；状态点用复用宿主 `StateDot` 的独立 React root 补在宿主工作区行 DOM 上（宿主没有工作区行槽位），随快照、语言与开关刷新并在卸载时清理。
- 适配 DSH 0.3.0-rc.1（`engines.dsh` 改为 `^0.3.0-rc.1`）。三个 agent 工具（`create_session`、`message_session`、`relocate_workspace`）从已被删除的 `ctx.tools.register(tool, { when })` 改成按 Agent 注册：普通顶层会话可见，子代理、计划模式与功能关闭时不可见，Agent 结束即清理，开关和计划模式变化会立刻重算。`ctx.agents.isOwnedBy` 在 0.3.0 已删除，改用 subagent 树根判定。另外，`relocate_workspace` 在计划模式里也不再提供（迁移会写 DSH 记录，属于写操作）。开发依赖同步到 0.3.0 线（typert-protocol 0.3.0-rc.1、schemastery 3.20.0，并补上 protocol 的 cordis peer）。
- 浏览器半边适配 DSH 0.3.0-rc.1：模型目录从 `remote.session.modelCatalog()` 迁到 `remote.models.catalog()`；候选采纳后改用 `conversation.input.for(actx).focus()` 把焦点交回输入框（`inputActions.focus` 已删除）；折叠板块的 `inert` 写成 React 19 认的形式；宿主 0.3.0 自带的会话行拖放与本插件的拖动引用重叠，插件开启时由插件接手那一格，关闭时交还宿主。
- 新增会话互发消息。设置页的「会话消息」允许一个独立会话给另一个独立会话发消息，收件方用同一个工具回复；中继链最多 8 跳，单个回合最多 4 条，到顶后要求用户接手。agent 侧新增 `message_session` 工具，配置新增 `sessionMessaging.enabled`。
- 新增工作区目录迁移。设置页的「工作区目录」把一个工作区改到新目录，并把它的会话日志一起迁过去：只重压每条日志的头部帧，事件帧逐字节保留；旧目录进 `~/.dsh/backups/workspace-move/<时间戳>/`；有会话正在运行的工作区拒绝迁移；写记录失败时回滚。宿主新增 `ohMyDsh/workspaces` 与 `ohMyDsh/moveWorkspace`，agent 侧新增 `relocate_workspace` 工具，配置新增 `workspaceMove.enabled`。
- 新增 `create_session`。用户可以让 agent 在 DSH 侧栏创建独立会话并发送首条任务。默认沿用当前项目，可指定其他已有项目。设置页新增「会话创建」开关。
- 新增拖动引用。把侧栏里的会话行或工作区行拖到输入框，就落成一条引用芯片：会话引用用 DSH 原生语法，模型能读到那个会话最近的对话；工作区引用给出它的名字、目录和 ID。提示条说明松手会发生什么，指针停在会话正文上空时提示「放到输入框里就能引用」；自引用、超过 3 个会话引用、输入框正在发送、宿主缺引用源、这一行已经不在列表里，都在插入前拒绝并说明原因。拖动事件在捕获阶段监听，松手时再用 `dataTransfer` 和 `dragend` 各补一次，所以漏掉哪一环都不会一声不响。配置新增 `dragReference.enabled`。

## 0.1.0

- 合并三个插件为一个：`dsh-peak-valley-model` v0.20.0、`dsh-prompt-candidates` v0.3.1、`dsh-prompt-history` v0.1.0。
- 配置改成分段：`peakValley`、`candidates`、`history`，每段一个 `enabled` 总开关（`volatile`，写完即时生效）。
- Host 侧合并成一个 Typert Remote 服务 `ohMyDsh`，两个方法 `candidates` / `history`；浏览器侧一次 `$mount` 后注入。
- 候选条、输入历史、峰谷开关与设置页的槽位 id 统一成 `oh-my-dsh.*`。
- 输入历史新增 `limit` 配置（默认 100，1–200），原来固定 100。
- 峰谷动态的整段开关独立于按会话的 `sessions`：关掉总开关不动用户已有的会话状态。
- 设置页里的「功能开关」统一成胶囊开关（轨道 + 圆钮 + 文案），与输入框右侧的峰谷开关共用同一个控件与样式；不再是「已开启」文字按钮。
- 所有设置收进唯一一页「OhMyDSH」：三个功能各占一个板块，板块头就是开关；功能关闭时该板块折叠，重新打开即展开，导航里不再有三个插件页。
- 输入历史只召回用户亲手发送的消息：助手消息、子 Agent 的 `agent-message`、框架注入的上下文都不再进入召回列表，也不占召回条数。
