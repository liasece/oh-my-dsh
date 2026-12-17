# OhMyDSH

OhMyDSH 提供峰谷模型路由、提示词候选、输入历史、拖动引用、会话创建、会话互发消息、工作区目录迁移和工作区状态。你可以在 DSH 里直接让 agent 开一个新会话，把任务交过去，再从侧栏接着聊；也可以让两个独立会话互相带话；还可以把某个项目改到新目录，让它名下的会话跟着搬过去；侧栏的工作区行会显示它和子工作区里会话的聚合状态，点一下就能打开最需要关注的会话。想把一个会话或一个工作区指给模型看，把侧栏的那一行拖进输入框就行。

所有功能共用一个插件包和一页 **OhMyDSH** 设置，各有独立开关。

| 功能 | 做什么 | 界面位置 | 开关 |
| --- | --- | --- | --- |
| 峰谷动态 | 在配置的时段里把会话的**模型位**换成时段路由，时段外用另一条 | 输入框右侧的开关；设置 → OhMyDSH → 峰谷动态 | 输入框开关（按会话）+ 板块头的胶囊开关 |
| 提示词候选 | 回合结束后用当前模型生成几条候选，点一下填进输入框 | 输入框上方候选条；设置 → OhMyDSH → 提示词候选 | 板块头的胶囊开关 |
| 输入历史 | 草稿为空时按 ↑ 逐条往回翻自己发过的消息，↓ 往前翻；Esc 收起，Enter 发送 | 无可见界面（纯键盘）；设置 → OhMyDSH → 输入历史 | 板块头的胶囊开关 |
| 拖动引用 | 把侧栏里的会话行或工作区行拖进输入框，落成一条引用 | 输入框上方的一行提示；设置 → OhMyDSH → 拖动引用 | 板块头的胶囊开关 |
| 工作区状态 | 在工作区行显示它和嵌套子工作区中会话的聚合状态点，点击打开最需要关注的会话 | 侧栏工作区行的标题后；设置 → OhMyDSH → 工作区状态 | 板块头的胶囊开关 |
| 会话创建 | agent 按要求新开一个会话，并把首条任务交给它 | 对话中的 `create_session` 工具，结果出现在 DSH 侧栏 | 设置 → OhMyDSH → 会话创建 |
| 会话消息 | 一个会话把话带给另一个独立会话，收件方用同一个工具回复 | 对话中的 `message_session` 工具 | 设置 → OhMyDSH → 会话消息 |
| 工作区目录 | 把一个工作区改到新目录，并把它的全部会话记录一起迁过去；旧记录留在备份里 | 设置 → OhMyDSH → 工作区目录（agent 侧是 `relocate_workspace` 工具） | 板块头的胶囊开关 |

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
    history:
      enabled: true
      limit: 100
    sessionCreation:
      enabled: true
    sessionMessaging:
      enabled: true
    workspaceStatus:
      enabled: true
    workspaceMove:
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

### `history`

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 关掉后 ↑／↓ 不再被插件接管，编辑器恢复原生行为。 |
| `limit` | `100` | 一次最多往回翻多少条自己发过的消息，1–200；助手、子 Agent 与框架注入的消息不占条数。 |

### `dragReference`

`enabled` 默认是 `true`。关掉后输入框不再接受拖动过来的行；侧栏的行仍然可以拖动排序，已经插进草稿的引用不受影响。

### `sessionCreation`

`enabled` 默认是 `true`。关掉后，agent 无法继续创建会话，已经创建的会话仍能照常使用。

### `sessionMessaging`

`enabled` 默认是 `true`。关掉后 agent 拿不到 `message_session`；已经发出去的消息和两个会话各自的历史都不受影响。

### `workspaceMove`

`enabled` 默认是 `true`。关掉后设置页不显示这一项，agent 也拿不到 `relocate_workspace`；已有工作区与会话不受影响。迁移策略（目标必须已存在、有会话在跑就拒绝、旧日志一律进备份）不开放配置。

### `workspaceStatus`

