/**
 * 工作区目录迁移的配置段。
 *
 * 只有开关：迁移是一次性动作，没有可以长期调整的参数；策略（目标必须存在、
 * 有会话在跑就拒绝、原日志进备份）不开放配置，改它们等于改产品承诺。
 */
import { importShipped } from '../shipped.js'

const { default: Schema } = await importShipped('@deepseek-ai/schemastery')

export const Config = Schema.object({
  enabled: Schema.boolean().default(true).volatile()
    .description('允许在设置页修改工作区目录，并把它的会话迁移到新目录。'),
})
