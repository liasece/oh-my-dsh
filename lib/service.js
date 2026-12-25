/** Typert 传输适配。业务端口由 Host 入口装配，控制器不读取配置、会话或工作区。 */
import { importShipped } from './shipped.js'
import { createManifest } from './typert.js'
import { SERVICE } from './remote.js'
import { failureResult, folderFailure } from './base/workspace/failure.js'

const [protocol, zod] = await Promise.all([
  importShipped('@deepseek-ai/dsh-typert-protocol'),
  importShipped('zod'),
])
const z = zod.z ?? zod.default ?? zod

/** 一套预览和执行端口服务菜单和拖动两种传输方法。 */
async function folderRequest(port, method, request) {
  if (!port) return { ok: false, code: 'unavailable', message: '工作区文件夹迁移未装配' }
  try {
    return await port[method](request)
  } catch (error) {
    return folderFailure(error)
  }
}

export function registerService(ctx, { mountCandidates, workspaceMove, workspaceTreeMove }) {
  const { Remote, TypertRemoteService, createTypertRemoteInfo } = protocol
  /** `@Remote` 标记产生的实例初始化器。 */
  const remoteInitializers = []

  class OhMyDshController extends TypertRemoteService {
    constructor(serviceCtx) {
      super(serviceCtx, SERVICE)
      for (const initializer of remoteInitializers) initializer.call(this)
      this.readCandidates = mountCandidates(serviceCtx)
    }

    candidates(request, signal) {
      return this.readCandidates(request, signal)
    }

    workspaces() {
      return workspaceMove.list()
    }

    async moveWorkspace(request) {
      try {
        return { ok: true, ...await workspaceMove.move(request) }
      } catch (error) {
        return failureResult(error)
      }
    }

    previewWorkspaceTreeMove(request) {
      return folderRequest(workspaceTreeMove, 'preview', request)
    }

    moveWorkspaceTree(request) {
      return folderRequest(workspaceTreeMove, 'move', request)
    }

    previewWorkspaceFolderMove(request) {
      return folderRequest(workspaceTreeMove, 'preview', request)
    }

    moveWorkspaceFolder(request) {
      return folderRequest(workspaceTreeMove, 'move', request)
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
}
