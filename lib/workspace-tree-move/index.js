/**
 * 工作区文件夹迁移的宿主装配。
 *
 * 拖动把工作区挂到另一棵树、或从侧栏菜单指定完整目标路径时，实际发生的是
 * 磁盘上的项目文件夹整体移动；随后还有四组事实要跟着改：DSH 的工作区记录
 * 与会话日志、Codex 与 Claude Code 的项目/会话路径、其它记录的旧绝对路径，
 * 以及备份。先完整规划，确认第三方 Harness 没有在用，再按「外部记录 →
 * 文件夹 → DSH 记录」执行；任一步失败都按「文件夹搬回 → DSH 记录反向 →
 * 外部文件回滚」恢复。
 *
 * 只移动源工作区以及它路径下的已登记子工作区（整个子树）；目标不能是源自己
 * 的子孙，避免把目录移进自己的里面。拖动入口的目标是目标工作区下的同名子
 * 目录；菜单入口的目标是调用方给的完整路径，可以只改最后一段来完成重命名。
 */
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { readdir, readFile, realpath, rename, stat } from 'node:fs/promises'
import { MoveRefusal, applyWorkspaceMove, collectProjectSessions } from '../workspace-move/core.js'
import { failureResult } from '../workspace-move/index.js'
import { attachedSessions } from '../workspace-move/sessions.js'
import { SESSION_LOG, projectDir, projectKey } from '../workspace-move/paths.js'
import { inspectLog } from '../workspace-move/jsonl.js'
import { planCodex } from './codex.js'
import { planClaude } from './claude.js'
import { detectRunningHarnesses } from './running.js'
import { FileTransaction, exists } from './transaction.js'
import { baseName, childPath, isSameOrInside, remapPath, samePath } from './paths.js'

const BACKUP_DIRECTORY = 'workspace-move'

/** 迁移子树的纯路径规则；测试与其它适配器复用。 */
export { remapPath, isSameOrInside, samePath } from './paths.js'

/**
 * @param ctx 宿主上下文（需要 workspaceRegistry、storageDomain、sessions）。
 * @param section 本功能配置段，只有 `enabled`。
 * @param options 测试注入：home、detectRunning、stamp、backupRoot。
 */
