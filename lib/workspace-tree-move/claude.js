/**
 * Claude Code 的项目路径与会话目录。
 *
 * Claude Code 把项目登记在 `~/.claude.json` 的 `projects` 里，并在
 * `~/.claude/projects/<编码路径>/` 下存会话 JSONL、`sessions-index.json` 与
 * memory。编码规则是把路径中的非字母数字字符替换成 `-`（`claudeProjectDirName`），
 * 所以这里迁目录与改记录必须用同一个编码结果，否则它再也找不到会话。
 */
import { readdir, readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { MoveRefusal } from '../base/workspace/failure.js'
import { findMappedKeyCollisions, remapAllPaths, remapPathFields, rewriteJsonLines, serializeJsonLike, parseJson } from './harness-util.js'
import { claudeProjectDirName, isSameOrInside, remapPath } from './paths.js'
import { exists } from './transaction.js'

async function readText(path) {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return undefined
    throw error
  }
}

/** 递归列出普通文件相对路径（不跟随符号链接目录）。 */
async function listFiles(dir) {
  const out = []
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      for (const nested of await listFiles(path)) out.push(join(entry.name, nested))
    } else if (entry.isFile()) {
      out.push(entry.name)
    }
  }
  return out.sort()
}

function rewriteClaudeJsonLine(line, map) {
  const parsed = JSON.parse(line)
  const next = remapPathFields(parsed, map)
  return next === parsed ? line : JSON.stringify(next)
}

/**
 * Claude 的目录名编码是有损的：`/a/b` 与 `/a-b` 都会变成 `-a-b`。所以不能只
 * 按目录名前缀判断归属，必须从目录内容确认它真的属于旧路径（或其后代）。
 * 优先读 `sessions-index.json` 的 `originalPath`，否则取某条 JSONL 的 `cwd`。
 * 读不出任何线索时返回 undefined——调用方按「不确认就不动」处理。
 */
async function projectDirOrigin(dir, files) {
  const index = files.find(file => basename(file) === 'sessions-index.json')
  if (index !== undefined) {
    const text = await readText(join(dir, index))
    if (text !== undefined) {
      try {
        const parsed = JSON.parse(text)
        if (typeof parsed?.originalPath === 'string' && parsed.originalPath.length > 0) return parsed.originalPath
        const entry = Array.isArray(parsed?.entries) ? parsed.entries.find(item => typeof item?.projectPath === 'string') : undefined
        if (entry !== undefined) return entry.projectPath
      } catch {
        // 索引坏了就继续看 JSONL，别因此放弃整个目录。
      }
    }
  }
  const log = files.find(file => file.endsWith('.jsonl') && basename(file) !== 'sessions-index.json')
  if (log === undefined) return undefined
  const text = await readText(join(dir, log))
  if (text === undefined) return undefined
  // 只读文件开头：一次会话的 cwd 通常就在前几行，没必要解析整份历史。
  for (const line of text.split('\n', 40)) {
    if (line.trim() === '') continue
    try {
      const parsed = JSON.parse(line)
      if (typeof parsed?.cwd === 'string' && parsed.cwd.length > 0) return parsed.cwd
    } catch {
      // 坏行跳过。
    }
  }
  return undefined
}

/** 配置里 `projects` 之外也可能带路径的顶层键；其余字段一律原样保留。 */
const CLAUDE_PATH_KEYS = new Set(['githubRepoPaths', 'replBridgePlaceholders'])

/**
 * 只改 `projects` 的键、`projects` 内部的路径字段，以及少数已知带路径的顶层
 * 键。手工提示、插件与实验缓存里的任意字符串即使以旧路径开头也不是路径，
 * 不能整份 `remapAllPaths`，否则用户内容会被改写。
 */
function remapClaudeConfig(value, map) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value
  let next = value
  const projects = value.projects
  if (projects !== null && typeof projects === 'object' && !Array.isArray(projects)) {
    const mappedProjects = {}
    let changed = false
    for (const [key, entry] of Object.entries(projects)) {
      const mappedKey = map(key) ?? key
      const mappedEntry = remapPathFields(entry, map)
      if (mappedKey !== key || mappedEntry !== entry) changed = true
      mappedProjects[mappedKey] = mappedEntry
    }
    if (changed) next = { ...next, projects: mappedProjects }
  }
  for (const key of CLAUDE_PATH_KEYS) {
    if (!Object.hasOwn(value, key)) continue
    const mapped = key === 'githubRepoPaths' ? remapAllPaths(value[key], map) : remapPathFields(value[key], map)
    if (mapped !== value[key]) next = { ...next, [key]: mapped }
  }
  return next
}

/**
 * 只读扫描 Claude Code 的项目配置、项目目录和输入历史。
 */
