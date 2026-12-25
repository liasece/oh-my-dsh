/**
 * 两种迁移共用 DSH 的会话根目录、运行状态、域表和内存索引。每次操作绑定一次注册表，
 * 防止异步等待后用新 profile 的索引和路径去改旧 profile 的数据。
 */
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { realpath } from 'node:fs/promises'
import { applyWorkspaceMove, planWorkspaceMove } from './core.js'
import { MoveRefusal } from './failure.js'
import { attachedSessions, checkAttached } from './sessions.js'

// 锁覆盖第三方适配器、目录、域表和回滚，同一注册表下不同工作区也可能共用配置。
// Cordis 可能在每次读取服务时创建新代理。两个入口必须用同一持久化根标识写入范围。
const moving = new Set()

async function canonical(path) {
  if (typeof path !== 'string' || !path) return undefined
  try {
    return await realpath(path)
  } catch {
    // 项目已经搬到新位置时，旧目录只能按原登记路径核对。
    return path
  }
}

export function createWorkspaceRecords(ctx, { home = homedir(), backupRoot } = {}) {
  let mounted = true

  function sessionsRoot() {
    const persistence = ctx.get('sessionPersistence')
    const root = persistence?.config?.root
    if (typeof root === 'string' && root.length > 0) return root
    const located = persistence?.locate?.({ id: 'session-probe', cwd: '/' })?.path
    if (typeof located === 'string') return dirname(dirname(dirname(located)))
    return join(home, '.dsh', 'sessions')
  }

  function registryOf() {
    if (!mounted) throw new MoveRefusal('unavailable', '插件已卸载')
    const registry = ctx.get('workspaceRegistry')
    if (typeof registry?.list !== 'function') throw new MoveRefusal('unavailable', '当前部署没有工作区注册表，无法修改工作区目录')
    return registry
  }

  function read() {
    return viewOf(registryOf())
  }

  function viewOf(registry) {
    const root = sessionsRoot()
    const workspaces = () => registry.list().map(({ id, title, path, sessionIds }) => ({
      id, title, path, sessionIds: Array.isArray(sessionIds) ? [...sessionIds] : [],
    }))

    async function attached() {
      const out = []
      for (const session of attachedSessions(ctx)) {
        const cwd = await canonical(session.cwd)
        if (cwd !== undefined) out.push({ ...session, cwd })
      }
      return out
    }

    async function liveSessions() {
      return (await attached()).filter(session => session.running)
    }

    async function summary() {
      const sessions = await attached()
      const rows = []
      for (const { id, title, path, sessionIds } of workspaces()) {
        const cwd = await canonical(path)
        const owned = sessions.filter(session => session.cwd === cwd)
        const liveCount = owned.filter(session => session.running).length
        rows.push({ id, title, path, sessionCount: sessionIds.length, liveCount, residentCount: owned.length - liveCount })
      }
      return { workspaces: rows, live: sessions.filter(session => session.running).length }
    }

    return { root, workspaces, liveSessions, summary }
  }

  // 只在独占操作内提供写入能力。开关由本次入口提供，两个开关彼此独立。
  async function exclusive(enabled, run) {
    if (!enabled()) throw new MoveRefusal('disabled', '功能已在设置里关闭')
    const registry = registryOf()
    const view = viewOf(registry)
    if (moving.has(view.root)) throw new Error('另一个工作区正在迁移，请稍后重试')
    const backup = backupRoot ?? join(view.root, '..', 'backups', 'workspace-move')
    const table = ctx.get('storageDomain')?.get?.('workspace')?.table?.('workspaces')
    let active = true

    function check() {
      if (!mounted || !active || !enabled()) throw new MoveRefusal('disabled', '迁移已结束或功能已关闭')
      if (sessionsRoot() !== view.root) throw new Error('迁移期间会话目录发生变化，请重试')
    }

    async function writeRecord(id, path) {
      if (typeof table?.update !== 'function') throw new MoveRefusal('unavailable', '当前部署没有可写的工作区域表，已取消迁移')
      await table.update(id, record => ({ ...record, path, updatedAt: new Date().toISOString() }))
    }

    // 未登记的深层项目也有会话日志，但没有可写回的工作区记录。
    async function apply(plan, { stamp, addUndo } = {}, registered = true) {
      const id = plan.workspaceId
      function checkSource() {
        check()
        if (registered && registry.get(id)?.path !== plan.fromPath) throw new Error('迁移期间工作区路径发生变化，请重试')
      }
      checkSource()
      let resident
      const report = await applyWorkspaceMove(plan, {
        backupRoot: backup,
        stamp: stamp ?? new Date().toISOString().replace(/[:.]/g, '-'),
        beforeBackup() {
          checkSource()
          resident = checkAttached(ctx, plan)
        },
        writeRecord(path) {
          checkSource()
          if (registered) return writeRecord(id, path)
        },
        addUndo: rollback => addUndo?.(async () => {
          await rollback()
          if (registered) {
            await writeRecord(id, plan.fromPath)
            reindex(registry, id, report.moved, plan.fromPath, plan)
          }
        }),
      })
      // 域表已经提交，私有索引形状变化只能要求重启，不能误报迁移失败。
      let reindexed = false
      if (registered) {
        try {
          reindexed = reindex(registry, id, report.moved, report.toPath, plan)
        } catch {}
      }
      return { ...report, reindexed, resident }
    }

    async function move({ workspaceId, targetPath }, options) {
      const workspaces = view.workspaces()
      const record = workspaces.find(workspace => workspace.id === workspaceId)
      if (!record) throw new MoveRefusal('unknown-workspace', `找不到工作区：${workspaceId}`)
      const plan = await planWorkspaceMove({
        sessionsRoot: view.root, record, workspaces, liveSessions: await view.liveSessions(), targetPath,
      })
      return await apply(plan, options)
    }

    moving.add(view.root)
    try {
      return await run({ ...view, backupRoot: backup, check, move, moveExtra: (plan, options) => apply(plan, options, false) })
    } finally {
      active = false
      moving.delete(view.root)
    }
  }

  return { read, exclusive, dispose() { mounted = false } }
}

