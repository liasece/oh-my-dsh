/**
 * 工作区迁移的规则层。
 *
 * 一次迁移要同时改三处事实，缺一处会话就会「消失」：
 *   1. 会话日志落在以 cwd 命名的项目目录下（`<sessionsRoot>/--…--/<sessionId>`）；
 *   2. 每条日志头部单独记着 cwd；
 *   3. 工作区记录里的 path。
 * 这里只处理 1 与 2，第 3 步交给调用方（宿主写域表、脚本写文件），因为它们对
 * 「谁拥有这份状态」的答案不同。
 *
 * 所有拒绝都是显式的 `MoveRefusal`：迁移用户数据时，宁可什么都不做，也不要
 * 做一半。写入顺序是「先在新目录写全，再挪旧目录到备份，最后改工作区记录」，
 * 改记录失败时按备份回滚。
 */
import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, open, readdir, readFile, realpath, rename, rm, rmdir, stat } from 'node:fs/promises'
import { dirname, join, posix, win32 } from 'node:path'
import { inspectLog, rewriteLogCwd } from './jsonl.js'
import { SESSION_LOG, projectDir, projectKey } from './paths.js'

/** 迁移被拒绝：带稳定的机器可读 code，界面按 code 选文案。 */
export class MoveRefusal extends Error {
  constructor(code, message, details = {}) {
    super(message)
    this.name = 'MoveRefusal'
    this.code = code
    this.details = details
  }
}

const pathApi = platform => (platform === 'win32' ? win32 : posix)

/**
 * 目标目录是否已经登记在另一个工作区上。同一目录只能有一个工作区，否则
 * 侧栏会出现两个同路径分组，会话归属也无法判定。
 * @param workspaces - 其他工作区的 `{ id, path }`。
 * @param canonical - 目标目录的规范化路径。
 * @returns 命中的工作区，或 undefined。
 */
export function owningWorkspace(workspaces, canonical, platform = process.platform) {
  return workspaces.find(workspace => samePath(workspace.path, canonical, platform))
}

// 只看最终运行状态会漏掉在复制期间启动又结束的回合。目录版本还覆盖新会话与新日志世代。
function version(info) {
  return info && `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}`
}

/**
 * 收集某个项目目录下的会话，按目录而不是按工作区记录：工作区记录里漏登记
 * 的会话（子会话、迁移前遗留）同样要跟着走，否则它们留在旧目录成为孤儿。
 * @param sessionsRoot - 会话根目录。
 * @param cwd - 工作区当前目录。
 * @returns 会话列表，每项带目录、日志文件与头部。
 */
export async function collectProjectSessions(sessionsRoot, cwd) {
  const directory = projectDir(sessionsRoot, cwd)
  const source = await infoOf(directory)
  const versions = [[directory, version(source)]]
  if (!source) return { directory, sessions: [], versions }
  if (!source.isDirectory()) throw new Error(`源会话目录不是普通目录：${directory}`)
  const entries = await readdir(directory, { withFileTypes: true })
  const sessions = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const dir = join(directory, entry.name)
    versions.push([dir, version(await infoOf(dir))])
    const names = await readdir(dir)
    const logs = names.filter(name => SESSION_LOG.test(name)).sort()
    if (logs.length === 0) continue
    const others = names.filter(name => !SESSION_LOG.test(name)).sort()
    let bytes = 0
    for (const name of logs) {
      const path = join(dir, name)
      const info = await infoOf(path)
      if (!info?.isFile()) throw new Error(`会话日志不是普通文件：${path}`)
      versions.push([path, version(info)])
      bytes += Number(info.size)
    }
    // 头部是会话身份的唯一真源：目录名只是转义后的 id，可能被人改过。
    const first = logs[logs.length - 1]
    const buffer = await readFile(join(dir, first))
    const { header } = inspectLog(buffer, {}, first.endsWith('.zstd') ? 'zstd' : 'none')
    if (typeof header.cwd !== 'string' || !samePath(header.cwd, cwd, process.platform)) {
      throw new Error(`会话 ${header.id} 的 cwd 与项目目录不一致，无法确认归属：${cwd}`)
    }
    sessions.push({
      id: header.id,
      dir,
      entryName: entry.name,
      logs,
      others,
      header,
      bytes,
    })
  }
  sessions.sort((left, right) => left.id.localeCompare(right.id))
  return { directory, sessions, versions }
}

/**
 * 校验并生成迁移计划。只读，供界面确认与工具预演共用。
 * @param options - 会话根目录、工作区记录、其他工作区、正在跑回合的会话、目标目录。
 * @returns 迁移计划。
 * @throws {MoveRefusal} 目标不可用或有会话正在运行时。
 */