export function createWorkspaceTreeMove(ctx, section, options = {}) {
  const enabled = () => (typeof section?.enabled?.get === 'function' ? section.enabled.get() : section?.enabled) !== false
  const home = options.home ?? homedir()
  const detectRunning = options.detectRunning ?? (roots => detectRunningHarnesses({ roots }))
  const moveWorkspace = options.workspaceMove
  const stampOf = options.stamp ?? (() => new Date().toISOString().replace(/[:.]/g, '-'))

  function requireServices() {
    const registry = ctx.get('workspaceRegistry')
    if (registry === undefined || typeof registry.list !== 'function') {
      throw new MoveRefusal('unavailable', '当前部署没有工作区注册表，无法迁移到另一个工作区')
    }
    if (moveWorkspace === undefined) {
      throw new MoveRefusal('unavailable', '当前部署没有工作区迁移内核')
    }
    return registry
  }

  function sessionsRoot() {
    const persistence = ctx.get('sessionPersistence')
    const root = persistence?.config?.root
    if (typeof root === 'string' && root.length > 0) return root
    return join(home, '.dsh', 'sessions')
  }

  function workspaces() {
    const registry = requireServices()
    return registry.list().map(workspace => ({
      id: workspace.id,
      title: workspace.title,
      path: workspace.path,
      sessionIds: Array.isArray(workspace.sessionIds) ? [...workspace.sessionIds] : [],
    }))
  }

  async function canonicalCwd(cwd) {
    if (typeof cwd !== 'string' || cwd.length === 0) return undefined
    try {
      return await realpath(cwd)
    } catch {
      return cwd
    }
  }

  /**
   * 正在跑回合的会话，口径与 `workspace-move` 共用（见 `sessions.js`）。
   *
   * 「已 attach」不等于「正在运行」：被定时任务唤醒过一次的空闲会话会一直
   * 留在 `sessions.list()` 里，按它判定会让整个子树永远迁不走。
   */
  async function liveSessions() {
    const out = []
    for (const session of attachedSessions(ctx)) {
      if (!session.running) continue
      const cwd = await canonicalCwd(session.cwd)
      if (cwd !== undefined) out.push({ id: session.id, cwd })
    }
    return out
  }

  function harnessSummary(plan, running) {
    return {
      id: plan.id,
      name: plan.name,
      exists: plan.exists,
      running: running,
      sessions: plan.sessions,
      settings: plan.settings,
      files: plan.files,
      directories: plan.directories,
    }
  }

  /**
   * 生成预览/执行的同一份计划。所有拒绝都用 MoveRefusal，details 会同时
   * 带回给预览界面，所以即使因为 Harness 正在运行被挡住，弹窗也能显示路径
   * 和受影响的记录。
   */
  async function buildPlan(request) {
    if (!enabled()) throw new MoveRefusal('disabled', '功能已在设置里关闭')
    if (request === null || typeof request !== 'object') {
      throw new MoveRefusal('invalid-request', '缺少工作区参数')
    }
    const { workspaceId, targetWorkspaceId, targetPath } = request
    const exactTarget = typeof targetPath === 'string' && targetPath.trim() !== ''
    if (exactTarget && typeof targetWorkspaceId === 'string' && targetWorkspaceId !== '') {
      throw new MoveRefusal('invalid-request', '目标文件夹与目标工作区只能选一个')
    }
    const all = workspaces()
    const source = all.find(workspace => workspace.id === workspaceId)
    if (source === undefined) throw new MoveRefusal('unknown-workspace', `找不到工作区：${workspaceId}`)
    let target
    if (!exactTarget) {
      if (typeof targetWorkspaceId !== 'string' || targetWorkspaceId === '') {
        throw new MoveRefusal('target-missing', '请把工作区拖到目标工作区上')
      }
      if (targetWorkspaceId === workspaceId) throw new MoveRefusal('target-same', '不能把工作区迁移到它自己下面')
      target = all.find(workspace => workspace.id === targetWorkspaceId)
      if (target === undefined) throw new MoveRefusal('unknown-workspace', `找不到目标工作区：${targetWorkspaceId}`)
    }

    const fromPath = source.path
    let fromIsDirectory = false
    try {
      fromIsDirectory = (await stat(fromPath)).isDirectory()
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
    if (!fromIsDirectory) {
      throw new MoveRefusal('source-missing', `源项目目录已经不存在：${fromPath}`, {
        workspaceId: source.id, title: source.title,
        ...(target === undefined ? {} : { targetWorkspaceId: target.id, targetTitle: target.title }),
        fromPath,
      })
    }
    let targetCanonical
    let toPath
    let targetTitle
    let targetParent
    if (exactTarget) {
      const raw = targetPath.trim()
      if (!isAbsolute(raw)) throw new MoveRefusal('target-relative', `目标文件夹必须是绝对路径：${raw}`, { fromPath })
      const name = baseName(raw)
      if (name === '' || name === '.' || name === '..') {
        throw new MoveRefusal('invalid-target', `目标文件夹不是有效的目录名：${raw}`, { fromPath })
      }
      const parent = dirname(raw)
      try {
        const info = await stat(parent)
        if (!info.isDirectory()) throw new MoveRefusal('target-not-directory', `目标父目录不是目录：${parent}`)
      } catch (error) {
        if (error instanceof MoveRefusal) throw error
        if (error?.code === 'ENOENT') throw new MoveRefusal('target-missing', `目标父目录不存在：${parent}`)
        throw error
      }
      targetParent = await realpath(parent)
      targetCanonical = targetParent
      toPath = childPath(targetParent, name)
      targetTitle = name
    } else {
      targetCanonical = target.path
      try {
        const info = await stat(target.path)
        if (!info.isDirectory()) throw new MoveRefusal('target-not-directory', `目标不是目录：${target.path}`)
        targetCanonical = await realpath(target.path)
      } catch (error) {
        if (error instanceof MoveRefusal) throw error
        if (error?.code === 'ENOENT') throw new MoveRefusal('target-missing', `目标目录不存在：${target.path}`)
        throw error
      }
      const name = baseName(fromPath)
      if (name === '') throw new MoveRefusal('invalid-source', '不能迁移磁盘根目录作为工作区', { fromPath })
      toPath = childPath(targetCanonical, name)
      targetParent = targetCanonical
      targetTitle = target.title
    }
    if (isSameOrInside(targetCanonical, fromPath)) {
      throw new MoveRefusal('target-inside-source', '不能把工作区移进它自己的子目录', {
        workspaceId: source.id, title: source.title,
        ...(target === undefined ? { targetTitle } : { targetWorkspaceId: target.id, targetTitle }),
        fromPath, toPath: undefined,
      })
    }

    const baseDetails = {
      workspaceId: source.id,
      title: source.title,
      ...(target === undefined ? {} : { targetWorkspaceId: target.id }),
      targetTitle,
      ...(exactTarget ? { targetPath: toPath } : {}),
      fromPath,
      toPath,
    }
    if (samePath(toPath, fromPath)) {
      throw new MoveRefusal('target-same', '这个工作区已经直接位于目标工作区树中', baseDetails)
    }
    if (await exists(toPath)) {
      throw new MoveRefusal('target-exists', `目标目录下已有同名项目：${toPath}`, baseDetails)
    }
    // 跨文件系统的 rename 会失败；那时外部配置与 DSH 记录可能已经改过。预览
    // 阶段就先比较设备号，别让用户确认后才在回滚里收场。
    const fromInfo = await stat(fromPath)
    const parentInfo = await stat(targetParent)
    if (fromInfo.dev !== parentInfo.dev) {
      throw new MoveRefusal('target-cross-device', '项目目录与目标不在同一个文件系统，请先把目录放到目标所在磁盘再迁移', baseDetails)
    }

    // 整个子树随文件夹一起移动：源工作区与它的所有已登记子工作区都换成新前缀。
    const affected = all
      .filter(workspace => isSameOrInside(workspace.path, fromPath))
      .map(workspace => ({
        ...workspace,
        toPath: remapPath(workspace.path, fromPath, toPath),
      }))
    const affectedIds = new Set(affected.map(workspace => workspace.id))
    const outside = all.filter(workspace => !affectedIds.has(workspace.id))
    for (const workspace of affected) {
      if (workspace.toPath === undefined) throw new MoveRefusal('invalid-source', `无法映射子工作区路径：${workspace.path}`, baseDetails)
      const owner = outside.find(other => samePath(other.path, workspace.toPath))
      if (owner !== undefined) {
        throw new MoveRefusal('target-owned', `新路径已被工作区「${owner.title}」占用：${workspace.toPath}`, {
          ...baseDetails, workspaceId: workspace.id, toPath: workspace.toPath,
        })
      }
    }
    affected.sort((left, right) => left.path.length - right.path.length)
    const workspacesView = affected.map(workspace => ({
      id: workspace.id,
      title: workspace.title,
      fromPath: workspace.path,
      toPath: workspace.toPath,
      sessionCount: workspace.sessionIds.length,
    }))
    const sessionCount = workspacesView.reduce((total, workspace) => total + workspace.sessionCount, 0)

    const live = (await liveSessions()).filter(session => isSameOrInside(session.cwd, fromPath))
    if (live.length > 0) {
      throw new MoveRefusal('live-sessions', '这个工作区树里还有 DSH 会话在跑回合，等它们结束再迁移', {
        ...baseDetails, workspaces: workspacesView, sessionCount, sessionIds: live.map(session => session.id),
      })
    }

    const harnessPlans = await Promise.all([
      planCodex({ home, fromPath, toPath }),
      planClaude({ home, fromPath, toPath }),
    ])
    const detection = await detectRunning([fromPath])
    const running = detection?.harnesses ?? []
    const harnessViews = [
      {
        id: 'dsh', name: 'DSH', exists: true, running: false,
        sessions: sessionCount, settings: workspacesView.length, files: 0, directories: workspacesView.length,
      },
      ...harnessPlans.map(plan => harnessSummary(plan, running.some(item => item.id === plan.id))),
    ]
    const result = {
      ok: true,
      mode: exactTarget ? 'path' : 'tree',
      ...baseDetails,
      workspaces: workspacesView,
      sessionCount,
      harnesses: harnessViews,
      running,
      runningChecked: detection?.checked !== false,
      ...(detection?.checked === false ? { runningReason: detection.reason ?? 'process-list-unavailable' } : {}),
    }
    // 内核只扫每条工作区记录的精确目录，深一些的目录（例如源下的
    // `packages/a/sub`，而工作区只登记到 `packages/a`）里的会话会被落下。
    // 把源子树下其余项目键也找出来，先用同一套「写新日志 + 备份旧目录」
    // 的流程搬走。
    const extras = await findExtraProjects(sessionsRoot(), fromPath, toPath, affected)
    const extraSessions = extras.reduce((total, item) => total + item.sessions.length, 0)
    if (extras.length > 0) {
      harnessViews[0].sessions += extraSessions
      harnessViews[0].directories += extras.length
      result.sessionCount += extraSessions
    }
    if (running.length > 0) {
      const names = [...new Set(running.map(item => item.name))].join('、')
      throw new MoveRefusal('harness-running', `检测到第三方 Harness 正在使用这个工作区：${names}。请先关闭后重试。`, result)
    }
    return {
      result,
      state: {
        source, target, targetTitle, fromPath, toPath, affected, harnessPlans, sessionCount, harnessViews, extras, extraSessions,
      },
    }
  }

  /** 预览：返回可序列化的计划，运行检测与冲突都在此时就以稳定 code 报出。 */
  async function preview(request) {
    try {
      return (await buildPlan(request)).result
    } catch (error) {
      const failure = failureResult(error)
      return { ...(failure.details ?? {}), ok: false, code: failure.code, message: failure.message }
    }
  }

  /**
   * 执行迁移。入口会重新规划（确认从预览到点击之间状态没有变化）；失败时
   * 按「DSH 记录反向迁移 → 文件夹移回 → 外部文件恢复」的顺序回滚。
   */
  async function move(request) {
    if (!enabled()) throw new MoveRefusal('disabled', '功能已在设置里关闭')
    const { result, state } = await buildPlan(request)
    const stamp = stampOf()
    const sessionsDir = sessionsRoot()
    const backupBase = options.backupRoot ?? join(sessionsDir, '..', 'backups', BACKUP_DIRECTORY)
    const backupDir = join(backupBase, stamp)
    const tx = new FileTransaction(join(backupDir, 'harness-files'))
    await tx.init()
    // 深层工作区先迁移，父目录的记录在后；任一失败都把先前已完成的搬回去。
    const ordered = [...state.affected].sort((left, right) => right.path.length - left.path.length)
    const completed = []
    const extraReports = []
    let folderMoved = false
    try {
      for (const plan of state.harnessPlans) {
        if (plan.exists) await plan.apply(tx)
      }
      await moveDirectory(state.fromPath, state.toPath)
      folderMoved = true
      // 工作区记录没覆盖到的深层项目先搬；它们没有工作区记录要改。
      for (const extra of state.extras) {
        extraReports.push(await applyWorkspaceMove(extra, {
          backupRoot: backupBase,
          stamp: `${stamp}-extra`,
          writeRecord: async () => {},
        }))
      }
      for (const workspace of ordered) {
        const report = await moveWorkspace.moveUnchecked(
          { workspaceId: workspace.id, targetPath: workspace.toPath },
          { stamp },
        )
        completed.push({ workspace, report })
      }
      tx.commit()
      const moved = [
        ...completed.flatMap(item => item.report.moved),
        ...extraReports.flatMap(report => report.moved),
      ]
      const skipped = [
        ...completed.flatMap(item => item.report.skipped),
        ...extraReports.flatMap(report => report.skipped),
      ]
      // 已加载但空闲的会话不挡迁移，可它们的写句柄仍钉着刚搬走的旧目录；
      // 重启 DSH 之前继续对话会写不进日志，结果里要点出这些会话。
      const resident = [...new Set(completed.flatMap(item => item.report.resident ?? []))]
      return {
        ok: true,
        mode: result.mode,
        workspaceId: state.source.id,
        title: state.source.title,
        ...(state.target === undefined ? {} : { targetWorkspaceId: state.target.id }),
        targetTitle: state.targetTitle,
        ...(state.target === undefined ? { targetPath: state.toPath } : {}),
        fromPath: state.fromPath,
        toPath: state.toPath,
        workspaces: result.workspaces,
        sessionCount: result.sessionCount,
        harnesses: state.harnessViews,
        running: [],
        runningChecked: result.runningChecked,
        movedTotal: moved.length,
        moved,
        skipped,
        bytes: completed.reduce((total, item) => total + (item.report.bytes ?? 0), 0)
          + extraReports.reduce((total, report) => total + (report.bytes ?? 0), 0),
        backupDir,
        resident,
        // 深层项目没有工作区记录可重索引，DSH 的内存会话索引只会随重启重扫；
        // 只要有这类会话就如实报告「需要重启」，而不是假装已对齐。
        reindexed: state.extras.length === 0 && completed.every(item => item.report.reindexed !== false),
      }
    } catch (error) {
      const rollbackErrors = []
      if (folderMoved) {
        try {
          await moveDirectory(state.toPath, state.fromPath)
          folderMoved = false
        } catch (rollbackError) {
          rollbackErrors.push(`目录移回失败：${rollbackError?.message ?? rollbackError}`)
        }
        // 目录回原处后，先把深层项目搬回旧项目键，再反向迁移工作区记录。
        for (const [index, report] of [...extraReports.entries()].reverse()) {
          const extra = state.extras[index]
          try {
            // 反向时日志已经在新目录，`dir` 要指到新位置，否则 apply 会从
            // 已经搬空的旧目录读文件。
            await applyWorkspaceMove({
              ...extra,
              fromPath: extra.toPath,
              toPath: extra.fromPath,
              fromDirectory: extra.toDirectory,
              toDirectory: extra.fromDirectory,
              fromKey: extra.toKey,
              toKey: extra.fromKey,
              collisions: [],
              sessions: extra.sessions.map(session => ({
                ...session,
                dir: join(extra.toDirectory, session.entryName),
              })),
            }, { backupRoot: backupBase, stamp: `${stamp}-extra-rollback`, writeRecord: async () => {} })
          } catch (rollbackError) {
            rollbackErrors.push(`深层项目「${report.title ?? extra.title}」回滚失败：${rollbackError?.message ?? rollbackError}`)
          }
        }
        // 从旧到新改回去。
        for (const item of [...completed].reverse()) {
          try {
            await moveWorkspace.moveUnchecked(
              { workspaceId: item.workspace.id, targetPath: item.workspace.path },
              { stamp: `${stamp}-rollback` },
            )
          } catch (rollbackError) {
            rollbackErrors.push(`工作区「${item.workspace.title}」记录回滚失败：${rollbackError?.message ?? rollbackError}`)
          }
        }
      }
      const fileErrors = await tx.rollback()
      rollbackErrors.push(...fileErrors)
      if (rollbackErrors.length > 0) {
        const message = `${String(error?.message ?? error)}；回滚没有完全成功：${rollbackErrors.join('；')}`
        if (error instanceof MoveRefusal) error.message = message
        else error.message = message
      }
      throw error
    }
  }

  return { enabled, preview, move }
}

/**
 * 移动整个项目文件夹：只走同一次 `rename`，要么原子成功、要么原样不动。
 *
 * 不提供「复制后删源」的跨文件系统兜底：复制半途失败、或复制成功但删源失败，
 * 都会留下两份或半份目录，而迁移已经改写了 DSH 与第三方记录，此时无论继续
 * 还是回滚都可能把记录指向不完整的那一份。跨盘迁移直接拒绝，由用户先把目录
 * 放到同一文件系统再试。
 */
async function moveDirectory(from, to) {
  try {
    await rename(from, to)
  } catch (error) {
    if (error?.code === 'EXDEV') {
      throw new MoveRefusal('target-cross-device', '项目目录与目标不在同一个文件系统，请先把目录放到目标所在磁盘再迁移', {
        fromPath: from, toPath: to,
      })
    }
    throw error
  }
}

/**
 * 读取一个项目目录下某条会话日志的头部 cwd。项目目录名是有损编码，只有头部
 * 才能确认这个目录真的属于源子树；读不出时返回 undefined，按「不动」处理。
 */
async function projectCwdOf(directory) {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const dir = join(directory, entry.name)
    const names = await readdir(dir).catch(() => [])
    const logs = names.filter(name => SESSION_LOG.test(name)).sort()
    if (logs.length === 0) continue
    const name = logs[logs.length - 1]
    try {
      const buffer = await readFile(join(dir, name))
      const { header } = inspectLog(buffer, {}, name.endsWith('.zstd') ? 'zstd' : 'none')
      if (typeof header?.cwd === 'string' && header.cwd.length > 0) return header.cwd
    } catch {
      // 断尾或损坏的日志不能用来判定归属，换下一条会话看。
    }
  }
  return undefined
}

