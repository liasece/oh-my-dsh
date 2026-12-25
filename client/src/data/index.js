import { createResource } from '../base/data/resource.js'
import { createApi, mountRemote } from './api.js'
import { createSettings } from './settings.js'
import { createSidebar } from './sidebar.js'

export function mountClient(ctx, z) {
  return mountRemote(ctx, z)
}

export { createSidebar }

function catalogGroups(catalog) {
  return (Array.isArray(catalog?.groups) ? catalog.groups : []).map(group => ({
    id: String(group.id),
    models: (Array.isArray(group.models) ? group.models : []).map(model => ({
      id: String(model.id),
      name: typeof model.name === 'string' && model.name ? model.name : String(model.id),
    })),
  }))
}

// 每次 remote.ohMyDsh 注入都有独立的授权生命周期。只有宿主能确认会话轮次，
// 最后一个槽位释放时丢弃其候选，下次进入由 Host 按日志序号去重。
export function createClientData(ctx) {
  const api = createApi(ctx)
  let active = true
  const settings = createSettings(ctx, () => active)
  const catalog = createResource(async () => catalogGroups(await api.catalog()))
  const candidates = createResource((id, signal) => api.candidates(id, signal))
  // 重启前宿主内存索引可能比已提交的域表旧。只保留尚未被列表确认的路径差异。
  const unindexed = new Map()
  function applyPaths(list, confirm = false) {
    if (!unindexed.size || !list.available) return list
    return { ...list, workspaces: list.workspaces.map(row => {
      const patch = unindexed.get(row.id)
      if (!patch) return row
      if (confirm && (row.path === patch.path || (patch.previous.size && !patch.previous.has(row.path)))) {
        unindexed.delete(row.id)
        return row
      }
      return { ...row, path: patch.path }
    }) }
  }
  const workspaces = createResource(() => api.workspaces(), list => applyPaths(list, true))
  const sidebar = createSidebar(ctx)
  const previews = new Map()
  let writing = false

  function preview(request) {
    if (!active || !settings.enabled('workspaceTreeMove')) return Promise.resolve()
    const key = JSON.stringify([request.workspaceId, request.targetWorkspaceId, request.targetPath])
    const token = {}
    previews.set(key, token)
    return Promise.resolve().then(() => {
      if (previews.get(key) === token) return api.preview(request)
    }).then(result => {
      if (previews.get(key) === token) return result
    }, error => {
      if (previews.get(key) === token) throw error
    }).finally(() => {
      if (previews.get(key) === token) previews.delete(key)
    })
  }

  async function move(request, folder) {
    const feature = folder ? 'workspaceTreeMove' : 'workspaceMove'
    if (!active || !settings.enabled(feature)) return { ok: false, code: 'disabled' }
    if (writing) return { ok: false, code: 'busy' }
    writing = true
    try {
      const result = await (folder ? api.moveFolder(request) : api.moveDirectory(request))
      if (!active) return
      if (result?.ok && result.toPath) {
        previews.clear()
        // 私有索引无法重建时，重读会拿到旧路径。只更新已经确认的路径。
        if (result.reindexed === false) {
          const rows = result.workspaces ?? []
          const paths = new Map(rows.map(row => [row.id, row]))
          paths.set(request.workspaceId, result)
          for (const [id, row] of paths) {
            const previous = unindexed.get(id)?.previous ?? new Set()
            if (row.fromPath) previous.add(row.fromPath)
            unindexed.set(id, { previous, path: row.toPath })
          }
          workspaces.replace('list', applyPaths)
        } else {
          unindexed.delete(request.workspaceId)
          for (const row of result.workspaces ?? []) unindexed.delete(row.id)
          workspaces.query.refresh('list')
        }
      }
      return result
    } catch (error) {
      // 连接中断不证明命令失败。只核对列表，不重发移动命令。
      if (!active) return
      workspaces.query.refresh('list')
      throw error
    } finally {
      writing = false
    }
  }

  return {
    settings, sidebar,
    catalog: catalog.query, candidates: candidates.query,
    workspace: {
      list: workspaces.query, preview,
      moveDirectory: request => move(request, false),
      moveFolder: request => move(request, true),
      canPickDirectory: () => active && api.canPickDirectory(),
      pickDirectory: async () => {
        if (!active) return
        const path = await api.pickDirectory()
        if (active) return path
      },
    },
    referenceReady: () => active && api.referenceReady(),
    reconnect() {
      previews.clear()
      for (const resource of [catalog, candidates, workspaces]) resource.refreshActive()
    },
    dispose() {
      active = false
      unindexed.clear()
      previews.clear()
      for (const resource of [catalog, candidates, workspaces]) resource.dispose()
    },
  }
}
