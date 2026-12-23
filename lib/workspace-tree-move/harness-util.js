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
 * 只重写 PATH_FIELDS 里出现的路径；进入某个路径字段的对象/数组后，里面的
 * 字符串与对象键都视为路径值。
 * @param value 原 JSON 值。
 * @param map 路径映射函数，返回 undefined 表示不改。
 * @param fields 要改写的键名集合。
 */
export function remapPathFields(value, map, fields = PATH_FIELDS) {
  return walk(value, false)

  function walk(current, forced) {
    if (typeof current === 'string') {
      if (!forced) return current
      return map(current) ?? current
    }
    if (Array.isArray(current)) return current.map(item => walk(item, forced))
    if (current === null || typeof current !== 'object') return current
    let changed = false
    const next = {}
    for (const [key, item] of Object.entries(current)) {
      const nextKey = forced ? map(key) ?? key : key
      const nextValue = walk(item, forced || fields.has(key))
      if (nextKey !== key || nextValue !== item) changed = true
      next[nextKey] = nextValue
    }
    return changed ? next : current
  }
}

/**
 * 在整棵 JSON 值上改写每个路径前缀（字符串、数组项与对象键）。用于 Codex
 * 的全局状态文件：那里很多键本身就用工作区路径作索引。
 */
export function remapAllPaths(value, map) {
  if (typeof value === 'string') return map(value) ?? value
  if (Array.isArray(value)) return value.map(item => remapAllPaths(item, map))
  if (value === null || typeof value !== 'object') return value
  let changed = false
  const next = {}
  for (const [key, item] of Object.entries(value)) {
    const nextKey = map(key) ?? key
    const nextValue = remapAllPaths(item, map)
    if (nextKey !== key || nextValue !== item) changed = true
    next[nextKey] = nextValue
  }
  return changed ? next : value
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
  const variants = [path.replaceAll('\\', '/')]
  for (const value of variants) {
    if (value !== path && text.includes(value)) return true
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
      const replacement = rewrite(line)
      if (replacement !== line) changedLines += 1
      return replacement
    } catch {
      return line
    }
  })
  return { text: next.join('\n') + (trailing ? '\n' : ''), changedLines }
}

/** TOML 表头一行里，把双引号或单引号路径键按映射替换。 */
function rewriteQuotedKeys(line, map) {
  let out = ''
  let changed = false
  let i = 0
  while (i < line.length) {
    const ch = line[i]
    if (ch !== '"' && ch !== "'") {
      out += ch
      i += 1
      continue
    }
    const start = i
    i += 1
    if (ch === '"') {
      while (i < line.length) {
        if (line[i] === '\\') i += 2
        else if (line[i] === '"') break
        else i += 1
      }
    } else {
      const end = line.indexOf("'", i)
      i = end === -1 ? line.length : end
    }
    if (i >= line.length) {
      out += line.slice(start)
      break
    }
    const token = line.slice(start, i + 1)
    i += 1
    let value
    try {
      value = ch === '"' ? JSON.parse(token) : token.slice(1, -1)
    } catch {
      out += token
      continue
    }
    const mapped = map(value)
    if (mapped === undefined) {
      out += token
    } else {
      changed = true
      out += ch === '"' ? JSON.stringify(mapped) : `'${mapped.replaceAll("'", "''")}'`
    }
  }
  return { line: out, changed }
}

/**
 * 改 Codex config.toml 里形如 `[projects."/old"]` / `[hooks.state."/old/…"]`
 * 的表头路径键。只碰表头，不碰值、注释或其它文本。
 */
export function rewriteTomlPathHeaders(text, map) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(/\r?\n/)
  let changedLines = 0
  const next = lines.map(line => {
    if (!line.trimStart().startsWith('[')) return line
    const result = rewriteQuotedKeys(line, map)
    if (result.changed) changedLines += 1
    return result.line
  })
  return { text: next.join(eol), changedLines }
}
