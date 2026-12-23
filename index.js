/** Host 装配入口。各功能从同一页设置读取自己的配置段。 */
import { importShipped } from './lib/shipped.js'
import * as peakValley from './lib/peak-valley/index.js'
import * as candidates from './lib/candidates/index.js'
import * as sessionCreation from './lib/session-creation/index.js'
import * as sessionMessaging from './lib/session-messaging/index.js'
import * as dragReferenceSection from './lib/drag-reference/config.js'
import * as workspaceStatusSection from './lib/workspace-status/config.js'
import * as workspaceMoveSection from './lib/workspace-move/config.js'
import { createWorkspaceMove } from './lib/workspace-move/index.js'
import { registerRelocateTool } from './lib/workspace-move/tool.js'
import * as workspaceTreeMoveSection from './lib/workspace-tree-move/config.js'
import { createWorkspaceTreeMove } from './lib/workspace-tree-move/index.js'
import { registerService } from './lib/service.js'

const [{ default: Schema }] = await Promise.all([importShipped('@deepseek-ai/schemastery')])

export const name = 'oh-my-dsh'

export const inject = ['llm', 'sessions', 'typert']

export const Config = Schema.object({
  peakValley: peakValley.Config,
  candidates: candidates.Config,
  sessionCreation: sessionCreation.Config,
  sessionMessaging: sessionMessaging.Config,
  dragReference: dragReferenceSection.Config,
  workspaceStatus: workspaceStatusSection.Config,
  workspaceMove: workspaceMoveSection.Config,
  workspaceTreeMove: workspaceTreeMoveSection.Config,
})

/**
 * @param ctx 宿主上下文。
 * @param config 已解析的配置；设置页能写的字段是活引用，读值时再取。
 */
export function apply(ctx, config) {
  const sections = {
    peakValley: config?.peakValley ?? {},
    candidates: config?.candidates ?? {},
  }

  peakValley.apply(ctx, sections.peakValley)
  const workspaceMove = createWorkspaceMove(ctx, config?.workspaceMove ?? {})
  // 两个方向共用同一个 DSH 迁移内核，但开关互不牵连：关掉设置页的「工作区
  // 目录」只影响那一页与 relocate_workspace，从侧栏发起的文件夹迁移照常可用。
  const workspaceTreeMove = createWorkspaceTreeMove(ctx, config?.workspaceTreeMove ?? {}, { workspaceMove })
  registerService(ctx, { candidates: sections.candidates, workspaceMove, workspaceTreeMove })
  sessionCreation.apply(ctx, config?.sessionCreation)
  sessionMessaging.apply(ctx, config?.sessionMessaging)
  // 目录迁移需要工作区注册表与可写的域表；精简 profile 缺这些服务时不挂工具，页面照常可选。
  ctx.inject(['tools', 'workspaceRegistry', 'agents'], child => registerRelocateTool(child, workspaceMove))

  // 本插件自带一页 OhMyDSH 设置，关掉宿主按 schema 自动生成的那一份，避免两处编辑同一批字段。
  ctx.inject(['settings'], child => {
    child.effect(
      () => child.settings.configure({ auto: false }, ctx.fiber),
      'oh-my-dsh: own settings page',
    )
  })
}
