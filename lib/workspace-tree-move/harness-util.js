import { isWindowsStyle } from './paths.js'

/**
 * 第三方 Harness 记录共用的 JSON / TOML 小工具。
 *
 * 这些格式不归 DSH 所有，尽量只改「目录」语义的字段：JSON 里键名属于
 * PATH_FIELDS 的字符串才重写，消息正文、提示词和命令文本不动。这样既
 * 不会破坏历史内容，也能让配置列表与会话恢复继续指向新目录。
 */

/** JSON 记录里语义上指向目录或文件的键名。 */
export const PATH_FIELDS = new Set([
  'cwd', 'live_cwd', 'workingDirectory', 'working_directory', 'projectPath',
  'originalPath', 'fullPath', 'filePath', 'file_path', 'path', 'filename',
  'root', 'directory', 'dir', 'project', 'workspaceFolder', 'workspaceFolders',
])

/**
 * 只有路径字段中的字符串、字符串数组与路径键才可改。即使父级是路径字段，
 * 里面的对象仍可能含提示词。未变化的数组沿用原引用，避免重排无关历史行。
 */
export function remapPathFields(value, map, fields = PATH_FIELDS) {
  return rewritePaths(value, map, key => fields.has(key), false, false)
}

/** 全部值都是路径的字典，例如 Claude 的 githubRepoPaths。 */
export function remapAllPaths(value, map) {
  return rewritePaths(value, map, () => true, true, true)
}

/** Codex 全局设置的任意层都可能用绝对路径作键，但值也包含用户输入历史。 */
export function remapCodexSettings(value, map, settingKey = '') {
  const isPathField = key => PATH_FIELDS.has(key) || /(?:roots?|folders?|paths?|cwd|director(?:y|ies))$/i.test(key)
  return rewritePaths(value, map, isPathField, true, isPathField(settingKey))
}

function rewritePaths(value, map, isPathField, mapKeys, isPath) {
  if (typeof value === 'string') return isPath ? map(value) ?? value : value
  if (Array.isArray(value)) {
    const next = value.map(item => rewritePaths(item, map, isPathField, mapKeys, isPath))
    return next.some((item, index) => item !== value[index]) ? next : value
  }
  if (value === null || typeof value !== 'object') return value
  let changed = false
  const entries = Object.entries(value).map(([key, item]) => {
    const nextKey = mapKeys || isPath ? map(key) ?? key : key
    const nextValue = rewritePaths(item, map, isPathField, mapKeys, isPathField(key))
    if (nextKey !== key || nextValue !== item) changed = true
    return [nextKey, nextValue]
  })
  return changed ? Object.fromEntries(entries) : value
}

/**
 * 找出对象键映射后撞到同一键的情况。JSON 会把重名键静默合并成最后一个，
 * 配置里同时出现旧路径键和目标路径键时不能悄悄丢一份，要由调用方拒绝迁移。
 * @returns `{ where, from, to, other }[]`，前 8 个。
 */
export function findMappedKeyCollisions(value, map) {
  const collisions = []
  walk(value, '')
  return collisions.slice(0, 8)

  function walk(current, where) {
    if (Array.isArray(current)) {
      for (const [index, item] of current.entries()) walk(item, `${where}[${index}]`)
      return
    }
    if (current === null || typeof current !== 'object') return
    const seen = new Map()
    for (const [key, item] of Object.entries(current)) {
      const mapped = map(key) ?? key
      if (seen.has(mapped) && seen.get(mapped) !== key) {
        collisions.push({ where: where || '$', from: key, to: mapped, other: seen.get(mapped) })
      } else {
        seen.set(mapped, key)
      }
      walk(item, where === '' ? key : `${where}.${key}`)
    }
  }
}

/**
 * 按原文件的缩进与换行重写 JSON，避免把用户的配置文件整份压成一行。
 * @param original 原文本。
 * @param value 要写出的 JSON 值。
 */
export function serializeJsonLike(original, value) {
  const eol = original.includes('\r\n') ? '\r\n' : '\n'
  const matched = /^\{\r?\n([ \t]+)"/.exec(original)
  let out = JSON.stringify(value, null, matched === null ? undefined : matched[1])
  if (eol !== '\n') out = out.replaceAll('\n', eol)
  if (original.endsWith('\n') && !out.endsWith(eol)) out += eol
  return out
}

/** 解析 JSON / JSONL 失败时至少留下原因，不把坏文件当成合法输入继续改。 */
export function parseJson(text, where) {
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new Error(`${where} 不是合法 JSON：${error.message}`)
  }
}

/**
 * 原始文本里是否可能包含这条路径。只是省掉不必要的逐行 JSON 解析，判定仍由
 * `remapPath` 做。必须同时认 JSON 转义形式：Windows 路径写进 JSON 时反斜杠
 * 会变成两个字符，直接 `includes(fromPath)` 永远为假，会静默漏改。
 */
export function mentionsPath(text, path) {
  if (typeof text !== 'string' || text.length === 0) return false
  if (text.includes(path)) return true
  if (isWindowsStyle(path)) {
    text = text.toLowerCase()
    path = path.toLowerCase()
  }
  const variants = [path, path.replaceAll('\\', '/'), path.replaceAll('/', '\\')]
  for (const value of variants) {
    if (text.includes(value)) return true
    const escaped = JSON.stringify(value).slice(1, -1)
    if (escaped !== value && text.includes(escaped)) return true
  }
  return false
}

/**
 * 逐行改写 JSONL。空行原样保留；解析失败的行不碰，避免把损坏历史写得更坏。
 * @param text 文件文本。
 * @param rewrite 一行 -> 新行（或原行）。
 * @returns `{ text, changedLines }`。
 */
export function rewriteJsonLines(text, rewrite) {
  const trailing = text.endsWith('\n')
  const lines = text.split('\n')
  if (trailing) lines.pop()
  let changedLines = 0
  const next = lines.map(line => {
    if (line.trim() === '') return line
    try {
      const replacement = line.endsWith('\r') ? rewrite(line.slice(0, -1)) + '\r' : rewrite(line)
      if (replacement !== line) changedLines += 1
      return replacement
    } catch {
      return line
    }
  })
  return { text: next.join('\n') + (trailing ? '\n' : ''), changedLines }
}

/**
 * 只认 Codex 项目与钩子的表头。用解码后的表名和路径查重，空格、单双引号
 * 和尾注释都不是表名的一部分。TOML 单引号字符串本身不能转义单引号。
 */
export function rewriteTomlPathHeaders(text, map) {
  const table = /^(\s*\[\s*(projects|hooks\s*\.\s*state)\s*\.\s*)("(?:[^"\\]|\\.)*"|'[^']*')(\s*\]\s*(?:#.*)?\s*)$/
  const seen = new Map()
  let changedLines = 0
  let conflict = false
  const next = text.split('\n').map(line => {
    const match = table.exec(line)
    if (!match) return line
    const [, start, name, token, end] = match
    const path = token.startsWith("'") ? token.slice(1, -1) : JSON.parse(token)
    const target = map(path) ?? path
    const id = JSON.stringify([name.replace(/\s/g, ''), target])
    if (seen.has(id) && seen.get(id) !== path) conflict = true
    seen.set(id, path)
    if (path === target) return line
    changedLines += 1
    const single = token.startsWith("'") && !/['\x00-\x1f]/.test(target)
    return start + (single ? "'" + target + "'" : JSON.stringify(target)) + end
  })
  return { text: next.join('\n'), changedLines, conflict }
}
