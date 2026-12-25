/**
 * Codex 的项目路径与会话目录。
 *
 * 内置适配器覆盖四处 Codex 自己维护的事实：
 *   - `config.toml` 的 `[projects."…"]` / `[hooks.state."…"]` 表头键；
 *   - `state_N.sqlite` 的 `threads.cwd` 与 `project_roots.path`，以及这些
 *     线程指向的 rollout JSONL 里的路径字段；
 *   - `.codex-global-state.json`（工作区列表、标签、可写根等设置）；
 *   - `.codex-global-state.sqlite` 中与上面 JSON 对应的设置表副本。
 * 只改路径字段和路径键，不碰提示词、命令文本与输出。
 */
import { readdir, readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { MoveRefusal } from '../base/workspace/failure.js'
import { findMappedKeyCollisions, mentionsPath, remapCodexSettings, remapPathFields, rewriteJsonLines, rewriteTomlPathHeaders, serializeJsonLike, parseJson } from './harness-util.js'
import { pathMapper } from './paths.js'
import { exists } from './transaction.js'

/** 动态导入 node:sqlite：老 Node 缺它时只在规划阶段报一条可读错误。 */
async function sqlite() {
  try {
    return await import('node:sqlite')
  } catch (error) {
    throw new Error(`当前 Node 运行时不带 node:sqlite，无法更新 Codex 会话数据库：${error.message}`)
  }
}

/** 找当前 Codex 使用的最高版本 state_N.sqlite。 */
async function threadDatabase(root) {
  const names = await readdir(root).catch(() => [])
  let best
  for (const name of names) {
    const matched = /^state_(\d+)\.sqlite$/i.exec(name)
    if (matched === null) continue
    if (best === undefined || Number(matched[1]) > best.version) best = { version: Number(matched[1]), path: join(root, name) }
  }
  return best?.path
}

function tableNames(db) {
  return new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => String(row.name)))
}

/** 改写一行 Codex rollout JSON。 */
export function rewriteCodexRolloutLine(line, map) {
  const parsed = JSON.parse(line)
  const next = remapPathFields(parsed, map)
  return next === parsed ? line : JSON.stringify(next)
}

/**
 * 只读扫描 Codex。预览与执行都会调用它；真正写盘只在 apply.
 * @returns 适配器内部计划（同时带有给界面的 countable 字段）。
 */
