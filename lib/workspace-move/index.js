/**
 * 工作区目录迁移的宿主装配：把规则层接到 DSH 真实状态上。
 *
 * 这里只做三件事：找出工作区与会话、判断有没有会话正在运行、把结果写回 DSH
 * 自己的存储。真正的文件搬运与头部改写全部留在 `core.js`，那边不依赖 cordis，
 * 测试与命令行脚本可以脱离宿主直接跑。
 *
 * 写工作区记录走的是宿主已经打开的 `workspace` 域表，而不是自己改 JSON：域表
 * 负责原子落盘、变更事件与恢复标记，客户端也靠它的 `domain/changed` 更新侧栏。
 * 但域表之外，`workspaceRegistry` 还有一份内存索引（会话 → cwd），迁移必须把
 * 它一起对齐，否则下一次改名/归档会按旧索引把会话从工作区里剔掉。
 */
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { realpath } from 'node:fs/promises'
import { MoveRefusal, applyWorkspaceMove, planWorkspaceMove } from './core.js'
import { attachedSessions, checkAttached } from './sessions.js'

/** 迁移备份放在 DSH 主目录下，与会话根目录同级，便于用户自己找回。 */
const BACKUP_DIRECTORY = 'workspace-move'

// 设置、工具和文件夹迁移都能同时收到请求。特别是不同工作区也会改同一份
// Codex / Claude 设置，必须把整次规划、写入和失败回滚放在同一临界区。
const moving = new WeakSet()

export async function withMoveLock(registry, run) {
  if (moving.has(registry)) throw new Error('另一个工作区正在迁移，请稍后重试')
  moving.add(registry)
  try {
    return await run()
  } finally {
    moving.delete(registry)
  }
}

/**
 * 宿主侧迁移端口。方法全部是「怎么做一次迁移」，把拒绝原因翻译成稳定 code，
 * 界面据此显示双语提示。
 * @param ctx - 插件宿主上下文。
 * @param section - 本功能配置段（只有 `enabled`）。
 * @returns 供 Remote 与工具共用的端口对象。
 */