`enabled` 默认是 `true`。关掉后侧栏工作区行不再显示聚合状态点，已有会话和分组方式不受影响。

## 从三个旧插件迁移

字段是一一对应的，只是多套了一层段名：峰谷动态的 `enabled`/`sessions`/`peakWindows`/`offPeakRoute`/`timeZone` 前面加 `peakValley:`，提示词候选的字段前面加 `candidates:`，输入历史加 `history:`。

步骤：

1. 把 `cordis.patch.yml` 里 `peak-valley-model` 那一行替换成 `oh-my-dsh`，把原来的 `config` 原样搬到 `peakValley:` 下面。旧的 `timeline` 字段（0.20 之前的遗留）不用搬，现在由 `peakWindows` 决定。
2. 提示词候选的配置原来在它自己的 bundle 里，搬到 `candidates:` 下面；输入历史搬到 `history:` 下面。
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

在会话 A 里说「问问『文档审阅』那个会话，README 的安装步骤改完没有」。A 的 agent 调 `message_session`，把这句话投进那个会话；对方收到一条注明「来自 A（不是用户本人）」的普通消息，可以接着干活，也可以直接回复。回复同样走 `message_session`，回到 A。

`message_session` 接受必填的 `session` 与 `message`。`session` 用会话 ID 或**精确标题**都可以：标题不唯一时工具会列出候选和各自的 ID，让你挑一个。目标必须是普通会话——子代理继续用 DSH 自带的 `send_message`；归档的会话要先在侧栏取消归档。

只有普通会话里由用户本人发起的回合能主动发消息。若本回合是别的会话发来的消息触发的，就只能回给那个发送方，不能顺手发给第三方。中继链最多 8 跳：一条链上第 4 个来回之后，工具会拒绝并让你在目标会话里接手，免得两个会话一直互刷模型额度。同一个回合最多投 4 条，超出的部分留到下一回合。计划模式、访客回合和子代理会话都用不了这个工具。

消息落在对方的收件箱里：对方空闲就开一轮，忙就排队，不会打断它手上的工作。工具的返回值里 `durable` 说明持久化后端是否确认这次投递；`false` 表示消息已被接受，但还没落盘。

### 工作区目录迁移

- 设置页列出所有工作区：标题、目录、已登记的会话数，以及有几个会话正在运行。
- 选中一个工作区、填一组新目录（或点「选择目录…」）后确认：先在 `<会话根目录>/<新目录的项目键>/` 写好改过头的日志，再把旧目录整体挪进 `~/.dsh/backups/workspace-move/<时间戳>/`，最后把工作区记录的 `path` 改成新目录。会话的 `sessionIds`、标题、顺序和归档状态都不变。
- 只有日志头部那一帧会重新压缩；事件帧逐字节保留，所以迁移不会重写历史内容，代价只与头部大小有关。
- **有会话正在运行的工作区不能迁移**：它们的写句柄还指着旧路径，搬走只会让它们在重启后无处可写。关掉这些会话再迁。
- 只改 DSH 记录的目录和会话归属，**不移动磁盘上的项目文件夹**；目标目录必须已经存在，不能已属于另一个工作区，也不能就是当前目录。
- 迁移后重启 DSH 完成索引重建：工作区注册表在启动时建立「会话 → 目录」索引。插件会尽量当场对齐内存索引，结果里 `reindexed` 为 `false` 就说明必须重启。
- 失败会回滚：新写入的日志删除、备份挪回原位、工作区记录不变。成功时备份保留，可随时找回原件。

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
- 路由靠**改写会话的模型位**（`sessionController.selectModel`）实现，不拦请求、不改 `agent/request`。改请求会被 Harness 判成 `proposed X after step preparation fixed Y` 并报错。
- 换路由时丢掉承自原模型的 `reasoningEffort`，避免把不支持的强度硬套到另一条路由。
- 用户手动换模型 → 这个会话自动关掉（只删这个会话的键，并记一次 `lastToggle`）。
- 对齐时机：插件启动、每 15 秒巡检、每轮结束、开关变更。轮次中途到点不切，等这一轮结束再切，避免同一轮前后换路由。
- 子代理会话不对齐。

