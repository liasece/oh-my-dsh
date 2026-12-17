import { importShipped } from '../shipped.js'
import { registerMessageSession } from './tool.js'

const { default: Schema } = await importShipped('@deepseek-ai/schemastery')

export const Config = Schema.object({
  enabled: Schema.boolean().default(true).volatile()
    .description('允许一个独立会话给另一个独立会话发消息，并允许收件方用同一工具回复。'),
})

export function apply(ctx, section) {
  // 精简 profile 可能没有会话入口或查询服务，其余功能照常挂载。
  ctx.inject(
    ['tools', 'agents', 'sessions', 'sessionController', 'sessionQuery', 'sessionProjections', 'workspaceRegistry'],
    async host => {
      const [tools, pipeline, llm, { z }] = await Promise.all([
        importShipped('@deepseek-ai/dsh-tools'),
        importShipped('@deepseek-ai/dsh-tools/pipeline'),
        importShipped('@deepseek-ai/dsh-llm'),
        importShipped('zod'),
      ])
      await registerMessageSession(host, section, {
        defineTool: tools.defineTool,
        AgentToolRegistry: pipeline.AgentToolRegistry,
        createUserMessage: llm.createUserMessage,
        z,
      })
    },
  )
}
