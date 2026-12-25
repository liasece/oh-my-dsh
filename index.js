/** Host 装配入口。各功能从同一页设置读取自己的配置段。 */
import { importShipped } from './lib/shipped.js'
import * as peakValley from './lib/peak-valley/index.js'
import * as candidates from './lib/candidates/index.js'
import * as sessionCreation from './lib/session-creation/index.js'
import * as sessionMessaging from './lib/session-messaging/index.js'
import * as dragReferenceSection from './lib/drag-reference/config.js'
import * as workspaceStatusSection from './lib/workspace-status/config.js'
import * as workspaceMoveSection from './lib/workspace-move/config.js'
import { createWorkspaceRecords } from './lib/base/workspace/records.js'
import { createWorkspaceMove, apply as applyWorkspaceTool } from './lib/workspace-move/index.js'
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
  peakValley.apply(ctx, config?.peakValley ?? {})

  // 一个持久化根、一份操作锁。功能入口只传入自己的开关，不能借用同层功能绕过准入。
  const records = createWorkspaceRecords(ctx)
  ctx.effect(() => records.dispose, 'oh-my-dsh: workspace migration lifetime')
  const workspaceMove = createWorkspaceMove(records, config?.workspaceMove)
  const workspaceTreeMove = createWorkspaceTreeMove(records, config?.workspaceTreeMove)
  registerService(ctx, {
    mountCandidates: lifetime => candidates.mountCandidateReader(lifetime, ctx, config?.candidates ?? {}),
    workspaceMove,
    workspaceTreeMove,
  })

  sessionCreation.apply(ctx, config?.sessionCreation)
  sessionMessaging.apply(ctx, config?.sessionMessaging)
  applyWorkspaceTool(ctx, workspaceMove)

  // 本插件自带一页 OhMyDSH 设置，关掉宿主按 schema 自动生成的那一份，避免两处编辑同一批字段。
  ctx.inject(['settings'], child => {
    child.effect(
      () => child.settings.configure({ auto: false }, ctx.fiber),
      'oh-my-dsh: own settings page',
    )
  })
}