### 提示词候选

- 只在会话停在已结束的回合时生成；同一会话按日志长度去重，不会重复请求。
- Tab 只在 composer 卡片内被消费，采纳走 `inputActions.captureInsertion()` + `insertText()`。会话日志零写入。
- 用的是会话当前模型（或用 `provider`/`model` 覆盖），一次请求 `maxOutputTokens` 上限，超时按 `timeoutMs` 放弃。

### 输入历史

- 只在「草稿为空」且光标在首行/末行时接管 ↑／↓；多行草稿里把方向键留给光标移动。
- 读的是**你自己发出去的消息文本**（wire text）；助手消息、子 Agent 的 `agent-message`、运行时上下文／技能目录／压缩摘要等框架注入内容都不参与召回，也不占召回条数。带文件引用的消息召回后是 `@[标签](dsh-file:…)` 这种原文，不会还原成 chip；图片和附件不参与召回。
- 历史按会话隔离，只读，不写会话日志。

## 已知边界

- 输入历史召回的是线上文本，不是原始编辑态：`@` 引用的 chip、粘贴的图片都找不回来。
- 提示词候选和输入历史都是只读的旁观者；它们不会改会话内容，也不会替你发消息。输入历史只读会话日志，不请求模型、不消耗模型额度；提示词候选每回合结束会请求一次模型，不需要时可在 OhMyDSH 页关掉。
- 峰谷动态依赖「模型位」这条路：如果某个 provider 的模型不在模型目录里（DSH 0.3.0 起是 `models` Remote 命名空间的 `catalog`），设置页会保留配置值但无法选中它。
- 输入框控件和设置页使用 DSH Desktop / Web 的客户端槽位。会话创建、会话消息与工作区迁移都是宿主侧能力。
- 会话消息是插件自己的一条通道：DSH 的 `send_message` 只认同一个 subagent 树，普通会话各是一棵树，宿主没有可以放宽的配置。因此投递用宿主给界面用的会话入口，授权、跳数上限和「不是用户本人发的」归属说明都由插件负责。
- 工作区迁移是**离线语义**：运行中的工作区不能迁；迁移改的是 DSH 的记录，磁盘上的项目文件夹要自己搬（先关掉会话再搬）。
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
| `lib/history/index.js` | 输入历史的宿主半边：读会话文本 |
| `lib/session-creation/` | 注册 agent 工具，创建普通会话并投递首条任务 |
| `lib/session-messaging/` | 注册 `message_session`：解析目标会话、校验本轮授权、投递与回复通道、中继跳数上限 |
| `lib/workspace-move/` | 工作区目录迁移：项目键、zstd 头部帧改写、迁移与回滚、宿主端口与 `relocate_workspace` 工具 |
| `lib/workspace-status/config.js` | 工作区状态的配置段：只有开关，逻辑全在 `client.js` |
| `lib/remote.js` / `lib/typert.js` | Typert Remote 的 spec 与 manifest |
| `lib/service.js` | 服务 `ohMyDsh` 的四个方法 |
| `client.js` | 浏览器半边，提供输入框槽位与 OhMyDSH 设置页 |
| `cordis.patch.yml` | bundle 的安装行 |

测试分三档：`period`/`state`/`history`/`candidates` 是纯函数，`peak-valley-host`/`session-creation`/`session-messaging`/`workspace-move` 用替身或临时目录跑宿主逻辑，`peak-valley-client`/`peak-valley-interaction`/`merge` 用 jsdom + React 18 真的渲染和点击。

## 文档

- [产品文档](docs/product.md)：各项功能的使用场景、能力边界与产品历史。
- [开发文档](docs/development.md)：Host / 浏览器两半边的分层、改动落点、宿主 API 约定与测试。
- [运维文档](docs/operations.md)：安装卸载、版本兼容、设置迁移、发布回滚与排障。
- [AGENTS.md](AGENTS.md)：给 agent 的文档入口与工作约定。

文档按问题选读，不是使用插件的前置步骤。

## 许可

MIT。
