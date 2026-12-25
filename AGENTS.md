# OhMyDSH

DSH 插件提供峰谷动态、提示词候选、拖动引用、会话创建、会话间消息、工作区目录迁移、工作区文件夹迁移和工作区状态。一个包、一页设置、每项独立开关。输入框的 ↑ 历史由 DSH 自己提供，插件不接管。

代码分两个运行时：Host 半边是 `index.js` + `lib/`，浏览器半边是 `client.js`。纯 ESM，没有构建步骤。

## 文档

按当前问题选读，不需要先通读；三份文档职责不交叉，同一结论只在一处维护。

| 问题 | 去哪看 |
| --- | --- |
| 为什么做、为谁做、哪些不做、哪些理解是错的 | [docs/product.md](docs/product.md) |
| 改哪个文件、宿主 API 约定、选型理由、测试与门禁 | [docs/development.md](docs/development.md) |
| 安装卸载、DSH 版本兼容、设置迁移、发布回滚、排障 | [docs/operations.md](docs/operations.md) |
| 面向用户的安装、配置字段与行为细节 | [README.md](README.md)（英文 [README.en.md](README.en.md)） |
| 当前版本的改动 | [CHANGELOG.md](CHANGELOG.md) |

判断当前如何运行，查代码、配置和宿主接口；判断产品应该如何运行，回到用户原始要求和最新纠正。两者不一致时，先定位偏差，再改相应的文档或实现。不确定的内容写入对应文档的「待确认」。跨项目共用的判断与授权见[OPC 公司共同工作约定](/Users/jansen/src/liasece/OPC/organization/shared-guidance.md)。

## 工作约定

- 行为改动同时检查：配置 schema 的 `volatile`、`client.js` 里与 `lib/remote.js` 同名的 remote spec、中英文案、`cordis.patch.yml` 默认值、README 与 CHANGELOG。
- 峰谷动态只能改会话模型位，不能改 `agent/request`；原因见开发文档的宿主 API 约定。
- 会话创建属于宿主 agent 工具。保持普通会话的项目归属、权限和首条任务的发送者身份，见开发文档的宿主 API 约定。
- 会话消息同样属于宿主 agent 工具。别去动 DSH 的 subagent 树或试图放宽 `send_message`：授权、8 跳与每回合 4 条的上限、以及发送方的 `agent-message` / `relay` 归属都由插件维护，见开发文档的宿主 API 约定。
- 拖动引用是浏览器半边的功能，Host 只留开关。拖动事件在捕获阶段听，松手时用 `dragend` 与 `dataTransfer` 兜底，见开发文档的宿主 API 约定。会话引用走宿主的 `dsh-session:` 语法由 DSH 自己解析；工作区没有对应语法，写成「目录引用 + 名字与 ID 注记」。芯片的模型侧文本要靠宿主的 `reference` 源序列化，所以那个源缺席时这个功能必须整体失效。
- 工作区状态也是浏览器半边的功能，Host 只留开关。宿主没有工作区行槽位，点是在宿主行 DOM 上补的，只能按注册路径聚合数据（不按当前分组或展开状态）；数据口径、优先级与清理要求见开发文档的宿主 API 约定。
- 工作区迁移改的是 DSH 的记录，不是磁盘上的项目文件夹：只重压日志头部帧、有会话在跑回合就拒绝（只被加载但空闲的不挡迁移，但结果要要求先重启 DSH）、失败回滚、成功后旧目录进备份。迁移后重启 DSH 才完成索引重建，见开发文档的宿主 API 约定。
- 工作区文件夹迁移由拖动或侧栏工作区菜单发起，先预览、确认后才移动磁盘文件夹，并同步 DSH、Codex、Claude Code 的路径和会话；菜单入口是完整目标路径，父目录与文件夹名分开填。第三方 Harness 在用或状态冲突就拒绝，失败按逆序回滚。同父级的排序仍归 DSH 原生，边界与清理要求见开发文档的宿主 API 约定。
- 验证用 `npm test` 与 `npm run check`，见开发文档「验证与门禁」。
- 工作区可能带着未提交的改动：动手前先看 `git status`，只改自己负责的部分，不覆盖别人的编辑。
