/**
 * 面向 agent 的工作区目录迁移工具。
 *
 * 与设置页共用同一个宿主端口（`workspace-move/index.js`），差别只在入口：页面上
 * 用户点确认，这里由 agent 代用户执行。三条边界必须一致：只动一个工作区、目标
 * 目录必须已存在、有会话正在运行就不动。原日志一律进备份，迁移可回退。
 */
import { importShipped } from '../shipped.js'

const TOOL = 'relocate_workspace'
/** 结果里最多带回多少条会话 id；完整数量用 movedTotal 表示。 */
const LIST_LIMIT = 20

/**
 * 按 id、路径或标题找到工作区。
 * @param registry - 工作区注册表。
 * @param requested - 用户给出的标识。
 * @returns 工作区实体。
 */
function workspaceFor(registry, requested) {
  const workspaces = registry.list()
  const match = registry.get(requested) ?? workspaces.find(workspace => workspace.path === requested)
  if (match) return match
  const byTitle = workspaces.filter(workspace => workspace.title === requested)
  if (byTitle.length === 1) return byTitle[0]
  if (byTitle.length > 1) throw new Error('Several projects have that name. Use the exact project path or ID.')
  throw new Error('No registered DSH project matches that name, path or ID.')
}

/**
 * 注册 `relocate_workspace`。
 * @param ctx - 宿主上下文（需要 `tools`、`workspaceRegistry`）。
 * @param workspaceMove - 迁移端口。
 */
export async function registerRelocateTool(ctx, workspaceMove) {
  const [tools] = await Promise.all([importShipped('@deepseek-ai/dsh-tools')])
  const enabled = () => workspaceMove.enabled()
  const available = agent => enabled() && agent !== undefined && agent.session.header.origin !== 'subagent'

  ctx.tools.register(tools.defineTool({
    name: TOOL,
    description: 'Change a DSH project\'s directory and migrate every conversation stored under the old path. Use only when the user asks to move a project. Fails while any conversation of that project is open. Old logs are kept as a backup, and the project folder itself is not moved.',
    parameters: {
      workspace: { type: 'string', required: true, description: 'Project to move: its exact name, path or ID.' },
      path: { type: 'string', required: true, description: 'New project directory. Must be an absolute path that already exists; create it first if needed.' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          code: { type: 'string' },
          message: { type: 'string' },
          workspaceId: { type: 'string' },
          title: { type: 'string' },
          fromPath: { type: 'string' },
          toPath: { type: 'string' },
          movedTotal: { type: 'number' },
          moved: { type: 'array', items: { type: 'string' } },
          skipped: { type: 'array', items: { type: 'string' } },
          backupDir: { type: 'string' },
          reindexed: { type: 'boolean' },
        },
      },
      render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }],
    },
    async execute(args, exec) {
      if (!available(exec.agent)) throw new Error('Moving a project is unavailable here.')
      const registry = ctx.get('workspaceRegistry')
      if (registry === undefined) throw new Error('This deployment has no project registry.')
      const workspace = workspaceFor(registry, args.workspace)
      try {
        const report = await workspaceMove.move({ workspaceId: workspace.id, targetPath: args.path })
        return {
          ok: true,
          workspaceId: report.workspaceId,
          title: report.title,
          fromPath: report.fromPath,
          toPath: report.toPath,
          movedTotal: report.moved.length,
          moved: report.moved.slice(0, LIST_LIMIT),
          skipped: report.skipped.map(entry => entry.id).slice(0, LIST_LIMIT),
          backupDir: report.backupDir,
          reindexed: report.reindexed,
        }
      } catch (error) {
        return { ok: false, code: error?.code ?? 'io', message: String(error?.message ?? error) }
      }
    },
  }), { when: ({ agent }) => available(agent) })
}
