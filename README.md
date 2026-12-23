# OhMyDSH

OhMyDSH 提供峰谷模型路由、提示词候选、拖动引用、会话创建、会话互发消息、工作区目录迁移、工作区文件夹迁移和工作区状态。你可以在 DSH 里直接让 agent 开一个新会话，把任务交过去，再从侧栏接着聊；也可以让两个独立会话互相带话；还可以把某个项目改到新目录，让它名下的会话跟着搬过去；想连磁盘文件夹一起搬时，把侧栏工作区拖到另一棵树，或在工作区行菜单里选「移动到目标文件夹」，确认后才会执行。侧栏的工作区行会显示它和子工作区里会话的聚合状态，点一下就能打开最需要关注的会话。想把一个会话或一个工作区指给模型看，把侧栏的那一行拖进输入框就行。

输入框的 ↑ 输入历史已由 DSH 自带，不再由本插件接管，也没有单独开关（见[输入历史](#输入历史)）。

所有功能共用一个插件包和一页 **OhMyDSH** 设置，各有独立开关。

| 功能 | 做什么 | 界面位置 | 开关 |
| --- | --- | --- | --- |
| 峰谷动态 | 在配置的时段里把会话的**模型位**换成时段路由，时段外用另一条 | 输入框右侧的开关；设置 → OhMyDSH → 峰谷动态 | 输入框开关（按会话）+ 板块头的胶囊开关 |
| 提示词候选 | 回合结束后用当前模型生成几条候选，点一下填进输入框 | 输入框上方候选条；设置 → OhMyDSH → 提示词候选 | 板块头的胶囊开关 |
| 拖动引用 | 把侧栏里的会话行或工作区行拖进输入框，落成一条引用 | 输入框上方的一行提示；设置 → OhMyDSH → 拖动引用 | 板块头的胶囊开关 |
| 工作区状态 | 在工作区行显示它和嵌套子工作区中会话的聚合状态点，点击打开最需要关注的会话 | 侧栏工作区行的标题后；设置 → OhMyDSH → 工作区状态 | 板块头的胶囊开关 |
| 会话创建 | agent 按要求新开一个会话，并把首条任务交给它 | 对话中的 `create_session` 工具，结果出现在 DSH 侧栏 | 设置 → OhMyDSH → 会话创建 |
| 会话消息 | 一个会话把话带给另一个独立会话，收件方用同一个工具回复 | 对话中的 `message_session` 工具 | 设置 → OhMyDSH → 会话消息 |
| 工作区目录 | 把一个工作区改到新目录，并把它的全部会话记录一起迁过去；旧记录留在备份里 | 设置 → OhMyDSH → 工作区目录（agent 侧是 `relocate_workspace` 工具） | 板块头的胶囊开关 |
| 工作区文件夹迁移 | 把工作区拖到另一棵树，或从工作区菜单选「移动到目标文件夹」，确认后移动项目文件夹，并同步 DSH、Codex、Claude Code 的路径设置与会话记录 | 侧栏工作区行的右键/⋯菜单；侧栏工作区行之间的拖动；设置 → OhMyDSH → 工作区文件夹迁移 | 板块头的胶囊开关 |

## 安装

插件以 bundle 形式安装到当前 profile。在 DSH 会话里调用 `plugin_manager`：

```json
{ "action": "install_bundle", "target": "/path/to/oh-my-dsh" }
```

`target` 换成本机 checkout 的绝对路径。仓库是纯 ESM，不需要构建。

或者从自建插件索引 [liasece/dsh-plugins](https://github.com/liasece/dsh-plugins) 里安装 `oh-my-dsh`；索引按 commit SHA 记录版本，发布与回滚流程见[运维文档](docs/operations.md#升级发布与回滚)。

新装的 bundle 需要**重启 DSH** 才会加载（运行中的应用不能热加载新的 bundle 行）。之后改配置、开关功能都不需要再重启。

## 配置

配置写在 profile 的 `cordis.patch.yml` 里，每段各管一个功能。设置页能改的字段都是 `volatile`，写完即时生效。

```yaml
- id: oh-my-dsh
  name: oh-my-dsh
  config:
    peakValley:
      enabled: true
      timeZone: Asia/Shanghai
      peakWindows:
        - { start: '09:00', end: '12:00', provider: deepseek-account, model: deepseek-flash }
        - { start: '14:00', end: '18:00', provider: deepseek-account, model: deepseek-flash }
      offPeakRoute: { provider: deepseek-account, model: deepseek-flash }
      sessions:
        <session-id>: true
      lastToggle: { on: false, at: 0 }
    candidates:
      enabled: true
      maxSuggestions: 2
      historyMessages: 12
    sessionCreation:
      enabled: true
    sessionMessaging:
      enabled: true
    workspaceStatus:
      enabled: true
    workspaceMove:
      enabled: true
    workspaceTreeMove:
      enabled: true
```

### `peakValley`

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 整个功能的总开关。关掉后既不对齐模型位，也不响应手动换模型。 |
| `timeZone` | `Asia/Shanghai` | 判断「现在是不是峰时」用的时区；设置页可改，保存即时生效。 |
| `peakWindows` | 09:00–12:00、14:00–18:00 两段，路由同谷时 | 每段自带 `provider` / `model`。周末一律算谷时。默认两条路由相同，所以装好等于不切换，要到设置页把峰时那两段换成你的另一条路由。 |
| `offPeakRoute` | `deepseek-account` / `deepseek-flash` | 时段之外（含周末）使用的路由，`{ provider, model }`。 |
| `sessions` | `{}` | 按会话的开关状态。**默认不开**：新会话要自己打开。 |
| `lastToggle` | `{ on: false, at: 0 }` | 最近一次手动动作，用来决定新建会话继承「开」还是「关」。 |

官方 provider 有两个：`llm-deepseek-account` 注册 `deepseek-account`（桌面端账号登录），`llm-deepseek-api-key` 注册 `deepseek-official`（API Key 部署）。

### `candidates`

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 关掉后不再请求候选。 |
| `maxSuggestions` | `2` | 一次最多几条候选，1–5。模型可以给得更少。 |
| `historyMessages` | `12` | 送给模型的最近消息条数，1–40；最近的用户消息一定会带上。 |
| `maxOutputTokens` | `1600` | 候选请求的输出上限（推理模型的思考也算在内）。静态字段。 |
| `timeoutMs` | `25000` | 一次候选请求的端到端时限。静态字段。 |
| `provider` / `model` | 空 | 可选的路线覆盖；两者都填才生效，否则沿用会话当前模型。静态字段。 |
| `debug` | `false` | 把原始输出打到 Host 终端。静态字段。 |

### `dragReference`

`enabled` 默认是 `true`。关掉后输入框不再接受拖动过来的行；侧栏的行仍然可以拖动排序，已经插进草稿的引用不受影响。

### `sessionCreation`

`enabled` 默认是 `true`。关掉后，agent 无法继续创建会话，已经创建的会话仍能照常使用。

### `sessionMessaging`

`enabled` 默认是 `true`。关掉后 agent 拿不到 `message_session`；已经发出去的消息和两个会话各自的历史都不受影响。

### `workspaceMove`

`enabled` 默认是 `true`。关掉后设置页不显示这一项，agent 也拿不到 `relocate_workspace`；已有工作区与会话不受影响。迁移策略（目标必须已存在、有会话在跑就拒绝、旧日志一律进备份）不开放配置。

### `workspaceTreeMove`

`enabled` 默认是 `true`。关掉后侧栏工作区菜单不再显示「移动到目标文件夹」，跨父树拖动也不再接管；工作区行仍按 DSH 原生方式在同父级内排序。目标父目录必须存在、目标路径不能已存在，DSH 活动会话与在用的第三方 Harness 会拒绝迁移；这些边界不开放配置。它与 `workspaceMove` 的开关彼此独立。

### `workspaceStatus`

`enabled` 默认是 `true`。关掉后侧栏工作区行不再显示聚合状态点，已有会话和分组方式不受影响。

## 从三个旧插件迁移

字段是一一对应的，只是多套了一层段名：峰谷动态的 `enabled`/`sessions`/`peakWindows`/`offPeakRoute`/`timeZone` 前面加 `peakValley:`，提示词候选的字段前面加 `candidates:`。输入历史已交给 DSH 内置功能，本插件不再有 `history` 段；旧配置里留着它会被忽略，不会报错。

步骤：

1. 把 `cordis.patch.yml` 里 `peak-valley-model` 那一行替换成 `oh-my-dsh`，把原来的 `config` 原样搬到 `peakValley:` 下面。旧的 `timeline` 字段（0.20 之前的遗留）不用搬，现在由 `peakWindows` 决定。
2. 提示词候选的配置原来在它自己的 bundle 里，搬到 `candidates:` 下面。旧插件里的输入历史配置可以直接删除。
3. 从 `dsh.profile.bundles` 和 profile 的 `dependencies` 里删掉三个旧包，装上 `oh-my-dsh`。
4. 重启 DSH。

`lastToggle` 一定要一起搬：它记着「最近一次动作是开还是关」，决定新会话的默认状态。丢掉它，新会话会退回「关」。

## 行为细节

### 会话创建

在普通会话里说「新开一个叫『文档审阅』的会话，让它检查 README 的安装步骤」。新会话会在当前项目的侧栏出现，独立处理第一条任务。你可以继续当前对话，也可以打开新会话接着问。创建结果包含标题、`sessionId` 和首条任务是否已交付的 `started`。

侧栏按工作区分组时，在目标项目下找新会话。「最近更新」先显示置顶会话，普通会话按创建或最近一次用户发言的时间排序。工作区保留原有顺序。要跨项目按时间查看，可在侧栏「视图选项」里选「单列表」和「最近更新」。使用「手动排序」时，后台新建的普通会话排在已有手动顺序之后。

`create_session` 接受必填的 `prompt`、可选的 `title` 和 `workspace`。缺省标题取自首条任务。默认沿用发起会话的项目、工作目录、模型、agent 预设和权限。用户明确指定其他已有项目时，按项目名、完整路径或 ID 选择，使用该项目的根目录。移到当前沙箱可写范围以外的项目并获得写权限，需要 DSH 批准。

只有普通会话里由用户本人发起的回合能创建新会话。子代理、计划模式和访客回合不能启动这个操作。新会话从独立的对话历史开始，第一条消息注明来自发起 agent。临时分工仍可用 DSH 内置的子代理。

### 会话消息

在会话 A 里说「问问『文档审阅』那个会话，README 的安装步骤改完没有」。A 的 agent 调 `message_session`，把这句话投进那个会话；对方收到一条标为 relay / `agent-message`、来自 A 的普通消息（正文以 `Session <A 的 id> sent a message: ` 开头），可以接着干活，也可以直接回复。回复同样走 `message_session`，回到 A。

`message_session` 接受必填的 `session` 与 `message`。`session` 用会话 ID 或**精确标题**都可以：标题不唯一时工具会列出候选和各自的 ID，让你挑一个。目标必须是普通会话——子代理继续用 DSH 自带的 `send_message`；归档的会话要先在侧栏取消归档。

只有普通会话里由用户本人发起的回合能主动发消息。若本回合是别的会话发来的消息触发的，就只能回给那个发送方，不能顺手发给第三方。中继链最多 8 跳：一条链上第 4 个来回之后，工具会拒绝并让你在目标会话里接手，免得两个会话一直互刷模型额度。同一个回合最多投 4 条，超出的部分留到下一回合。计划模式、访客回合和子代理会话都用不了这个工具。

消息立即进对方的收件箱：对方空闲就开一轮，正在跑的话在**下一个 step 边界**就被读到，卡在 `wait_agent` 等消息的会话会当场醒来，不必等它手上这一轮跑完。这与 DSH 自带的 `session_send_message` 口径一致，代价是消息可能插进对方正在进行的回合中段。工具返回 `{ sessionId, title, messageId }`；`messageId` 只表示收件箱已经接受这条消息，不承诺它已经处理或落盘。

### 工作区目录迁移

- 设置页列出所有工作区：标题、目录、已登记的会话数，以及有几个会话正在运行。
- 选中一个工作区、填一组新目录（或点「选择目录…」）后确认：先在 `<会话根目录>/<新目录的项目键>/` 写好改过头的日志，再把旧目录整体挪进 `~/.dsh/backups/workspace-move/<时间戳>/`，最后把工作区记录的 `path` 改成新目录。会话的 `sessionIds`、标题、顺序和归档状态都不变。
- 只有日志头部那一帧会重新压缩；事件帧逐字节保留，所以迁移不会重写历史内容，代价只与头部大小有关。
- **有会话正在运行的工作区不能迁移**：它们的写句柄还指着旧路径，搬走只会让它们在重启后无处可写。关掉这些会话再迁。
- 只改 DSH 记录的目录和会话归属，**不移动磁盘上的项目文件夹**；目标目录必须已经存在，不能已属于另一个工作区，也不能就是当前目录。
- 迁移后重启 DSH 完成索引重建：工作区注册表在启动时建立「会话 → 目录」索引。插件会尽量当场对齐内存索引，结果里 `reindexed` 为 `false` 就说明必须重启。
- 失败会回滚：新写入的日志删除、备份挪回原位、工作区记录不变。成功时备份保留，可随时找回原件。

### 工作区文件夹迁移

- **移动到目标文件夹**：在侧栏工作区行的右键/⋯菜单里选「移动到目标文件夹…」。弹窗分为「目标父文件夹」与「文件夹名称」两段：只改名字就是重命名，换父目录就是移动；「浏览…」可以选择父目录。点「检查并继续」后先显示只读预览，确认后才移动。目标父目录必须已经存在，完整目标路径必须尚不存在。
- **拖到另一棵树**：把一个工作区行拖到**另一个父级下**的工作区行上（例如把嵌套工作区拖到根工作区，或拖进另一个工作区下的子树）时，插件接管这次拖动。提示条会说明「松手后确认把 X 迁到 Y 目录下」；松手先向宿主取一份只读预览，弹窗确认后才会真正写盘。同一父级下的拖动仍交给 DSH 原生排序，不弹迁移窗。
- 拖动时目标是 `<目标工作区目录>/<源目录名>`；菜单入口使用你填写的完整路径。整个**磁盘文件夹**用一次 `rename` 改名；源工作区名下已登记的子工作区按路径前缀一起改到新目录下，源子树里没有独立工作区登记的更深项目目录（称为「深渊」）也会一起搬。目标不能是源自己的子目录、不能在目标下已有同名项目、不能被别的已登记工作区占用；目标与源不在同一个文件系统时拒绝（先把项目放到目标所在磁盘再迁移）。
- 确认前预览会列出新路径、受影响的工作区（含子工作区与各自会话数），以及 DSH、Codex、Claude Code 将同步的记录数。源子树下有活动 DSH 会话时拒绝；会检测当前目录落在源子树内的 Codex、Claude Code、OpenCode、Aider、Gemini CLI、Goose 进程，发现正在使用就列出名字和 PID，要求先关闭再点「重新检测」。读不到进程列表时明确提示自行确认，不假装检查过。
- 确认后同步 DSH 工作区记录、会话日志头部与内存索引（沿用工作区目录迁移的同一内核与备份）：Codex 的 `config.toml` 表头键、`.codex-global-state.json` / SQLite、最高版本 `state_N.sqlite` 的 `threads.cwd`、`project_roots.path` 及 rollout JSONL；Claude Code 的 `~/.claude.json`、`~/.claude/projects/` 编码目录名、`sessions-index.json`、JSONL 和 `history.jsonl`。只改路径字段/路径键，不改提示词、命令文本或输出。目标路径在 Codex/Claude 已有记录时先报 `harness-conflict`；OpenCode 等其它工具目前只检测运行，不改它们的路径设置。
- 任何一步失败都按「项目文件夹搬回 → 已迁的 DSH 工作区记录反向改回 → 外部文件事务逆序回滚（含 Claude 项目目录改名反向、SQLite 注册的 undo）」处理。成功时备份保留在 `~/.dsh/backups/workspace-move/<同一次时间戳>/`：DSH 旧项目目录仍是原来的项目键，外部原文件在 `harness-files/files/`，深层项目的迁移备份在 `<时间戳>-extra/`。迁移后重启 DSH 完成索引重建；只要搬过深层项目，`reindexed` 一定是 `false`（那些会话没有工作区记录可当场重索引），必须重启。Codex / Claude Code 重新打开后按新路径读取。
- 这里移动的是真正的项目文件夹，和设置页「工作区目录」只改 DSH 记录、不搬文件夹是两件事；不要混用两种入口。

### 拖动引用

- 拖动侧栏里的会话行或工作区行，输入框上方会出现一行提示，松手就插入一条引用芯片。指针停在会话正文上空时提示改为「放到输入框里就能引用」，在那里松手不会插入；拖到设置页或侧栏内部则什么都不发生。
- 松手前最后停在输入框上就算数：即使浏览器没把这一次 `drop` 交过来，只要最后一次移动停在输入框上，松手后引用照样插进去；按 Esc 取消拖动则不会插入。
- 会话引用用的是 DSH 自己的引用语法，模型因此能读到那个会话最近的对话快照；工作区引用给出一句目录说明，带上它的名字、目录和 ID。
- 引用落在草稿的光标处（若选了一段文字，落在选区末尾，不会替换选中的内容），复制草稿时工作区引用复制出来是那条目录引用。
- 拖的是哪一个会话是**在拖动开始那一刻**定下来的；草稿在松手前变了（比如正好在打字）会提示再拖一次，不会把引用插到错的位置。
- 一条消息最多 3 个会话引用，这是 DSH 的上限；超过时在插入前就拒绝。引用自己会被拒绝，并且说明原因。
- 输入框正在发送时也拒绝，等这一条发完再拖。宿主没有注册引用源、或者这一行对应的记录已经不在列表里时，提示条会写明原因，松手也不会插入。

### 工作区状态

- 侧栏每个工作区行的标题后面会有一个状态点，样式和会话行的状态点一致：等待用户回答/审批是黄色警示，运行中（含子代理运行中）是转圈，未读完成里出过错是红色，未读完成是绿色。
- 状态点汇总**这个工作区自己的会话加上按目录路径嵌套在它下面的所有子孙工作区**的会话；无论侧栏当前是「按工作区」还是「工作区树」分组都同样汇总。没分组的会话没有工作区可显示，不参与。
- 一行只画一个点，按「待用户处理 > 失败 > 运行中 > 未读完成」取优先级；悬停可以看到各状态各有几个会话，以及点击会打开哪一个。同一种状态有多个会话时，点击打开最近更新的那个。
- 点击状态点直接打开那个会话，不会展开或折叠工作区行。空白的新会话、已归档会话和隐藏的子代理/旁路会话不参与汇总（子代理运行中已经体现在父会话的运行状态里）。
- 工作区和会话的快照、会话状态、界面语言以及设置开关变化后，状态点都会立即跟着更新；关闭功能或工作区行消失时，插件补上去的节点会一并移除。

### 峰谷动态

- 开关是**按会话**的，没有全局默认开。`lastToggle` 只影响新建会话的那一次继承。设置页可以一键清空所有会话的覆盖。
- 路由靠**改写会话的模型位**（`agent.model.select`）实现，不拦请求、不改 `agent/request`。改请求会被 Harness 判成 `proposed X after step preparation fixed Y` 并报错。只写这一个会话的选择，不改全局默认模型。
- 换路由时丢掉承自原模型的 `reasoningEffort`，避免把不支持的强度硬套到另一条路由。
- 用户手动换模型 → 这个会话自动关掉（只删这个会话的键，并记一次 `lastToggle`）。
- 对齐时机：插件启动、每 15 秒巡检、每轮结束、开关变更。轮次中途到点不切，等这一轮结束再切，避免同一轮前后换路由。
- 子代理会话不对齐。

### 提示词候选

- 只在会话停在已结束的回合时生成；同一会话按日志长度去重，不会重复请求。
- Tab 只在 composer 卡片内被消费，采纳走 `inputActions.captureInsertion()` + `insertText()`。会话日志零写入。
- 用的是会话当前模型（或用 `provider`/`model` 覆盖），一次请求 `maxOutputTokens` 上限，超时按 `timeoutMs` 放弃。

### 输入历史

DSH 自己的输入框已经支持按 ↑／↓ 召回本会话里你发过的消息（`recallHistory`，含草稿为空、光标位置、编辑与 Esc 的规则），并且它的键盘处理在插件观察之前就完成。早期 OhMyDSH 也会接管这对方向键，但实际上抢不到；现在这段实现、`history` 配置和设置板块都已删除，行为完全由 DSH 决定。旧配置中残留的 `history` 段只是被忽略。

## 已知边界

- 提示词候选是只读的旁观者；它不会改会话内容，也不会替你发消息，但每回合结束会请求一次模型，不需要时可在 OhMyDSH 页关掉。
- 峰谷动态依赖「模型位」这条路：如果某个 provider 的模型不在模型目录里（DSH 0.3.0 起是 `models` Remote 命名空间的 `catalog`），设置页会保留配置值但无法选中它。
- 输入框控件和设置页使用 DSH Desktop / Web 的客户端槽位。会话创建、会话消息与工作区迁移都是宿主侧能力。
- 会话消息是插件自己的一条通道：DSH 的 `send_message` 只认同一个 subagent 树，普通会话各是一棵树，宿主没有可以放宽的配置。因此投递用宿主给界面用的会话入口，授权与跳数上限由插件负责；发送方用 `source` 的 `agent-message` / `relay` / `senderSessionId` 标注，正文对齐宿主官方工具的两段式格式。
- 设置页的「工作区目录」是**离线语义**：运行中的工作区不能迁；它只改 DSH 的记录，磁盘上的项目文件夹要自己搬（先关掉会话再搬）。
- 工作区文件夹迁移会真正移动项目文件夹。拖动入口只支持跨不同父级的工作区树；DSH 把没有已登记父级的根级工作区都视为同一隐式父级的兄弟，根到根拖动仍是原生排序，不会弹迁移窗。根级工作区要改名或移动，用侧栏菜单的「移动到目标文件夹」。它自动改写的路径记录目前覆盖 DSH、Codex 与 Claude Code；其它 Harness 只参与运行检测。目标必须与源在同一个文件系统上，失败会回滚，备份保留在 `~/.dsh/backups/workspace-move/<时间戳>/`。
- 拖动引用能拖的行由 DSH 决定：会话行只在有排序权限、并且不是空白或已归档时才可拖，未分组和归档列表里的行拖不动。它是客户端能力，依赖宿主注册的 `@` 引用源，精简化到没有那个源的 profile 里不会生效。
- 拖动引用的计数只看草稿里的会话芯片，手打 `@[…](dsh-session:…)` 文本不计入，超过 3 个仍会被 DSH 自己拒绝。
- 工作区行没有官方的客户端槽位，工作区状态点是插件在宿主行 DOM 上补的节点，依附于宿主的工作区行结构（`data-row-key="workspace:<id>"`）。DSH 改这行的结构时，这个功能可能先失效，需要跟着调整。
- 只有当前侧栏能看到的工作区行会有状态点；侧栏收起、搜索视图、「单列表」分组（没有工作区行）时没有地方显示。精简 profile 缺少会话状态或工作区服务时，这个功能不显示，也不影响其它功能。

## 开发

```bash
npm install                # 需要 react / react-dom / jsdom / zod / @deepseek-ai/cordis / @deepseek-ai/schemastery
npm test                   # node --test test/*.test.mjs
```

| 文件 | 作用 |
| --- | --- |
| `index.js` | Host 入口，装配各功能及其配置 |
| `lib/peak-valley/index.js` | 峰谷动态的宿主半边：配置摊平、路由对齐、手动改动记账 |
| `lib/peak-valley/period.js` | 时段解析与「现在在哪一档」 |
| `lib/peak-valley/state.js` | `routeAt(cfg, now)`：唯一的时段决策点 |
| `lib/candidates/index.js` | 提示词候选的宿主半边：生成、去重、缓存 |
| `lib/candidates/candidates.js` | 纯函数：重建请求消息、解析输出 |
| `lib/session-creation/` | 注册 agent 工具，创建普通会话并投递首条任务 |
| `lib/session-messaging/` | 注册 `message_session`：解析目标会话、校验本轮授权、投递与回复通道、中继跳数上限 |
| `lib/workspace-move/` | 工作区目录迁移：项目键、zstd 头部帧改写、迁移与回滚、宿主端口与 `relocate_workspace` 工具 |
| `lib/workspace-tree-move/` | 工作区文件夹迁移：菜单/拖动入口的目标校验、Codex / Claude Code 路径适配、运行中 Harness 检测、文件事务与宿主编排 |
| `lib/workspace-status/config.js` | 工作区状态的配置段：只有开关，逻辑全在 `client.js` |
| `lib/remote.js` / `lib/typert.js` | Typert Remote 的 spec 与 manifest |
| `lib/service.js` | 服务 `ohMyDsh` 的方法（候选、工作区列表、目录迁移、文件夹迁移的预览与执行） |
| `client.js` | 浏览器半边，提供输入框槽位与 OhMyDSH 设置页 |
| `cordis.patch.yml` | bundle 的安装行 |

测试分三档：`period`/`state`/`candidates` 是纯函数，`peak-valley-host`/`session-creation`/`session-messaging`/`workspace-move`/`workspace-tree-move` 用替身或临时目录跑宿主逻辑，`peak-valley-client`/`peak-valley-interaction`/`merge`/`drag-reference`/`workspace-tree-client` 用 jsdom + React 18 真的渲染和点击。

## 文档

- [产品文档](docs/product.md)：各项功能的使用场景、能力边界与产品历史。
- [开发文档](docs/development.md)：Host / 浏览器两半边的分层、改动落点、宿主 API 约定与测试。
- [运维文档](docs/operations.md)：安装卸载、版本兼容、设置迁移、发布回滚与排障。
- [AGENTS.md](AGENTS.md)：给 agent 的文档入口与工作约定。

文档按问题选读，不是使用插件的前置步骤。

## 许可

MIT。
