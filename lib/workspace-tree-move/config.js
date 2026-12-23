/**
 * 工作区文件夹迁移的配置段：只有开关。
 *
 * 迁移动作的风险边界（目标必须不存在、正在使用的 Harness 要关闭、失败回滚）
 * 是承诺，不开放调参；关掉后菜单入口消失，拖动退回 DSH 原生（只允许同层重排）。
 */
import { importShipped } from '../shipped.js'

const { default: Schema } = await importShipped('@deepseek-ai/schemastery')

export const Config = Schema.object({
  enabled: Schema.boolean().default(true).volatile()
    .description('允许拖动工作区到另一棵树，或从侧栏菜单移动到目标文件夹；确认后迁移项目目录、相关 Harness 路径与会话记录。'),
})
