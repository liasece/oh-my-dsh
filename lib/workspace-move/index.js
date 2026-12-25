import { importShipped } from '../shipped.js'
import { registerRelocateTool } from './tool.js'
import { MoveRefusal } from '../base/workspace/failure.js'

/** 设置和 relocate_workspace 共用目录迁移入口。磁盘文件夹由另一个入口负责。 */
export function createWorkspaceMove(records, section) {
  const enabled = () => (typeof section?.enabled?.get === 'function' ? section.enabled.get() : section?.enabled) !== false

  return {
    enabled,
    async list() {
      if (!enabled()) return { available: true, enabled: false, workspaces: [] }
      try {
        const summary = await records.read().summary()
        return enabled()
          ? { available: true, enabled: true, ...summary }
          : { available: true, enabled: false, workspaces: [] }
      } catch (error) {
        if (error instanceof MoveRefusal) return { available: false, enabled: true, workspaces: [], code: error.code, message: error.message }
        throw error
      }
    },
    move(request, authorized = () => true) {
      return records.exclusive(() => enabled() && authorized(), operation => operation.move(request))
    },
  }
}

/** 与其它 Agent 工具一样，运行依赖只在具备相关服务的宿主上解析。 */
export function apply(ctx, workspaceMove) {
  ctx.inject(['tools', 'workspaceRegistry', 'agents'], async host => {
    const [tools, pipeline] = await Promise.all([
      importShipped('@deepseek-ai/dsh-tools'),
      importShipped('@deepseek-ai/dsh-tools/pipeline'),
    ])
    registerRelocateTool(host, workspaceMove, {
      AgentToolRegistry: pipeline.AgentToolRegistry,
      defineTool: tools.defineTool,
    })
  })
}
