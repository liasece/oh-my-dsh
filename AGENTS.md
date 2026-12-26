# OhMyDSH

DeepSeek Harness 插件。设置页分别控制峰谷动态、提示词候选、拖动引用、会话创建、会话消息、工作区状态和以下两种迁移。默认值看当前注册与配置。

- **目录迁移**（`lib/workspace-move/`）只改工作区与会话记录，不移动项目文件。
- **文件夹迁移**（`lib/workspace-tree-move/`）还会移动磁盘上的项目目录。两者都要核对活动会话和回退条件。

## 开发导航

按[目录职责](docs/development.md#目录职责)查入口，改动前核对[架构约束](docs/development.md#架构约束与改动落点)。

- **宿主**由 `index.js` 装配 `lib/` 下各功能。功能不互调，智能体工具由 `lib/agent-tools.js` 管准入和释放。
- **浏览器**由 `client/src/runtime/` 注册和卸载。`features/<功能>/ui` 依赖本功能 `logic`，`data/` 对接宿主，`base/` 不导入业务。随包的 `client.js` 是生成入口。
- **旧配置迁移**是独立的本机工具。工作区移动由宿主处理，连接失败先重读列表，不能自动重发移动命令。

按[宿主约定](docs/development.md#宿主-api-约定)核对权限与资源释放。验证见[开发文档](docs/development.md#验证与门禁)。

1. 浏览器源码、样式或共享契约改变时，先单独执行 `npm run build` 并一并提交 `client.js`。
2. `make -j3 verify` 并行覆盖 `npm test`、`npm run check` 和 `python3 -B test/test_migrate_profile.py`。单项排障只跑对应命令。

- [产品文档](docs/product.md)说明功能目的和边界。[运维文档](docs/operations.md)说明兼容、安装、排障、发布与回滚。
- 配置与行为见 [README](README.md) 和[英文版](README.en.md)，版本差异见[变更记录](CHANGELOG.md)。

## 旧记录里的宿主行为

- 适配 DSH 0.3 时，旧的 `ctx.tools.register` 改为按智能体注册，权限和开关变化会影响可用工具。
- 2026 年 12 月 18 日移除 `lib/history/` 和插件历史开关。上下键召回由宿主输入框处理，旧 `history.enabled` 已不起作用。
- 12 月 25 日起，可查宿主状态时区分驻留空闲和正在执行。状态服务缺失仍保守处理。驻留会话可能持有旧目录句柄，迁移后按提示重启再继续。

## 工作方式

以用户最新要求和已确认的产品决策确定目标，以实际入口、配置、宿主契约和测试核实现状。修改行为时同步检查配置、双语界面、文档和测试。尚未确认的判断写入对应文档的待确认部分。

动手前检查工作区，保护他人的暂存、未暂存和未跟踪内容。测试使用隔离目录和替身，避开真实会话、项目目录和安装实例。跨项目约定见 [OPC 公司共同工作约定](/Users/jansen/src/liasece/OPC/organization/shared-guidance.md)。
