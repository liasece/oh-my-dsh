/**
 * 合并后的 Typert 服务：一个 `ohMyDsh` 服务提供候选、工作区目录和文件夹迁移。
 *
 * 各功能只关心自己的配置段与业务逻辑，挂载、取消与生命周期在这里统一处理：
 *   - `candidates` 沿用「每个会话按日志长度去重」的缓存；
 *   - `workspaces` / `moveWorkspace` 读写工作区注册表与会话日志，业务在
 *     `workspace-move` 里，这里只把拒绝翻译成带 code 的结果。
 */
import { importShipped } from './shipped.js'
import { createManifest } from './typert.js'
import { SERVICE } from './remote.js'
import { createCandidateCache, enabled as candidatesEnabled } from './candidates/index.js'
import { failureResult } from './workspace-move/index.js'

const [protocol, zod] = await Promise.all([
  importShipped('@deepseek-ai/dsh-typert-protocol'),
  importShipped('zod'),
])
const z = zod.z ?? zod.default ?? zod

/** 没有候选时的统一形状。 */
const none = reason => ({ suggestions: [], reason })

/**
 * 注册 `ohMyDsh` 服务并挂上清单。
 * @param ctx 宿主上下文（需要 `typert`、`sessions`）。
 * @param options 各功能自己的配置段与端口。
 * @returns 候选缓存句柄。
 */
export function registerService(ctx, options) {
  const { Remote, TypertRemoteService, createTypertRemoteInfo } = protocol
  const { candidates, workspaceMove, workspaceTreeMove } = options
  const cache = createCandidateCache(ctx, candidates)
  /** `@Remote` 标记产生的实例初始化器。 */
  const remoteInitializers = []

  class OhMyDshController extends TypertRemoteService {
    constructor(serviceCtx) {
      super(serviceCtx, SERVICE)
      for (const initializer of remoteInitializers) initializer.call(this)
      // 关闭开关后浏览器直接停止调用，不能等下一次 RPC 再取消生成。
      serviceCtx.on('settings/document-updated', () => {
        if (!candidatesEnabled(candidates)) cache.abortAll()
      })
      serviceCtx.on('session/event', (session, event) => {
        if (event?.type === 'turn/start') cache.drop(session.id)
      })
      serviceCtx.on('agent/disposed', ({ agent }) => cache.drop(agent.session.id))
      serviceCtx.effect(() => () => cache.abortAll(), 'oh-my-dsh: 取消未完成的候选生成')
    }

    /**
     * 为刚结束一个回合的会话生成下一条提示词候选。
     * @param sessionId - 会话身份。
     * @param signal - 调用方取消；只停止这次等待，不停止共享的生成。
     * @returns 候选列表，或空列表与抑制原因。
     */
    async candidates({ sessionId }, signal) {
      if (!candidatesEnabled(candidates)) {
        cache.abortAll()
        return none('disabled')
      }
      const session = ctx.sessions.get(sessionId)
      if (session === undefined) return none('session-inactive')
      const boundary = ctx.get?.('agents')?.turnBoundaryOf?.(session)
      if (boundary?.openTurnStartSeq != null) return none('not-at-turn-end')
      return await cache.get(session, signal)
    }

    /**
     * 列出工作区，供设置页选择要改目录的那一个。
     * @returns 工作区列表；部署缺少注册表时 `available: false`。
     */
    async workspaces() {
      return await workspaceMove.list()
    }

    /**
     * 把一个工作区连同它的会话迁到新目录。
     * @param request - 工作区 id 与目标目录。
     * @returns 迁移报告；失败时带原因码，工作区保持原样。
     */
    async moveWorkspace(request) {
      try {
        return { ok: true, ...await workspaceMove.move(request) }
      } catch (error) {
        return failureResult(error)
      }
    }

    /**
     * 预览把工作区拖入另一个工作区树后的迁移计划。
     * @param request - 源工作区与目标工作区 id。
     * @returns 计划、受影响记录数与第三方 Harness 运行情况；不可执行时带原因码。
     */
    async previewWorkspaceTreeMove(request) {
      if (workspaceTreeMove === undefined) return { ok: false, code: 'unavailable', message: '工作区文件夹迁移未装配' }
      return await workspaceTreeMove.preview(request)
    }

    /**
     * 执行工作区文件夹迁移：移动项目文件夹并更新 DSH、Codex、Claude Code 的记录。
     * @param request - 源工作区与目标工作区 id。
     * @returns 迁移报告；失败时带原因码，已做修改回滚。
     */
    async moveWorkspaceTree(request) {
      if (workspaceTreeMove === undefined) return { ok: false, code: 'unavailable', message: '工作区文件夹迁移未装配' }
      try {
        return await workspaceTreeMove.move(request)
      } catch (error) {
        const failure = failureResult(error)
        // 与 preview 同一形状：失败时也把 running / workspaces 等预览字段
        // 平铺出来，Remote 的结果 schema 才能把「先关闭 Harness」的名单
        // 带回浏览器；嵌套在 details 里会被结果校验裁掉。
        return { ...(failure.details ?? {}), ok: false, code: failure.code, message: failure.message }
      }
    }

    /**
     * 预览把工作区移动到菜单里指定的目标文件夹。
     * @param request - 源工作区与完整目标路径。
     * @returns 与拖动预览同形的计划。
     */
    async previewWorkspaceFolderMove(request) {
      if (workspaceTreeMove === undefined) return { ok: false, code: 'unavailable', message: '工作区文件夹迁移未装配' }
      return await workspaceTreeMove.preview(request)
    }

    /**
     * 把工作区移动到指定目标文件夹；与拖动入口共用同一套校验、回滚与备份。
     * @param request - 源工作区与完整目标路径。
     * @returns 迁移报告；失败时带原因码，已做修改会回滚。
     */
    async moveWorkspaceFolder(request) {
      if (workspaceTreeMove === undefined) return { ok: false, code: 'unavailable', message: '工作区文件夹迁移未装配' }
      try {
        return await workspaceTreeMove.move(request)
      } catch (error) {
        const failure = failureResult(error)
        return { ...(failure.details ?? {}), ok: false, code: failure.code, message: failure.message }
      }
    }
  }

  // 清单也决定实例的 Remote 标记，避免前端能看到声明，Host 却漏注册方法。
  const manifest = createManifest(createTypertRemoteInfo, z)
  for (const { method: name } of manifest.descriptors) {
    Remote(OhMyDshController.prototype[name], {
      kind: 'method',
      name,
      static: false,
      private: false,
      addInitializer: initializer => remoteInitializers.push(initializer),
    })
  }

  ctx.typert.register(manifest)
  ctx.plugin(OhMyDshController)

  return { cache }
}
