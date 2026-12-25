# OhMyDSH 运维文档

这份文档说明 OhMyDSH 装在哪、依赖什么、怎么升级回滚、出问题先看什么。要发布、迁移旧插件或排查异常时看它；代码结构看[开发文档](development.md)，产品边界看[产品文档](product.md)。

## 运行形态与环境

- 没有自建主机、域名证书、数据库、对象存储或第三方 API 密钥。插件跑在 DSH 进程内：Host 半边用 Node，浏览器半边在 Desktop / Web 的客户端槽位里；模型路由只写会话的 provider/model，密钥由 DSH 自己的 provider 配置持有。
- 界面只存在于 DSH Desktop 或 Web，TUI 没有这些槽位。
- DSH 版本区间写在 `package.json` 的 `engines.dsh`（当前 `^0.3.0-rc.1`，2026-12-23 核对；运行中的本机 DSH 为 0.3.0-rc.4）。DSH 0.3.0 要求宿主 Node 为 24.22.3 或更高（24.x 线），或 26.13.1 或更高；插件总是跑在宿主内嵌的 Node 上。
- 索引与本地 checkout 都带生成好的 `client.js`，安装时无需构建。修改浏览器源码或共享契约后，先在开发副本执行 `npm run build` 并一起提交产物。构建工具只作开发依赖。

## 安装与卸载

