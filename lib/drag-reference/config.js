/**
 * 拖动引用的配置段。
 *
 * 功能完全在浏览器半边实现：监听拖放、往草稿里插芯片。Host 这边只保留开关，
 * 让同一个字段同时被设置页和 `cordis.patch.yml` 管到，部署时能一键关掉。
 */
import { importShipped } from '../shipped.js'

const { default: Schema } = await importShipped('@deepseek-ai/schemastery')

export const Config = Schema.object({
  enabled: Schema.boolean().default(true).volatile()
    .description('允许把侧栏里的会话或工作区拖到输入框，落成一条引用。'),
})