/**
 * 找出源子树里没有对应工作区记录的项目目录（例如会话 cwd 在更深一层的子目录）。
 * 迁移只按工作区记录搬到精确目录，这些会话否则会留在旧项目键下成为孤儿。
 * 返回与 `applyWorkspaceMove` 计划同形的对象，用同一套写新日志 + 备份旧目录。
 */
async function findExtraProjects(root, fromPath, toPath, affected) {
  const covered = new Set(affected.map(workspace => projectKey(workspace.path)))
  // 项目键按路径前缀生成，但编码有损；先按前缀缩小候选，再由日志头确认。
  const prefix = projectKey(fromPath).replace(/--$/, '')
  const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
  const extras = []
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(prefix)) continue
    const fromDirectory = join(root, entry.name)
    const cwd = await projectCwdOf(fromDirectory)
    if (cwd === undefined || !isSameOrInside(cwd, fromPath)) continue
    const fromKey = projectKey(cwd)
    if (covered.has(fromKey)) continue
    covered.add(fromKey)
    const targetPath = remapPath(cwd, fromPath, toPath)
    if (targetPath === undefined) continue
    const toDirectory = projectDir(root, targetPath)
    const collected = await collectProjectSessions(root, cwd)
    if (collected.sessions.length === 0) continue
    const existing = new Set()
    for (const target of await readdir(toDirectory, { withFileTypes: true }).catch(() => [])) {
      if (target.isDirectory()) existing.add(target.name)
    }
    extras.push({
      workspaceId: `tree-extra:${fromKey}`,
      title: basename(cwd),
      fromPath: cwd,
      toPath: targetPath,
      fromDirectory,
      toDirectory,
      fromKey,
      toKey: projectKey(targetPath),
      sessions: collected.sessions,
      collisions: collected.sessions.filter(session => existing.has(session.entryName)).map(session => session.id),
    })
  }
  return extras
}
