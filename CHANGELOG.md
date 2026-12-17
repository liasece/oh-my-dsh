# 变更记录

## 未发布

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