安装走插件管理器，把本机 checkout 作为 bundle 装进当前 profile，命令与参数见 [README 的「安装」节](../README.md#安装)。新 bundle 要重启 DSH 才加载；之后改配置、开关功能都不用重启。装好后 profile 里会出现三处：`cordis.patch.yml` 的 `- id: oh-my-dsh` 行、`package.json` 的 `dependencies`（本机是 `link:/Users/jansen/src/liasece/oh-my-dsh`）、`dsh.profile.bundles` 里的 `oh-my-dsh`。profile 目录在 `~/.dsh/profiles/<desktop|web|headless>/`；本机 desktop 已装，web 与 headless 没有这一项（2026-11-14 观察）。

卸载：从插件管理器移除，或手工删掉上面三处后重启。配置段可以保留，不装插件时不生效，不需要为了卸干净去改历史配置。

## 配置与热更新

设置页能改的字段都是 `volatile`，写完即时生效；标了「静态字段」的要重载插件或重启 DSH。字段表与标注见 [README 的配置节](../README.md#配置)。

## 升级、发布与回滚

- 本机是 `link:` 安装：改完代码重启 DSH 即生效，回滚就是把 checkout 切回上一个提交再重启。
- 对外分发不走 npm 发布：npm 上的 `oh-my-dsh` 属于另一个项目（`amplifthq/oh-my-dsh`，最新 0.1.7，2026-11-14 核对），不能直接 `npm publish` 这个名字。实际渠道是自建插件索引 [liasece/dsh-plugins](https://github.com/liasece/dsh-plugins) 的 `market.json`（格式 1），按 git commit SHA 定位版本。
- 发布顺序：改代码并升 `package.json` 版本 → 提交推送插件仓库（不改写已发布历史）→ 取 `git rev-parse HEAD` → 在 `market.json` 的 `versions` 追加版本、`publishTimestamp`（该提交的 Unix 秒）与完整 SHA，旧版本条目保留 → 在索引仓库 `pnpm run validate` 通过后提交推送。
- 回滚：索引保留旧版本，用户可装回旧版；本机切回旧提交并重启。
- 发布前先过[开发文档的验证命令](development.md#验证与门禁)；仓库目前没有 CI 自动跑这些检查。

## 从三个旧插件迁移

`tools/migrate-profile.py <profile 目录>` 把旧 `peak-valley-model` 行换成 `oh-my-dsh`，把 `sessions`/`lastToggle` 搬进 `peakValley`，删掉废弃的 `timeline` 与旧 `enabled`，同时改写 profile `package.json` 的 `dependencies` 与 `dsh.profile.bundles`。字段对照见 [README 的迁移节](../README.md#从三个旧插件迁移)。

先退出 DSH 并备份这两个文件。用 `python3 tools/migrate-profile.py <profile目录> --dry-run` 做只读预检，去掉末尾参数后才替换两份文件。支持旧 profile 顶层的 `peak-valley-model` 或 `dsh-peak-valley-model` 行、两空格缩进和布尔会话表。遇到独立的候选或历史配置行时需要手动迁移。脚本使用默认候选配置和 `link:<本仓库路径>`。第二次替换失败时会尝试恢复第一份，进程被强制终止时仍需用备份核对两份文件。迁移后重启 DSH。

## 工作区迁移与恢复

设置页「工作区目录」做的是一次**记录迁移**：会话日志从旧项目目录挪到新项目目录（只有头部帧重新压缩），工作区记录的 `path` 改成新目录，旧目录整目录进备份。

- 备份位置：`~/.dsh/backups/workspace-move/<ISO 时间戳>/<旧目录的项目键>/<sessionId>/`。目录名里的项目键就是 `~/.dsh/sessions/` 下那一层，可直接比对。
- 迁移后要重启 DSH：`workspaceRegistry` 在启动时按日志头部建「会话 → cwd」索引，运行中的实例不会自动重扫。迁移结果里 `reindexed: false` 就是这个意思。当场对齐是尽力而为：会先检查 `sessionPaths` / `headers` / `invalidSessionPaths` / `missingSessionPaths` / `entity.record` 的形状，缺的 header 从迁移计划补齐，写入后再读 `getSessionHeaders()` 验证；任何一步不满足都不再改 `record`，直接交回「需要重启」。
- 手工回退：退出 DSH → 把备份里的会话目录挪回 `<会话根>/<旧项目键>/` → 把工作区记录的 `path` 改回旧目录 → 重启。备份目录不要直接删，确认新目录能打开会话之后再清。
- 迁移只改 DSH 的记录，磁盘上的项目文件夹不在其内。项目文件夹要搬时先关掉它的会话，搬完再从设置页改目录，顺序不会互相打架。

## 工作区文件夹迁移与恢复

有两种入口：把工作区拖到另一个工作区树下，或在侧栏工作区右键/⋯菜单选「移动到目标文件夹」并填写目标父目录与文件夹名。确认后迁移会**移动磁盘上的项目文件夹**：拖动入口的新路径是 `<目标工作区目录>/<源目录名>`，菜单入口就是表单拼出的完整路径（只改名字即重命名）。已登记子工作区按旧→新路径前缀一起改过去。它复用上一节的 DSH 会话日志内核和同一个 `~/.dsh/backups/workspace-move/` 备份根，额外改写 Codex 与 Claude Code 的路径：

- DSH 的旧项目目录在 `~/.dsh/backups/workspace-move/<时间戳>/<旧目录的项目键>/...`（每个受影响工作区一份，共用同一个时间戳）。
- Codex / Claude Code 的原始配置文件与 `sessions-index.json` 等改动过的文件在 `<时间戳>/harness-files/files/NNNN-<原文件名>`；被改名的 Claude 项目目录由事务在内存里记原名并与新名对应（新目录名就是新路径按 Claude 的编码规则算出的名字，旧路径见迁移弹窗记录），成功迁移后没有单独的改名清单文件。SQLite 的 `threads` / `project_roots` / 全局 `settings` 行是原地事务更新，并用注册的 SQL 逆操作回滚，没有整库文件副本。
- 成功迁移后保留 `<时间戳>` 目录。要在事后人工恢复，先退出 DSH、Codex、Claude Code 并复制整个备份目录；DSH 旧日志按 `<旧项目键>` 搬回 `<会话根>/<旧项目键>/`，工作区记录 `path` 改回旧目录；Codex / Claude 的 JSON、TOML 原文件可从 `harness-files` 按原文件名取回，SQLite 行需按旧/新路径改回（`threads.cwd`、`project_roots.path`、`.codex-global-state.sqlite` 的 `settings.value` 内路径）。确认新目录可打开会话之前不要删备份。
- 迁移失败时 Host 先将项目文件夹搬回，随后按写入的逆序从备份恢复各项目和第三方配置。若提示回滚未完成，请立即停止使用相关工作区，保留 `<时间戳>/` 与 `<时间戳>-extra/` 的现有内容。外部文件或数据库行出现并发修改时，应先核对当前内容和备份，避免直接覆盖。
- 目标与源不在同一文件系统时迁移会直接拒绝（`target-cross-device`），不复制后删源；先把项目文件夹放到目标磁盘上的临时位置，再从拖动或菜单入口重试。菜单入口的目标父目录必须已存在，完整目标路径必须尚不存在；只改「文件夹名称」就是重命名。源子树里没有独立工作区登记的更深项目目录会一起来搬（备份在 `<时间戳>-extra/`），无法确认归属的目录不会被改动。
- 第三方 Harness 检测只覆盖已知的 Codex、Claude Code、OpenCode、Aider、Gemini CLI、Goose 进程，并在 cwd 落入源子树（或 cwd 取不到但命令行明确提到源路径）时才阻塞。Windows 无法获得当前工作目录时，会保守地拦截已识别的第三方进程。检测依赖操作系统进程列表，读不到时界面会提示自行确认，不会声称检查通过。OpenCode 等其它 Harness 只做运行检测，路径设置目前只自动改写 Codex 与 Claude Code。迁移前手动关闭相关工具，并从弹窗点「重新检测」。
- 成功迁移后重启 DSH（`reindexed: false` 时必须），重新打开 Codex / Claude Code 让它们读取新路径。`target-owned` / `harness-conflict` / `target-exists` 等拒绝都会在预览里先报出，不会先动文件；不自动覆盖同名目标，也不把两棵目标树合并。

## 日志与监控

没有独立监控。可用线索：DSH Host 终端输出（`ctx.logger` 的 warn/info，候选失败会打 `candidates failed: …`）、候选配置的静态 `debug` 开关（把候选请求的用量与原始输出打到 Host 终端）、浏览器开发者工具的 console（`[oh-my-dsh] request failed`）。会话与附件在 `~/.dsh/` 下，日志目录是 `~/.dsh/logs/`。

## 故障排查

| 症状 | 先看什么 | 常见原因 |
| --- | --- | --- |
| 设置里没有 OhMyDSH | profile 的 `dsh.profile.bundles` 是否有 `oh-my-dsh`；是否重启过 | 新 bundle 没加载；装到了别的 profile |
| 设置页只读 | 宿主是否提供可写配置层；页面顶部提示 | 部署禁用了配置写入 |
| 峰谷开了但不换模型 | 会话开关是否打开；当前是否周末或午休；两段路由是否与谷时相同 | 默认关、默认路由相同、非工作时段 |
| 跨过时段边界后模型位没换 | 是否在 15 秒巡检间隔内；是否正跑一轮 | 巡检上限 15 秒；轮次中途不切 |
| 候选一直不出现 | 功能开关；回合是否已结束；`debug` 输出 | 关掉了、回合未结束、超时或模型返回空 |
| ↑ 没反应 | DSH 输入框的规则：草稿是否为空、光标是否在首/末行、当前会话已加载的历史窗口 | 输入历史是 DSH 内置能力，OhMyDSH 没有这个开关；旧的 `history` 配置不再生效 |
| agent 无法创建会话 | 确认已加载更新后的插件且「会话创建」已开启。在普通会话中亲自发出新建要求 | 工具需要宿主的 agent、项目、工作目录、标题和投影服务。计划模式、子代理和访客回合不能发起创建 |
| agent 无法用 `message_session` 给别的会话发消息 | 「会话消息」开关是否打开；目标是否是普通会话（子代理、归档会话不接受）；本回合是否由你本人发起 | 工具需要宿主提供会话查询、会话入口与投影服务；回复通道只能回到发来消息的会话；跳数到 8 或本回合满 4 条时被拒 |
| 「修改目标目录」按钮灰着 | 这一行是否写着「有 N 个会话正在跑」 | 有会话正在跑回合，此刻搬走会打断它的日志；等回合结束（或被唤醒的会话收尾）再迁。只写着「已加载但空闲」不会禁用按钮 |
| 迁移后提示「有 N 个会话已加载但当时空闲…」 | 这些会话是否被定时任务唤醒过 | 它们没在跑回合，所以不挡迁移，但写句柄还指着旧目录；先重启 DSH 再在那些会话里发消息，否则写入会报 ENOENT |
| 迁移后侧栏看不到那个工作区的会话 | 是否重启过 DSH；`~/.dsh/sessions/` 下是否已有新项目键目录；备份目录是否还在 | 没重启（索引没重建），或迁移前没确认目标路径 |
| 迁移报 `target-owned` / `target-same` | 目标目录是否已被别的工作区登记，或就是当前目录 | 同一目录只能有一个工作区 |
| 迁移报「不完整帧」 | 会话是否还在写入（有没有正在跑回合的会话） | 断电或写入中断留下的断尾日志，先让宿主收尾 |
| 把行拖到输入框没反应 | 拖动时输入框上方有没有提示条；「拖动引用」开关；这一行本身能不能拖（会话行要有排序权限、不是空白或已归档）；profile 里有没有宿主的 `@` 引用源 | 连提示条都不出现，说明浏览器半边没加载，先刷新页面再看；拖不动的行根本发不出拖动；精简 profile 没有 `reference` 源，芯片没有序列化器，这时提示条会直接写明缺什么 |
| 拖到输入框只出提示不落引用 | 提示条写的是哪一句 | 自引用、超过 3 个会话引用、输入框正在发送都会拒绝，提示条上写着原因 |
| 工作区行没有状态点 | 「工作区状态」开关；侧栏是否打开且当前分组有工作区行；这个工作区及其子工作区里是否有运行中、失败、未读完成或待用户处理的会话 | 关掉了、工作区没有活动状态、单列表/搜索视图没有工作区行，或精简 profile 缺客户端会话状态/工作区服务；状态点是在宿主工作区行 DOM 上补的节点，DSH 改行结构时可能先失效，需跟着更新插件 |
| 工作区状态点不对、或点了没打开对的会话 | 悬停说明里的各状态数量与「点击打开」的会话名 | 点按「待用户处理 > 失败 > 运行中 > 未读完成」选主状态，同类取最近更新的会话；归档、空白和隐藏的子代理/旁路会话不计入，折叠的子工作区会话会计入父工作区 |
| 把工作区拖到另一棵树没有弹迁移窗 | 两个工作区是否有不同的已登记最近父工作区；根级工作区在 DSH 里都属隐式同父级，仍做原生排序；「工作区文件夹迁移」开关 | 同父级（包括根→根）按设计交给 DSH 排序；要迁移可拖到目标树里更深的子工作区，或直接用侧栏菜单的「移动到目标文件夹」；开关关闭时菜单入口也隐藏，拖动完全放行给原生排序 |
| 侧栏工作区菜单没有「移动到目标文件夹」 | 「工作区文件夹迁移」开关；菜单是否从工作区行打开 | 关掉开关后入口隐藏；宿主侧栏工作区行的右键/⋯菜单才会出现这一项，设置页列表没有该菜单 |
| 弹窗一直提示 `harness-running` | 名单里的 Harness 名称与 PID 是否真的在用源目录；关闭后点「重新检测」 | 进程的 cwd 在源子树内或命令行明确提到旧路径才会坏；只看不动的其它项目进程不阻止；若读不到进程列表，界面会显示 `runningChecked: false` 的提示，需要自己关闭相关工具确认 |
| 文件夹迁移报 `harness-conflict` / `target-exists` / `target-owned` / `target-cross-device` / `target-missing` | 预览里的新路径和目标原路径 | 目标路径已存在、父目录不存在、或已被其它工作区占用；Codex 的 `config.toml` / 全局状态 JSON / SQLite 行，或 Claude `.claude.json` / 项目目录里已有目标路径键；先改名或清理冲突，迁移不会合并两组记录。跨盘时先把目录放到目标磁盘 |
| 文件夹迁移后 DSH 侧栏看不到新位置的会话 | 是否重启过 DSH；结果里的 `reindexed`；备份目录 | 内存索引中的路径字段不是公开 API，个别形状不符时返回 `reindexed: false`，重启重建；Codex / Claude Code 需要重新打开才会按新路径读取 |
| 工具返回 `started: false` | 用返回的 `sessionId` 找到已创建的会话，查看 `error` 后在该会话继续 | 项目挂接、工作目录切换或首条消息投递未完成 |

## 运维历史

- 2026-12-25：修正迁移的「活会话」判定。此前把 `sessions.list()` 里的**已加载会话**都当作「正在运行」并拒绝迁移，于是被定时任务唤醒过一次的空闲会话（回合已结束、状态 `idle`，但 Agent 不卸载）会让工作区永久无法迁移。现在只按 `agents.get(id).status === 'running'` 判定；已加载但空闲的会话不再挡迁移，迁移结果用 `resident` 列出它们，两个界面都要求先重启 DSH 再继续在这些会话里对话（写句柄仍钉着旧目录）。Remote 新增 `residentCount`（工作区列表）与 `resident`（迁移结果），`liveCount` 的含义收窄为「正在跑回合的数量」。协议是追加字段，旧客户端不受影响；`engines.dsh` 未变，需重启 DSH 加载新的 Host 半边，浏览器刷新即可。
- 2026-12-23：工作区文件夹迁移新增侧栏菜单入口「移动到目标文件夹」，新增 `ohMyDsh/previewWorkspaceFolderMove` 与 `ohMyDsh/moveWorkspaceFolder` Remote；与拖动入口共用 `workspaceTreeMove.enabled`、备份、运行检测与回滚。表单拆成父目录与文件夹名，支持重命名或换目录。配置与已有数据不需要迁移；刷新浏览器与重启 Host 后生效，DSH 版本未改（`engines.dsh` 仍是 `^0.3.0-rc.1`）。
- 2026-12-23：新增工作区树迁移（`workspaceTreeMove.enabled`，默认开），新增 `ohMyDsh/previewWorkspaceTreeMove` 与 `ohMyDsh/moveWorkspaceTree` Remote，共用 `~/.dsh/backups/workspace-move/`（外部文件在 `<时间戳>/harness-files/files/`，反向 DSH 备份在 `<时间戳>-rollback/`）。会真正移动项目文件夹，并自动改 DSH、Codex、Claude Code 的路径记录；其它 Harness 只检测运行。配置与已有数据不需要迁移；新 Host 方法与浏览器半边都加载后生效，DSH 版本未改（`engines.dsh` 仍是 `^0.3.0-rc.1`）。
- 2026-12-18：按 DSH 0.3.0-rc.3 复核兼容性。删除已被 DSH 内置输入历史覆盖的 `history` 功能、remote 方法、设置板块；旧 profile 的 `history` 配置可以留着，字段会被忽略。峰谷路由改走只读本会话的 `agent.model.select`，不再顺手改全局默认模型；会话消息回执改为 `messageId`（不再等持久化 `flush`）；工作区迁移的即时索引对齐加入形状预检和写后验证。没有新增磁盘格式或配置迁移步骤，`engines.dsh` 仍是 `^0.3.0-rc.1`；运行时行为改动，需重启 DSH 才能加载新的 Host 半边。
- 2026-12-17：新增工作区状态（`workspaceStatus.enabled`，默认开）。纯浏览器功能，Host 只多一个配置段，升级不需要迁移任何已有配置；关掉后工作区行不再显示聚合状态点，会话与侧栏分组不受影响。宿主行结构变化时先用开关关掉它。
- 2026-11-28：新增拖动引用（`dragReference.enabled`，默认开）。纯浏览器功能，Host 只多一个配置段，升级不需要迁移任何已有配置；关掉后输入框不再接受拖动，侧栏排序不受影响。
- 2026-11-29：拖动引用改成捕获阶段监听，并补上 `dragend` 与 `dataTransfer` 兜底。配置和存储没有变化，仍然只要刷新页面。
- 2026-11-26：新增会话间消息与 `message_session` 工具；投递走宿主的会话入口，中继链 8 跳、单回合 4 条（来源：本次改动）。
- 2026-11-24：新增工作区目录迁移与 `~/.dsh/backups/workspace-move/` 备份目录；迁移需要重启 DSH 完成索引重建（来源：本次改动）。
- 2026-11-12：插件在 desktop profile 以 `link:` 方式安装，替代原来的三个插件；自建索引收录 0.1.0（commit `93ef922`）（来源：profile 配置、`dsh-plugins/market.json`）。
- 2026-11-12：单页设置与输入历史过滤的改动已进工作区但未提交，索引里的 0.1.0 仍是旧行为（2026-11-14 观察）。

## 待确认

- npm 包名冲突如何处理：改名、继续只在自建索引分发，还是向 npm 申请？
- 是否给 `package.json` 的 `files` 加上 `docs/`（当前不含，将来发布 npm 时文档不会随包走）。
- profile 里累积的会话级峰谷开关是否需要清理：合并提交称当时迁移了 91 个，2026-11-14 观察到 101 个。
- 工作区迁移只改日志头与记录；已有 `workspace-root/change`（worktree、`cd`）的会话在旧目录仍存在时可能继续使用旧路径。是否提示或作出单独处理尚未决定。

## 不写在本文档的内容

- 产品定位、能力边界与误解：见[产品文档](product.md)。
- 目录职责、宿主 API 约定、测试与门禁：见[开发文档](development.md)。
- 配置字段表与用户安装说明：见 [README](../README.md)。
