import { basename, join } from 'node:path'
import { readdir, readFile } from 'node:fs/promises'
import { collectProjectSessions } from '../base/workspace/core.js'
import { SESSION_LOG, projectDir, projectKey } from '../base/workspace/paths.js'
import { inspectLog } from '../base/workspace/jsonl.js'
import { isSameOrInside, remapPath } from './paths.js'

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
export async function findExtraProjects(root, fromPath, toPath, affected) {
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
      versions: collected.versions,
      collisions: collected.sessions.filter(session => existing.has(session.entryName)).map(session => session.id),
    })
  }
  return extras
}
