# OhMyDSH

一个 DSH 插件，一页设置。峰谷动态、提示词候选、拖动引用、会话创建、会话消息、工作区目录迁移、工作区文件夹迁移和工作区状态各自独立开关。输入历史归 DSH。目录迁移只改记录，文件夹迁移还移动项目文件夹。

## 开发导航

- 先读开发文档的[架构约束与改动落点](docs/development.md#架构约束与改动落点)，按[目录职责](docs/development.md#目录职责)找到 Host、浏览器、智能体工具和迁移脚本的入口。
- 沿[宿主 API 约定](docs/development.md#宿主-api-约定)核对授权、运行边界和资源收尾。按[验证与门禁](docs/development.md#验证与门禁)生成浏览器入口，执行 `npm test`、`npm run check` 和迁移测试。
- [产品文档](docs/product.md)说明功能目的和边界。[运维文档](docs/operations.md)说明兼容、安装、排障、发布与回滚。
- 配置与行为见 [README](README.md) 和[英文版](README.en.md)，版本差异见[变更记录](CHANGELOG.md)。

## 工作方式

以用户最新要求和已确认的产品决策确定目标，以实际入口、配置、宿主契约和测试核实现状。修改行为时同步检查配置、双语界面、文档和测试。尚未确认的判断写入对应文档的待确认部分。

动手前检查工作区，保护他人的暂存、未暂存和未跟踪内容。测试使用隔离目录和替身，避开真实会话、项目目录和安装实例。跨项目约定见 [OPC 公司共同工作约定](/Users/jansen/src/liasece/OPC/organization/shared-guidance.md)。
