/**
 * 工作区会话状态的配置段。
 *
 * 功能完全在浏览器半边实现：读宿主的会话状态表，在侧栏工作区行上补一个聚合
 * 状态点。Host 这边只保留开关，让同一个字段同时被设置页和 `cordis.patch.yml`
 * 管到，部署时能一键关掉。
 */
import { importShipped } from '../shipped.js'

const { default: Schema } = await importShipped('@deepseek-ai/schemastery')

export const Config = Schema.object({
  enabled: Schema.boolean().default(true).volatile()
    .description('在侧栏工作区行显示该工作区及其子工作区的会话聚合状态点，点击打开最需要关注的会话。'),
})