export function createWorkspaceMove(ctx, section) {
  const enabled = () => (typeof section?.enabled?.get === 'function' ? section.enabled.get() : section?.enabled) !== false

  /** 会话根目录：优先用持久化后端自己的配置，取不到再用路径反推。 */
  function sessionsRoot() {
    const persistence = ctx.get('sessionPersistence')
    const root = persistence?.config?.root
    if (typeof root === 'string' && root.length > 0) return root
    const located = persistence?.locate?.({ id: 'session-probe', cwd: '/' })?.path
    if (typeof located === 'string') return dirname(dirname(dirname(located)))
    return join(homedir(), '.dsh', 'sessions')
  }

  /** 域表：读现有记录、写回新 path。 */
  function workspaceTable() {
    const domain = ctx.get('storageDomain')?.get?.('workspace')
    return domain?.table?.('workspaces')
  }

  function requireServices() {
    const registry = ctx.get('workspaceRegistry')
    if (registry === undefined) throw new MoveRefusal('unavailable', '当前部署没有工作区注册表，无法修改工作区目录')
    return { registry, root: sessionsRoot() }
  }

  /** 规范化路径；目录已经不在时退回原写法，比较交给调用方。 */
  async function canonical(path) {
    if (typeof path !== 'string' || path.length === 0) return path
    try {
      return await realpath(path)
    } catch {
      return path
    }
  }

  /** 已 attach 的会话，cwd 已规范化；运行状态由调用方分开取用。 */
  async function attached() {
    const out = []
    for (const session of attachedSessions(ctx)) {
      const cwd = await canonical(session.cwd)
      if (cwd !== undefined) out.push({ id: session.id, cwd, running: session.running })
    }
    return out
  }

  /**
   * 正在跑回合的会话，用于挡住「有会话正在写的工作区」。
   *
   * 只算 `agents.get(id).status === 'running'`，不算「已 attach」：被定时任务
   * 唤醒过一次的空闲会话会一直留在 `sessions.list()` 里，按它判定会让工作区
   * 永远迁不走。这些空闲会话的写句柄仍然指着旧路径，所以迁移结果里会报出
   * 需要重启的会话数，见 `checkAttached`。
   *
   * cwd 两侧都要规范化：工作区记录里存的是建区时的 realpath 结果，而会话的
   * header.cwd 可能带着用户当初写的写法（软链路径）。只比字符串会让一个正在
   * 写入的工作区看起来「没有会话在跑」，然后带着别人正在写的日志一起搬走。
   */
  async function liveSessions() {
    return (await attached()).filter(session => session.running).map(({ id, cwd }) => ({ id, cwd }))
  }

  /** 工作区记录快照；界面与迁移都从这一份取，避免来源不一致。 */
  async function snapshot(options = {}) {
    const { registry } = requireServices()
    const workspaces = []
    for (const workspace of registry.list()) {
      workspaces.push({
        id: workspace.id,
        title: workspace.title,
        path: workspace.path,
        sessionCount: workspace.sessionIds.length,
        canonicalPath: await canonical(workspace.path),
      })
    }
    const output = { available: true, enabled: enabled(), workspaces }
    if (options.withLive !== false) {
      const attachedNow = await attached()
      const live = attachedNow.filter(session => session.running)
      output.live = live.length
      for (const workspace of workspaces) {
        workspace.liveCount = live.filter(session => session.cwd === workspace.canonicalPath).length
        // 已加载但空闲的会话不挡迁移，但迁完必须重启；界面上要和「正在运行」分开说。
        workspace.residentCount = attachedNow.filter(session => !session.running && session.cwd === workspace.canonicalPath).length
      }
    }
    for (const workspace of workspaces) delete workspace.canonicalPath
    return output
  }

  function recordFor(workspaceId) {
    const { registry } = requireServices()
    const workspace = registry.get(workspaceId)
    if (workspace === undefined) throw new MoveRefusal('unknown-workspace', `找不到工作区：${workspaceId}`)
    return { id: workspace.id, title: workspace.title, path: workspace.path, sessionIds: workspace.sessionIds }
  }

  /** 同一份输入同时供预演与执行使用，两者看到的拒绝条件必须一致。 */
  async function planFor({ workspaceId, targetPath }) {
    const { registry, root } = requireServices()
    const record = recordFor(workspaceId)
    const others = registry.list()
      .filter(workspace => workspace.id !== workspaceId)
      .map(workspace => ({ id: workspace.id, title: workspace.title, path: workspace.path }))
    return planWorkspaceMove({
      sessionsRoot: root,
      record,
      workspaces: others,
      liveSessions: await liveSessions(),
      targetPath,
    })
  }

  /**
   * 让宿主内存里的工作区索引跟上磁盘事实。
   *
   * 记录路径与会话的 cwd 索引都在 `workspaceRegistry` 的字段上；这些字段不是
   * 公开 API，所以每一步都做能力检查，改不动就如实报告 `reindexed: false`，
   * 由界面提示重启 DSH 完成索引重建——数据本身已经落好。
   * @param workspaceId - 被迁移的工作区。
   * @param sessionIds - 迁移过的会话。
   * @param toPath - 新目录。
   * @param plan - 迁移计划；其中每个会话的日志头部可补齐宿主缺失的索引项。
   * @returns 内存索引是否已对齐。
   */
  function reindex(workspaceId, sessionIds, toPath, plan) {
    const registry = ctx.get('workspaceRegistry')
    if (registry === undefined) return false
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

  /** 写工作区记录：域表在场就用域表，否则直接拒绝而不是留下半套状态。 */
  async function writeRecord(workspaceId, toPath) {
    const table = workspaceTable()
    if (table === undefined || typeof table.update !== 'function') {
      throw new MoveRefusal('unavailable', '当前部署没有可写的工作区域表，已取消迁移')
    }
    await table.update(workspaceId, record => ({ ...record, path: toPath, updatedAt: new Date().toISOString() }))
  }

  return {
    enabled,
    /** 设置页列出工作区时要的数据。 */
    async list() {
      if (!enabled()) return { available: true, enabled: false, workspaces: [] }
      try {
        return await snapshot()
      } catch (error) {
        if (error instanceof MoveRefusal) return { available: false, enabled: true, workspaces: [], code: error.code, message: error.message }
        throw error
      }
    },
    /**
     * 执行迁移：校验 → 写新日志 → 旧目录进备份 → 改工作区记录 → 对齐内存索引。
     * @param request - 工作区 id 与目标目录。
     * @returns 迁移报告（含备份位置与内存索引是否已对齐）。
     */
    async move(request) {
      if (!enabled()) throw new MoveRefusal('disabled', '功能已在设置里关闭')
      return await withMoveLock(requireServices().registry, () => moveWorkspace(request, { enabled }))
    },
    /**
     * 供插件里的其它功能（工作区文件夹迁移）复用迁移内核。
     *
     * 两个开关彼此独立：关掉设置页里的「工作区目录」只应关掉那一页和
     * `relocate_workspace`，不应让另一项功能借用同一套规则时也失效。
     * `stamp` 让一次文件夹迁移里的多个工作区共用一个备份目录，便于界面一次提示。
     * @param request 工作区 id 与目标目录。
     * @param options 备份时间戳。
     */
    async moveUnchecked(request, options = {}) {
      return await moveWorkspace(request, options)
    },
  }

  /**
   * 执行一次工作区迁移。两个入口共用，只有是否检查总开关由入口决定。
   * @param request 工作区 id 与目标目录。
   * @param options 文件夹迁移共用的备份时间戳与撤销登记。
   */
  async function moveWorkspace({ workspaceId, targetPath }, options = {}) {
    const plan = await planFor({ workspaceId, targetPath })
    const checkSource = () => {
      if (options.enabled?.() === false) throw new MoveRefusal('disabled', '功能已在设置里关闭')
      if (recordFor(workspaceId).path !== plan.fromPath) throw new Error('迁移期间工作区路径发生变化，请重试')
    }
    checkSource()
    const { root } = requireServices()
    let resident = []
    const report = await applyWorkspaceMove(plan, {
      backupRoot: join(root, '..', 'backups', BACKUP_DIRECTORY),
      stamp: options.stamp ?? new Date().toISOString().replace(/[:.]/g, '-'),
      beforeBackup: () => {
        checkSource()
        resident = checkAttached(ctx, plan)
      },
      writeRecord: path => writeRecord(workspaceId, path),
      addUndo: rollback => options.addUndo?.(async () => {
        await rollback()
        await writeRecord(workspaceId, plan.fromPath)
        reindex(workspaceId, report.moved, plan.fromPath, plan)
      }),
    })
    // 域表已提交。私有索引接口变化只能要求重启，不能让调用方误报整次迁移失败。
    let reindexed = false
    try {
      reindexed = reindex(workspaceId, report.moved, report.toPath, plan)
    } catch {}
    return { ...report, reindexed, resident }
  }
}

/** 把拒绝与意外错误统一成 Remote 结果，客户端不必解析异常。 */
export function failureResult(error) {
  if (error instanceof MoveRefusal) {
    return { ok: false, code: error.code, message: error.message, details: error.details ?? {} }
  }
  return { ok: false, code: 'io', message: String(error?.message ?? error) }
}