export async function planWorkspaceMove(options) {
  const { sessionsRoot, record, workspaces = [], liveSessions = [], targetPath, platform = process.platform } = options
  const api = pathApi(platform)
  if (typeof targetPath !== 'string' || targetPath.length === 0) {
    throw new MoveRefusal('target-missing', '请填写目标目录')
  }
  if (!api.isAbsolute(targetPath)) {
    throw new MoveRefusal('target-relative', `目标目录必须是绝对路径：${targetPath}`)
  }
  let canonical
  try {
    canonical = await stat(targetPath)
  } catch (error) {
    if (error?.code === 'ENOENT') throw new MoveRefusal('target-missing', `目标目录不存在：${targetPath}`)
    throw error
  }
  if (!canonical.isDirectory()) throw new MoveRefusal('target-not-directory', `目标不是目录：${targetPath}`)
  const target = await realpathOf(targetPath)
  // 记录里的路径通常是建工作区时的 realpath 结果；项目文件夹被软链替换过或
  // 记录来自旧版本时也可能不是，比之前统一规范化一次。
  let fromCanonical = record.path
  try {
    fromCanonical = await realpath(record.path)
  } catch {
    // 项目文件夹已经不在磁盘上也照样能迁：要搬的是会话记录，不是文件夹。
  }
  if (samePath(target, fromCanonical, platform) || samePath(target, record.path, platform)) {
    throw new MoveRefusal('target-same', '目标目录就是这个工作区当前的目录')
  }
  const owner = owningWorkspace(workspaces.filter(workspace => workspace.id !== record.id), target, platform)
  if (owner !== undefined) {
    throw new MoveRefusal('target-owned', `目标目录已经属于工作区「${owner.title}」`, { workspaceId: owner.id })
  }

  const live = []
  for (const session of liveSessions) {
    if (session.cwd === undefined) continue
    let cwd = session.cwd
    try {
      cwd = await realpath(session.cwd)
    } catch {
      // 目录已经不在了，按记录里的写法比。
    }
    if (samePath(cwd, fromCanonical, platform) || samePath(cwd, record.path, platform)) live.push(session)
  }
  if (live.length > 0) {
    throw new MoveRefusal('live-sessions', '这个工作区里还有会话在跑回合，等它们结束再迁移', {
      sessionIds: live.map(session => session.id),
    })
  }

  if (samePath(projectKey(record.path), projectKey(target), platform)) {
    throw new Error('源目录与目标目录共用一个会话项目键，请换一个目标路径')
  }
  const source = await collectProjectSessions(sessionsRoot, record.path)
  const targetDirectory = projectDir(sessionsRoot, target)
  const existing = new Set()
  try {
    for (const entry of await readdir(targetDirectory, { withFileTypes: true })) {
      if (entry.isDirectory()) existing.add(entry.name)
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }

  return {
    workspaceId: record.id,
    title: record.title,
    fromPath: record.path,
    toPath: target,
    fromDirectory: source.directory,
    toDirectory: targetDirectory,
    fromKey: projectKey(record.path),
    toKey: projectKey(target),
    sessions: source.sessions,
    versions: source.versions,
    collisions: source.sessions.filter(session => existing.has(session.entryName)).map(session => session.id),
  }
}

/**
 * 执行计划：写新日志 → 挪走旧目录做备份 → 交给调用方改工作区记录。
 *
 * 源目录整体改名，既保留同名跳过项和遗留文件，也能一次还原。目标目录可能
 * 已经有其它会话，撤销只能清理本次独占创建的会话目录。文件夹迁移还要把同一
 * 个撤销动作留到整棵树提交，不能按新路径反向重扫，误搬原本就在那里的会话。
 */
export async function applyWorkspaceMove(plan, options) {
  const { backupRoot, stamp, writeRecord, onProgress = () => {} } = options
  const backupDir = join(backupRoot, stamp, plan.fromKey)
  const migrated = []
  const skipped = []
  const created = []
  let createdTarget = false
  let backedUp = false

  async function rollback() {
    if (backedUp) {
      await requireAbsent(plan.fromDirectory)
      await rename(backupDir, plan.fromDirectory)
    }
    for (const directory of created) await rm(directory, { recursive: true, force: true })
    if (createdTarget) {
      // 计划外新增的会话留在原位。
      await rmdir(plan.toDirectory).catch(error => {
        if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error
      })
    }
  }

  try {
    await requireAbsent(backupDir)
    const source = await infoOf(plan.fromDirectory)
    if (source && !source.isDirectory()) throw new Error(`源会话目录不是普通目录：${plan.fromDirectory}`)
    if (source && (await infoOf(plan.toDirectory))?.ino === source.ino) {
      throw new Error('源目录与目标目录共用一个会话项目键，请换一个目标路径')
    }
    createdTarget = await mkdir(plan.toDirectory, { recursive: true, mode: 0o700 }) !== undefined
    if (!(await lstat(plan.toDirectory)).isDirectory()) throw new Error(`目标会话目录不是普通目录：${plan.toDirectory}`)

    for (const session of plan.sessions) {
      if (plan.collisions.includes(session.id)) {
        skipped.push({ id: session.id, reason: 'already-in-target' })
        continue
      }
      const targetDir = join(plan.toDirectory, session.entryName)
      // 预览以后出现的同名目录也受保护，不能向它写入或在回滚时删除。
      await mkdir(targetDir, { mode: 0o700 })
      created.push(targetDir)
      for (const name of session.logs) {
        const buffer = await readFile(join(session.dir, name))
        const compression = name.endsWith('.zstd') ? 'zstd' : 'none'
        const rewritten = rewriteLogCwd(buffer, plan.toPath, { compression })
        inspectLog(rewritten.buffer, { id: session.id, cwd: plan.toPath }, compression)
        await writeFileDurably(join(targetDir, name), rewritten.buffer)
      }
      for (const name of session.others) {
        await copyFile(join(session.dir, name), join(targetDir, name), constants.COPYFILE_EXCL)
      }
      migrated.push(session)
      onProgress({ id: session.id, moved: migrated.length, total: plan.sessions.length })
    }

    await mkdir(dirname(backupDir), { recursive: true, mode: 0o700 })
    for (const [path, expected] of plan.versions ?? []) {
      if (version(await infoOf(path)) !== expected) throw new Error(`迁移期间源会话发生变化，请重试：${path}`)
    }
    await options.beforeBackup?.(plan)
    if (source) {
      await rename(plan.fromDirectory, backupDir)
      backedUp = true
    }
    await writeRecord(plan.toPath)
  } catch (error) {
    try {
      await rollback()
    } catch (rollbackError) {
      throw new Error(`${error.message}；回滚没有完全成功：${rollbackError.message}。备份位置：${backupDir}`, { cause: error })
    }
    throw error
  }
  options.addUndo?.(rollback)

  return {
    workspaceId: plan.workspaceId,
    title: plan.title,
    fromPath: plan.fromPath,
    toPath: plan.toPath,
    moved: migrated.map(session => session.id),
    skipped,
    bytes: migrated.reduce((total, session) => total + session.bytes, 0),
    backupDir,
    backupKept: backedUp,
  }
}

async function infoOf(path) {
  try {
    return await lstat(path, { bigint: true })
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return undefined
  }
}

async function requireAbsent(path) {
  if (await infoOf(path)) throw new Error(`目录已存在，不能覆盖：${path}`)
}

/**
 * 一次到位的「计划 + 执行」，宿主与脚本共用。
 * @param options - 同 {@link planWorkspaceMove}，外加执行所需端口。
 * @returns 迁移报告。
 */
export async function moveWorkspace(options) {
  const plan = await planWorkspaceMove(options)
  return await applyWorkspaceMove(plan, options)
}

/**
 * 写文件并落盘：临时名 + fsync + rename，避免半截日志被当成完整世代。
 * @param path - 目标路径。
 * @param data - 文件内容。
 */
async function writeFileDurably(path, data) {
  const temp = `${path}.tmp-${process.pid}-${Date.now()}`
  const handle = await open(temp, 'w', 0o600)
  try {
    await handle.writeFile(data)
    await handle.sync()
  } finally {
    await handle.close()
  }
  await rename(temp, path)
}

/** `realpath` 的包装：目标不存在时统一报成可读的拒绝。 */
async function realpathOf(path) {
  try {
    return await realpath(path)
  } catch (error) {
    if (error?.code === 'ENOENT') throw new MoveRefusal('target-missing', `目标目录不存在：${path}`)
    throw error
  }
}

/**
 * 两个路径是否指向同一目录。会话的 cwd 可能是未规范化的写法，比较前
 * 都尽量取 realpath；取不到就退回字符串相等。
 * @param left - 第一个路径。
 * @param right - 第二个路径。
 * @param platform - 平台，用于大小写规则。
 * @returns 是否同一目录。
 */
function samePath(left, right, platform) {
  if (left === right) return true
  if (platform === 'win32' && typeof left === 'string' && typeof right === 'string') {
    return win32.normalize(left).toLowerCase() === win32.normalize(right).toLowerCase()
  }
  return false
}