export async function planCodex({ home, fromPath, toPath }) {
  const root = join(home, '.codex')
  const map = pathMapper(fromPath, toPath)
  const plan = {
    id: 'codex', name: 'Codex', exists: false,
    sessions: 0, settings: 0, files: 0, directories: 0,
    state: { root, map },
    apply: async () => {},
  }
  if (!(await exists(root))) return plan
  plan.exists = true

  const configPath = join(root, 'config.toml')
  const configText = await readText(configPath)
  let nextConfig
  if (configText !== undefined) {
    const rewritten = rewriteTomlPathHeaders(configText, map)
    if (rewritten.changedLines > 0) {
      if (rewritten.conflict) {
        throw new MoveRefusal('harness-conflict', `Codex 的 config.toml 已经登记目标路径：${toPath}`, {
          harness: 'codex', path: toPath, file: configPath,
        })
      }
      nextConfig = rewritten.text
      plan.settings += rewritten.changedLines
    }
  }

  const globalsJsonPath = join(root, '.codex-global-state.json')
  const globalsJsonText = await readText(globalsJsonPath)
  let nextGlobalsJson
  if (globalsJsonText !== undefined) {
    const original = parseJson(globalsJsonText, globalsJsonPath)
    const collisions = findMappedKeyCollisions(original, map)
    if (collisions.length > 0) {
      throw new MoveRefusal('harness-conflict', `Codex 全局状态里目标路径键已经存在：${collisions[0].to}`, {
        harness: 'codex', path: collisions[0].to, key: collisions[0].from,
      })
    }
    const next = remapCodexSettings(original, map)
    if (next !== original) {
      nextGlobalsJson = serializeJsonLike(globalsJsonText, next)
      plan.settings += 1
    }
  }

  const globalsDbPath = join(root, '.codex-global-state.sqlite')
  const globalSettingsUpdates = []
  if (await exists(globalsDbPath)) {
    const { DatabaseSync } = await sqlite()
    const db = new DatabaseSync(globalsDbPath, { readOnly: true })
    try {
      if (tableNames(db).has('settings')) {
        // SQL 的 instr 只认原始写法；先取出可能含路径的行，再在 JS 里按同一
        // 套映射判断，避免 Windows 转义或斜杠差异导致整行漏掉。
        const rows = db.prepare('SELECT scope, key, value FROM settings').all()
          .filter(row => mentionsPath(String(row.value ?? ''), fromPath))
        for (const row of rows) {
          const raw = String(row.value)
          let next
          try {
            const parsed = JSON.parse(raw)
            if (parsed !== null && typeof parsed === 'object') {
              const collisions = findMappedKeyCollisions(parsed, map)
              if (collisions.length > 0) {
                throw new MoveRefusal('harness-conflict', `Codex 全局状态设置里目标路径键已经存在：${collisions[0].to}`, {
                  harness: 'codex', path: collisions[0].to, key: collisions[0].from,
                })
              }
            }
            const mapped = remapCodexSettings(parsed, map, row.key)
            if (mapped !== parsed) next = JSON.stringify(mapped)
          } catch (error) {
            if (error instanceof MoveRefusal) throw error
            const mapped = remapCodexSettings(raw, map, row.key)
            if (mapped !== undefined && mapped !== raw) next = mapped
          }
          if (next !== undefined && next !== raw) {
            globalSettingsUpdates.push({ scope: String(row.scope), key: String(row.key), before: raw, after: next })
          }
        }
      }
    } finally {
      db.close()
    }
    plan.settings += globalSettingsUpdates.length
  }

  const threadsDbPath = await threadDatabase(root)
  const threadCwds = []
  const projectRoots = []
  let rolloutPaths = []
  let threadKeyColumn = 'rowid'
  if (threadsDbPath !== undefined) {
    const { DatabaseSync } = await sqlite()
    const db = new DatabaseSync(threadsDbPath, { readOnly: true })
    try {
      const tables = tableNames(db)
      const threadColumns = tables.has('threads')
        ? new Set(db.prepare('PRAGMA table_info(threads)').all().map(row => String(row.name)))
        : new Set()
      threadKeyColumn = threadColumns.has('id') ? 'id' : 'rowid'
      if (threadColumns.has('cwd')) {
        // 逐行记下主键（旧版没有 id 时用 rowid）：回滚必须只改回这一批原本
        // 的线程，不能按 `WHERE cwd = 新路径` 批量往返，否则会把原本就在
        // 目标路径的线程也改成旧路径。
        const rows = db.prepare(`SELECT ${threadKeyColumn} AS _key, cwd FROM threads WHERE cwd IS NOT NULL`).all()
        const targets = new Set()
        for (const row of rows) {
          const from = String(row.cwd)
          const to = map(from)
          if (to === undefined || to === from) continue
          threadCwds.push({ key: row._key, from, to })
          targets.add(to)
        }
        const existing = rows.find(row => targets.has(String(row.cwd)))
        if (existing !== undefined) {
          throw new MoveRefusal('harness-conflict', `Codex 的 threads 里已经存在目标路径的线程：${String(existing.cwd)}`, {
            harness: 'codex', path: String(existing.cwd), table: 'threads',
          })
        }
        plan.sessions += threadCwds.length
        if (threadCwds.length > 0 && threadColumns.has('rollout_path')) {
          const wanted = new Set(threadCwds.map(item => item.from))
          const paths = db.prepare('SELECT cwd, rollout_path FROM threads WHERE cwd IS NOT NULL').all()
          const unique = new Set()
          for (const row of paths) {
            if (!wanted.has(String(row.cwd))) continue
            const raw = String(row.rollout_path ?? '')
            if (raw === '') continue
            const absolute = isAbsolute(raw) ? raw : join(root, raw)
            if (await exists(absolute)) unique.add(absolute)
          }
          rolloutPaths = [...unique].sort()
        }
      }
      const rootColumns = tables.has('project_roots')
        ? new Set(db.prepare('PRAGMA table_info(project_roots)').all().map(row => String(row.name)))
        : new Set()
      if (rootColumns.has('path')) {
        const rows = db.prepare('SELECT rowid AS _key, path FROM project_roots WHERE path IS NOT NULL').all()
        const targets = new Set()
        for (const row of rows) {
          const from = String(row.path)
          const to = map(from)
          if (to === undefined || to === from) continue
          projectRoots.push({ key: row._key, from, to })
          targets.add(to)
        }
        const existing = rows.find(row => targets.has(String(row.path)))
        if (existing !== undefined) {
          throw new MoveRefusal('harness-conflict', `Codex 的 project_roots 里已经存在目标路径：${String(existing.path)}`, {
            harness: 'codex', path: String(existing.path), table: 'project_roots',
          })
        }
      }
    } finally {
      db.close()
    }
  }
  plan.settings += threadCwds.length + projectRoots.length
  plan.files = rolloutPaths.length

  plan.state = {
    root, map, configPath, nextConfig, globalsJsonPath, nextGlobalsJson, globalsDbPath,
    globalSettingsUpdates, threadsDbPath, threadCwds, projectRoots, rolloutPaths,
  }
  plan.apply = async tx => {
    if (nextConfig !== undefined) await tx.writeFile(configPath, nextConfig, { expected: configText })
    if (nextGlobalsJson !== undefined) await tx.writeFile(globalsJsonPath, nextGlobalsJson, { expected: globalsJsonText })
    if (globalSettingsUpdates.length > 0) {
      await mutateSqlite(globalsDbPath, db => {
        const update = db.prepare('UPDATE settings SET value = ? WHERE scope = ? AND key = ? AND value = ?')
        for (const row of globalSettingsUpdates) updateOne(update, row.after, row.scope, row.key, row.before)
      }, db => {
        const update = db.prepare('UPDATE settings SET value = ? WHERE scope = ? AND key = ? AND value = ?')
        for (const row of [...globalSettingsUpdates].reverse()) updateOne(update, row.before, row.scope, row.key, row.after)
      }, tx)
    }
    if (threadsDbPath !== undefined && (threadCwds.length > 0 || projectRoots.length > 0)) {
      await mutateSqlite(threadsDbPath, db => {
        if (threadCwds.length > 0) {
          const threads = db.prepare(`UPDATE threads SET cwd = ? WHERE ${threadKeyColumn} = ? AND cwd = ?`)
          for (const item of threadCwds) updateOne(threads, item.to, item.key, item.from)
        }
        if (projectRoots.length > 0) {
          const roots = db.prepare('UPDATE project_roots SET path = ? WHERE rowid = ? AND path = ?')
          for (const item of projectRoots) updateOne(roots, item.to, item.key, item.from)
        }
      }, db => {
        if (projectRoots.length > 0) {
          const roots = db.prepare('UPDATE project_roots SET path = ? WHERE rowid = ? AND path = ?')
          for (const item of [...projectRoots].reverse()) updateOne(roots, item.from, item.key, item.to)
        }
        if (threadCwds.length > 0) {
          const threads = db.prepare(`UPDATE threads SET cwd = ? WHERE ${threadKeyColumn} = ? AND cwd = ?`)
          for (const item of [...threadCwds].reverse()) updateOne(threads, item.from, item.key, item.to)
        }
      }, tx)
    }
    for (const path of rolloutPaths) {
      const text = await readText(path)
      if (text === undefined) continue
      if (!mentionsPath(text, fromPath)) continue
      // 预筛选要认 JSON 转义与斜杠写法：Windows 路径写进 JSON 时反斜杠变成两个
      // 字符，直接 `includes(fromPath)` 会静默漏改。逐行仍由映射器决定是否改。
      const { text: next } = rewriteJsonLines(text, line => rewriteCodexRolloutLine(line, map))
      if (next !== text) await tx.writeFile(path, next, { expected: text })
    }
    return { sessions: plan.sessions, settings: plan.settings, files: plan.files }
  }
  return plan
}

// 正向与撤销都校验旧值。另一进程刚改过同一行时，不能覆盖它的更新。
function updateOne(statement, ...args) {
  if (statement.run(...args).changes !== 1) throw new Error('Codex 数据库在迁移期间发生变更，请重试')
}

async function readText(path) {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return undefined
    throw error
  }
}

/**
 * 在一个 SQLite 事务里执行修改，并向文件事务注册逆操作。
 *
 * 正向与回滚都走各自的 SQL 事务；即使随后另一个适配器失败，也能把这里改过的
 * 行改回去，而不依赖直接覆盖正在被 SQLite 管理的数据库文件。
 */
async function mutateSqlite(path, forward, backward, tx) {
  const { DatabaseSync } = await sqlite()
  const db = new DatabaseSync(path)
  try {
    db.exec('BEGIN IMMEDIATE')
    try {
      forward(db)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  } finally {
    db.close()
  }
  tx.addUndo(async () => {
    const undoDb = new DatabaseSync(path)
    try {
      undoDb.exec('BEGIN IMMEDIATE')
      try {
        backward(undoDb)
        undoDb.exec('COMMIT')
      } catch (error) {
        undoDb.exec('ROLLBACK')
        throw error
      }
    } finally {
      undoDb.close()
    }
  })
}