/**
 * 让宿主内存里的工作区索引跟上磁盘事实。
 *
 * 记录路径与会话的 cwd 索引都在 `workspaceRegistry` 的字段上；这些字段不是
 * 公开 API，所以每一步都做能力检查，改不动就如实报告 `reindexed: false`，
 * 由界面提示重启 DSH 完成索引重建——数据本身已经落好。
 * @param registry - 本次迁移持有的宿主注册表。
 * @param workspaceId - 被迁移的工作区。
 * @param sessionIds - 迁移过的会话。
 * @param toPath - 新目录。
 * @param plan - 迁移计划；其中每个会话的日志头部可补齐宿主缺失的索引项。
 * @returns 内存索引是否已对齐。
 */
function reindex(registry, workspaceId, sessionIds, toPath, plan) {
  const entity = typeof registry.get === 'function' ? registry.get(workspaceId) : undefined
  if (entity === undefined || entity.record === null || typeof entity.record !== 'object') return false
  const paths = registry.sessionPaths
  const headers = registry.headers
  const invalid = registry.invalidSessionPaths
  const missing = registry.missingSessionPaths
  if (!(paths instanceof Map) || !(headers instanceof Map)) return false
  // 先在内存里把要做的事算完、检查完，任何一步拼不出完整形状就不动
  // `entity.record`；只改一半会让下一次 `setTitle` 按旧索引裁剪会话列表。
  if (invalid !== undefined && !(invalid instanceof Map)) return false
  if (missing !== undefined && !(missing instanceof Map) && !(missing instanceof Set)) return false

  const plannedHeaders = new Map()
  for (const session of plan?.sessions ?? []) {
    if (typeof session?.id !== 'string' || session.header === null || typeof session.header !== 'object') continue
    plannedHeaders.set(session.id, session.header)
  }
  const nextHeaders = new Map()
  for (const id of sessionIds) {
    const header = headers.get(id)
    if (header !== undefined && (header === null || typeof header !== 'object')) return false
    // 0.3.0 的 headers 是 getSessionHeaders() 的来源，删掉条目会让它抛错；
    // 日志头部已经写成新 cwd，这里把内存快照也换成同一个值。缺失的索引项从
    // 迁移计划里的原头部补齐，而不是放着它在那之后抛出。
    const source = header ?? plannedHeaders.get(id)
    if (source === undefined) return false
    nextHeaders.set(id, { ...source, cwd: toPath })
  }
  const record = entity.record
  const beforeIds = Array.isArray(record.sessionIds) ? [...record.sessionIds] : undefined

  for (const id of sessionIds) {
    paths.set(id, toPath)
    if (invalid !== undefined) invalid.delete(id)
    headers.set(id, nextHeaders.get(id))
    // 旧目录曾经缺失时会在 missing 集合里留痕，迁移后目标目录已经存在。
    if (missing !== undefined) missing.delete(id)
  }
  entity.record = { ...record, path: toPath, updatedAt: new Date().toISOString() }

  // 写后自检：path、成员关系与 getSessionHeaders() 都要能读，否则宁可让
  // 界面提示重启，也不要留下一个下一次操作会抛错或裁剪成员的半套索引。
  if (entity.path !== toPath) return false
  if (beforeIds !== undefined && JSON.stringify(entity.record.sessionIds) !== JSON.stringify(beforeIds)) return false
  for (const id of sessionIds) {
    if (paths.get(id) !== toPath || headers.get(id)?.cwd !== toPath) return false
  }
  if (typeof entity.getSessionHeaders === 'function') {
    try {
      entity.getSessionHeaders()
    } catch {
      return false
    }
  }
  return true
}