export async function planClaude({ home, fromPath, toPath }) {
  const root = join(home, '.claude')
  const configPath = join(home, '.claude.json')
  const projectsRoot = join(root, 'projects')
  const map = value => remapPath(value, fromPath, toPath)
  const plan = {
    id: 'claude-code', name: 'Claude Code', exists: false,
    sessions: 0, settings: 0, files: 0, directories: 0,
    state: {},
    apply: async () => {},
  }
  const hasRoot = await exists(root)
  const hasConfig = await exists(configPath)
  if (!hasRoot && !hasConfig) return plan
  plan.exists = true

  const configText = await readText(configPath)
  let nextConfig
  let configChanges = 0
  if (configText !== undefined) {
    const original = parseJson(configText, configPath)
    if (original !== null && typeof original === 'object' && original.projects !== null && typeof original.projects === 'object') {
      for (const key of Object.keys(original.projects)) {
        const mapped = map(key)
        if (mapped === undefined || mapped === key) continue
        if (Object.hasOwn(original.projects, mapped)) {
          throw new MoveRefusal('harness-conflict', `Claude Code 已经登记了目标路径：${mapped}`, { harness: 'claude-code', path: mapped })
        }
        configChanges += 1
      }
    }
    const collisions = findMappedKeyCollisions(original.projects ?? {}, value => map(value))
    if (collisions.length > 0) {
      throw new MoveRefusal('harness-conflict', `Claude Code 配置里目标路径键已经存在：${collisions[0].to}`, {
        harness: 'claude-code', path: collisions[0].to, key: collisions[0].from,
      })
    }
    const next = remapClaudeConfig(original, map)
    if (next !== original) {
      nextConfig = serializeJsonLike(configText, next)
      plan.settings += Math.max(1, configChanges)
    }
  }

  const oldDirName = claudeProjectDirName(fromPath)
  const dirPlans = []
  if (await exists(projectsRoot)) {
    const entries = await readdir(projectsRoot, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      if (entry.name !== oldDirName && !entry.name.startsWith(`${oldDirName}-`)) continue
      const fromDir = join(projectsRoot, entry.name)
      const files = await listFiles(fromDir)
      const origin = await projectDirOrigin(fromDir, files)
      if (origin === undefined || !isSameOrInside(origin, fromPath)) continue
      // 新目录名按真实映射后的路径重新编码，而不是截断/拼接旧目录名：编码把
      // `/`、`.`、`-` 都折成一个字符，按字符串截断或拼接会把 `-a/b-c` 算错。
      const mappedOrigin = remapPath(origin, fromPath, toPath)
      const toDir = join(projectsRoot, claudeProjectDirName(mappedOrigin ?? toPath))
      if (fromDir !== toDir && await exists(toDir)) {
        throw new MoveRefusal('harness-conflict', `Claude Code 的项目目录已存在：${toDir}`, { harness: 'claude-code', path: toDir })
      }
      const candidates = files.filter(file => file.endsWith('.jsonl') || basename(file) === 'sessions-index.json')
      dirPlans.push({ fromDir, toDir, files: candidates })
      plan.directories += 1
      plan.files += candidates.filter(file => basename(file) !== 'sessions-index.json').length
      plan.settings += candidates.filter(file => basename(file) === 'sessions-index.json').length
    }
  }
  plan.sessions = plan.files

  const historyPath = join(root, 'history.jsonl')
  const historyText = await readText(historyPath)
  let nextHistory
  if (historyText !== undefined) {
    // 不做原始文本预筛选：Windows 的 JSON 把 `\` 转义成 `\\`，原始 fromPath
    // 未必是行文本的子串，却仍含路径字段。逐行解析后按映射器判断。
    const rewritten = rewriteJsonLines(historyText, line => rewriteClaudeJsonLine(line, map))
    if (rewritten.changedLines > 0) {
      nextHistory = rewritten.text
      plan.settings += rewritten.changedLines
    }
  }
  plan.state = { root, map, configPath, nextConfig, projectsRoot, dirPlans, historyPath, nextHistory }

  plan.apply = async tx => {
    if (nextConfig !== undefined) await tx.writeFile(configPath, nextConfig, { expected: configText })
    for (const dirPlan of dirPlans) {
      if (dirPlan.fromDir !== dirPlan.toDir) await tx.rename(dirPlan.fromDir, dirPlan.toDir)
      for (const relative of dirPlan.files) {
        const path = join(dirPlan.toDir, relative)
        const text = await readText(path)
        if (text === undefined) continue
        const dirMap = value => {
          if (dirPlan.fromDir !== dirPlan.toDir) {
            const moved = remapPath(value, dirPlan.fromDir, dirPlan.toDir)
            if (moved !== undefined) return moved
          }
          return map(value)
        }
        let next
        if (basename(path) === 'sessions-index.json') {
          const parsed = parseJson(text, path)
          const mapped = remapPathFields(parsed, dirMap)
          if (mapped !== parsed) next = serializeJsonLike(text, mapped)
        } else {
          next = rewriteJsonLines(text, line => rewriteClaudeJsonLine(line, dirMap)).text
        }
        if (next !== undefined && next !== text) await tx.writeFile(path, next, { expected: text })
      }
    }
    if (nextHistory !== undefined) await tx.writeFile(historyPath, nextHistory, { expected: historyText })
    return { sessions: plan.sessions, settings: plan.settings, files: plan.files }
  }
  return plan
}
