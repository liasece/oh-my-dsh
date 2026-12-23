/**
 * 工作区树迁移的配置段：只有开关。
 *
 * 迁移动作的风险边界（目标必须不存在、正在使用的 Harness 要关闭、失败回滚）
 * 是承诺，不开放调参；关掉后拖动行为退回 DSH 原生（只允许同层重排）。
 */
import { importShipped } from '../shipped.js'

const { default: Schema } = await importShipped('@deepseek-ai/schemastery')

export const Config = Schema.object({
  enabled: Schema.boolean().default(true).volatile()
    .description('允许把工作区拖进另一个工作区树，确认后迁移项目目录、相关 Harness 路径与会话记录。'),
})
