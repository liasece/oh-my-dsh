/**
 * 面向 agent 的工作区目录迁移工具。
 *
 * 与设置页共用同一个宿主端口（`workspace-move/index.js`），差别只在入口：页面上
 * 用户点确认，这里由 agent 代用户执行。三条边界必须一致：只动一个工作区、目标
 * 目录必须已存在、有会话正在跑回合就不动。原日志一律进备份，迁移可回退。
 * 只被加载、当前空闲的会话不挡迁移，但结果里会列出它们的 id，让 agent 提醒用户
 * 先重启 DSH 再继续用那些会话。
 */
import { importShipped } from '../shipped.js'
import { mountAgentTool, topLevelAgentGate } from '../agent-tools.js'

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
  const [tools, pipeline] = await Promise.all([
    importShipped('@deepseek-ai/dsh-tools'),
    importShipped('@deepseek-ai/dsh-tools/pipeline'),
  ])
  const enabled = () => workspaceMove.enabled()
  const topLevel = topLevelAgentGate(ctx)
  // 计划模式里不提供写 DSH 记录的工具；这是 0.3.0 迁移时统一三处准入的结果。
  const available = agent => enabled() && topLevel(agent)

  mountAgentTool(ctx, pipeline.AgentToolRegistry, tools.defineTool({
    name: TOOL,
    description: 'Change a DSH project\'s directory and migrate every conversation stored under the old path. Use only when the user asks to move a project. Fails while any conversation of that project is running a turn. Conversations that are merely loaded but idle do not block the move, but their write handles keep pointing at the old directory, so the user must restart DSH before using them again; their ids are reported in `resident`. Old logs are kept as a backup, and the project folder itself is not moved.',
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
          resident: { type: 'array', items: { type: 'string' } },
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
          resident: report.resident ?? [],
        }
      } catch (error) {
        return { ok: false, code: error?.code ?? 'io', message: String(error?.message ?? error) }
      }
    },
  }), available)
}
