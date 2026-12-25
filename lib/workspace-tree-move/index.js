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
import { dirname, isAbsolute, join } from 'node:path'
import { realpath, rename, stat } from 'node:fs/promises'
import { MoveRefusal, folderFailure } from '../base/workspace/failure.js'
import { findExtraProjects } from './extra-projects.js'
import { planCodex } from './codex.js'
import { planClaude } from './claude.js'
import { detectRunningHarnesses } from './running.js'
import { FileTransaction, exists } from './transaction.js'
import { baseName, childPath, isSameOrInside, remapPath, samePath } from './paths.js'

/** 迁移子树的纯路径规则；测试与其它适配器复用。 */
export { remapPath, isSameOrInside, samePath } from './paths.js'

/**
 * @param records 由 Host 入口装配的工作区记录端口。
 * @param section 本功能配置段，只有 `enabled`。
 * @param options 测试注入：home、detectRunning、stamp。
 */
export function createWorkspaceTreeMove(records, section, options = {}) {
  const enabled = () => (typeof section?.enabled?.get === 'function' ? section.enabled.get() : section?.enabled) !== false
  const home = options.home ?? homedir()
  const detectRunning = options.detectRunning ?? (roots => detectRunningHarnesses({ roots }))
  const stampOf = options.stamp ?? (() => new Date().toISOString().replace(/[:.]/g, '-'))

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
  async function buildPlan(request, view) {
    if (request === null || typeof request !== 'object') {
      throw new MoveRefusal('invalid-request', '缺少工作区参数')
    }
    const { workspaceId, targetWorkspaceId, targetPath } = request
    const exactTarget = typeof targetPath === 'string' && targetPath.trim() !== ''
    if (exactTarget && typeof targetWorkspaceId === 'string' && targetWorkspaceId !== '') {
      throw new MoveRefusal('invalid-request', '目标文件夹与目标工作区只能选一个')
    }
    const all = view.workspaces()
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

    const live = (await view.liveSessions()).filter(session => isSameOrInside(session.cwd, fromPath))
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
    const extras = await findExtraProjects(view.root, fromPath, toPath, affected)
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
        source, target, targetTitle, fromPath, toPath, affected, harnessPlans, harnessViews, extras,
      },
    }
  }

  /** 预览：返回可序列化的计划，运行检测与冲突都在此时就以稳定 code 报出。 */
  async function preview(request) {
    try {
      if (!enabled()) throw new MoveRefusal('disabled', '功能已在设置里关闭')
      return (await buildPlan(request, records.read())).result
    } catch (error) {
      return folderFailure(error)
    }
  }

  /**
   * 执行迁移。入口会重新规划（确认从预览到点击之间状态没有变化）；失败时
   * 按「文件夹移回 → DSH 记录恢复 → 外部文件恢复」的顺序回滚。
   */
  async function move(request) {
    return await records.exclusive(enabled, operation => moveTree(request, operation))
  }

  async function moveTree(request, operation) {
    const { result, state } = await buildPlan(request, operation)
    // 预览和第三方检测期间开关或登记路径可能已变，不能按旧路径落盘。
    const checkSource = () => {
      operation.check()
      const current = new Map(operation.workspaces().map(item => [item.id, item.path]))
      for (const entry of state.affected) {
        if (current.get(entry.id) !== entry.path) throw new Error('迁移期间工作区路径发生变化，请重试')
      }
      if (state.target && current.get(state.target.id) !== state.target.path) {
        throw new Error('迁移期间目标工作区路径发生变化，请重试')
      }
    }
    checkSource()
    const stamp = stampOf()
    const backupDir = join(operation.backupRoot, stamp)
    const tx = new FileTransaction(join(backupDir, 'harness-files'))
    await tx.init()
    // 深层工作区先迁移，父目录的记录在后；任一失败都把先前已完成的搬回去。
    const ordered = [...state.affected].sort((left, right) => right.path.length - left.path.length)
    const registered = []
    const unregistered = []
    const addUndo = action => tx.addUndo(action)
    let folderMoved = false
    try {
      for (const plan of state.harnessPlans) {
        if (plan.exists) await plan.apply(tx)
      }
      checkSource()
      await moveDirectory(state.fromPath, state.toPath)
      folderMoved = true
      // 工作区记录没覆盖到的深层项目先搬；它们没有工作区记录要改。
      for (const extra of state.extras) {
        unregistered.push(await operation.moveExtra(extra, { stamp: `${stamp}-extra`, addUndo }))
      }
      for (const workspace of ordered) {
        registered.push(await operation.move(
          { workspaceId: workspace.id, targetPath: workspace.toPath },
          { stamp, addUndo },
        ))
      }
      const reports = [...registered, ...unregistered]
      const moved = reports.flatMap(report => report.moved)
      const skipped = reports.flatMap(report => report.skipped)
      const resident = [...new Set(reports.flatMap(report => report.resident))]
      tx.commit()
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
        bytes: reports.reduce((total, report) => total + report.bytes, 0),
        backupDir,
        resident,
        // 深层项目没有工作区记录可重索引，DSH 的内存会话索引只会随重启重扫；
        // 只要有这类会话就如实报告「需要重启」，而不是假装已对齐。
        reindexed: reports.every(report => report.reindexed),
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
      }
      // 每个已提交的 DSH 项目都登记了自己的备份与本次新增目录。反向重扫
      // 会把目标原有会话也挪回源项目，还会丢掉被跳过的原件与遗留文件。
      const fileErrors = await tx.rollback()
      rollbackErrors.push(...fileErrors)
      if (rollbackErrors.length > 0) {
        const message = `${String(error?.message ?? error)}；回滚没有完全成功：${rollbackErrors.join('；')}`
        throw new Error(message, { cause: error })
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
    if (await exists(to)) throw new MoveRefusal('target-exists', `目标目录已存在：${to}`)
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
