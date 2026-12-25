/**
 * 跨文件迁移的小事务：写前把原文件复制到备份区，改名/写入都按顺序记日志，
 * 后续任何一步失败就按相反顺序恢复。磁盘上的项目目录由上层单独记录，因为
 * 它不在这个事务的写入步骤里。
 *
 * 数据库与不经过文件的更新用 `addUndo` 注册补偿动作。备份在成功后保留，
 * 与现有工作区迁移一样让用户能够人工回退。
 */
import { chmod, copyFile, lstat, mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

async function verifyVersion(path, version) {
  if (!version) {
    if (!await exists(path)) return
  } else {
    const info = await lstat(path, { bigint: true })
    if (info.ino === version.ino && info.mtimeNs === version.mtimeNs && info.size === version.size) return
  }
  throw new Error(`文件在迁移期间发生变更：${path}`)
}

/** 原子写同目录临时文件再改名；避免进程中断留下半份配置。 */
async function writeAtomic(path, data, mode, previous) {
  await mkdir(dirname(path), { recursive: true })
  const temp = join(dirname(path), `.${basename(path)}.omd-tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`)
  const handle = await open(temp, 'wx', mode ?? 0o600)
  try {
    await handle.writeFile(data)
    await handle.sync()
    const written = await handle.stat({ bigint: true })
    await handle.close()
    await verifyVersion(path, previous)
    await rename(temp, path)
    return written
  } catch (error) {
    await handle.close().catch(() => {})
    await rm(temp, { force: true }).catch(() => {})
    throw error
  }
}

/**
 * 一次可回滚的文件写入 + 目录改名事务。
 */
export class FileTransaction {
  /** @param backupDir 备份根目录。 */
  constructor(backupDir) {
    this.backupDir = backupDir
    this.actions = []
    this.snapshots = new Map()
    this.sequence = 0
    this.ready = false
    this.closed = false
  }

  async init() {
    if (this.ready) return
    await mkdir(dirname(this.backupDir), { recursive: true, mode: 0o700 })
    // 回滚会清理这个目录，必须由本事务独占创建。
    await mkdir(this.backupDir, { mode: 0o700 })
    this.ready = true
  }

  /** 文件在写前是否存在、权限与备份位置。 */
  async snapshot(path) {
    if (this.snapshots.has(path)) return this.snapshots.get(path)
    let info
    try {
      info = await lstat(path, { bigint: true })
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
      const missing = { existed: false }
      this.snapshots.set(path, missing)
      return missing
    }
    if (!info.isFile()) throw new Error(`迁移目标不是普通文件：${path}`)
    this.sequence += 1
    const backup = join(this.backupDir, 'files', `${String(this.sequence).padStart(4, '0')}-${basename(path)}`)
    await mkdir(dirname(backup), { recursive: true })
    await copyFile(path, backup)
    const entry = { existed: true, backup, version: info, mode: Number(info.mode) & 0o777 }
    this.snapshots.set(path, entry)
    return entry
  }

  /**
   * 写入一个文件。第一次写入同一路径时记录原文件，失败回滚到这一版。
   */
  async writeFile(path, data, options = {}) {
    if (this.closed) throw new Error('迁移事务已结束')
    const before = await this.snapshot(path)
    // 预览后的执行会重新规划，但别的应用仍可能在规划与落盘之间更新配置。
    if (options.expected !== undefined && (!before.existed || await readFile(before.backup, 'utf8') !== options.expected)) {
      throw new Error(`文件在迁移期间发生变更，请重试：${path}`)
    }
    const mode = options.mode ?? (before.existed ? before.mode : 0o600)
    const written = await writeAtomic(path, data, mode, before.version)
    if (!before.logged) {
      this.actions.push({ kind: 'file', path, snapshot: before })
      before.logged = true
    }
    before.version = written
  }

  /** 改名目录（调用方先确认目标不存在）。 */
  async rename(from, to) {
    if (this.closed) throw new Error('迁移事务已结束')
    if (await exists(to)) throw new Error(`目标已存在：${to}`)
    await mkdir(dirname(to), { recursive: true })
    await rename(from, to)
    this.actions.push({ kind: 'rename', from, to })
  }

  /** 注册一个在回滚时执行的反向更新（例如数据库行）。 */
  addUndo(action) {
    this.actions.push({ kind: 'undo', run: action })
  }

  /** 提交事务：备份保留，之后不再回滚。 */
  commit() {
    this.closed = true
  }

  /**
   * 逆序回滚。每个补偿都尽量执行；返回失败原因列表，空数组表示干净恢复。
   */
  async rollback() {
    if (this.closed) return []
    this.closed = true
    const errors = []
    for (const action of [...this.actions].reverse()) {
      try {
        if (action.kind === 'file') {
          const original = action.snapshot
          if (original.existed) {
            await writeAtomic(action.path, await readFile(original.backup), original.mode, original.version)
            await chmod(action.path, original.mode)
          } else {
            await verifyVersion(action.path, original.version)
            await rm(action.path, { force: true })
          }
        } else if (action.kind === 'rename') {
          if (await exists(action.from)) throw new Error(`回滚目标已存在：${action.from}`)
          await rename(action.to, action.from)
        } else if (action.kind === 'undo') {
          await action.run()
        }
      } catch (error) {
        errors.push(String(error?.message ?? error))
      }
    }
    if (this.ready && errors.length === 0) await rm(this.backupDir, { recursive: true, force: true }).catch(() => {})
    return errors
  }
}

/** 读取文件；不存在时返回 undefined。 */
export async function readIfExists(path) {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined
    throw error
  }
}

/** 判断文件或目录是否存在（不抛 ENOENT）。 */
export async function exists(path) {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if (error?.code === 'ENOENT') return false
    throw error
  }
}
