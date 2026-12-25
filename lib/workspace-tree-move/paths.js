/**
 * 工作区文件夹迁移用到的路径规则。
 *
 * 这里只做字符串层面的「把旧根下的路径改到新根下」，不读写文件。适配器
 * （Codex、Claude Code）与 DSH 的记录都按同一份映射改，避免两边算出不同的
 * 新路径。DSH 在 Windows 上存的是反斜杠路径、在 POSIX 上是斜杠路径，比较
 * 时按 DSH `owningParentFolder` 的规则归一化；路径大小写在 Windows 风格
 * 下不敏感，POSIX 下敏感。
 */

/** 是否 Windows 盘符或 UNC 风格的绝对路径（与 DSH 的前缀识别一致）。 */
export function isWindowsStyle(path) {
  return /^[A-Za-z]:(?:[/\\]|$)/.test(path) || path.startsWith('\\\\') || path.startsWith('//')
}

/** 把路径尾部分隔符去掉，保留根 `/`。 */
function withoutTrailing(path) {
  if (path === '/' || /^[A-Za-z]:[/\\]$/.test(path) || /^\\\\[^\\]+\\[^\\]+\\?$/.test(path)) return path
  return path.replace(/[/\\]+$/, '')
}

/** 统一成 `/` 分隔并去掉尾部斜杠，用于比较。 */
export function normalizePath(path) {
  let value = String(path).replace(/\\/g, '/')
  value = value.replace(/\/+$/, '')
  return value.length === 0 ? '/' : value
}

/** 两个已存在路径的相等比较口径。 */
export function samePath(left, right) {
  const a = normalizePath(left)
  const b = normalizePath(right)
  if (a === b) return true
  return isWindowsStyle(a) && isWindowsStyle(b) && a.toLowerCase() === b.toLowerCase()
}

/**
 * `child` 是否等于 `parent` 或位于它下面。路径边界必须落在分隔符上，
 * 否则 `/a/foo` 会被误认成 `/a/foobar` 的子路径。
 */
export function isSameOrInside(child, parent) {
  const a = normalizePath(child)
  const b = normalizePath(parent)
  if (samePath(a, b)) return true
  if (b === '/') return a.startsWith('/')
  const prefix = b.endsWith('/') ? b : `${b}/`
  if (isWindowsStyle(a) && isWindowsStyle(b)) return a.toLowerCase().startsWith(prefix.toLowerCase())
  return a.startsWith(prefix)
}

/**
 * 把旧根下的一条路径映射到新根下。路径不在旧根下时返回 undefined，调用方
 * 据此知道这个来源不需要改。保留原路径的分隔符风格，`old/` 对应的尾斜杠也保留。
 * @returns {string|undefined}
 */
export function remapPath(value, fromRoot, toRoot) {
  if (typeof value !== 'string' || value.length === 0) return undefined
  const windows = isWindowsStyle(value) || isWindowsStyle(fromRoot)
  const fold = windows ? text => text.toLowerCase() : text => text
  const source = withoutTrailing(String(value))
  const from = withoutTrailing(String(fromRoot))
  const to = withoutTrailing(String(toRoot))
  if (fold(normalizePath(source)) === fold(normalizePath(from))) {
    return /[/\\]$/.test(value) ? childPath(to, '') : to
  }
  const sourceNorm = normalizePath(source)
  const fromNorm = normalizePath(from)
  const childPrefix = fromNorm === '/' ? '/' : `${fold(fromNorm)}/`
  if (!fold(sourceNorm).startsWith(childPrefix) || sourceNorm === fromNorm) return undefined
  const suffix = sourceNorm.slice(childPrefix.length)
  const sep = to.includes('\\') ? '\\' : '/'
  return childPath(to, suffix.replaceAll('/', sep)) + (/[/\\]$/.test(value) ? sep : '')
}

/**
 * 创建一个可反复使用的映射函数，供深层的 JSON 路径字段改写使用。
 */
export function pathMapper(fromRoot, toRoot) {
  return value => remapPath(value, fromRoot, toRoot)
}

/**
 * 找出最近的已登记祖先目录，规则与 DSH 自己的工作区树一致：折叠大小写只在
 * Windows 风格下，斜杠先归一化，目录本身不算自己的祖先。
 * @param path 工作区路径。
 * @param paths 所有已登记工作区的路径。
 * @returns 最近祖先的路径，没有时为 undefined。
 */
export function owningParentFolder(path, paths) {
  const child = normalizePath(path)
  let owner
  let length = -1
  for (const parent of paths) {
    const root = normalizePath(parent)
    const prefix = root === '/' ? '/' : `${root}/`
    const matches = root !== child && (isWindowsStyle(child) && isWindowsStyle(root)
      ? child.toLowerCase().startsWith(prefix.toLowerCase())
      : child.startsWith(prefix))
    if (matches && root.length > length) {
      owner = parent
      length = root.length
    }
  }
  return owner
}

/**
 * Claude Code 的项目目录名：把项目绝对路径中所有非字母数字字符换成 `-`。
 * 这是 Claude Code 的磁盘约定；名字错一位，迁走的会话目录就不会被它扫描到。
 */
export function claudeProjectDirName(path) {
  return String(path).replace(/[^A-Za-z0-9]/g, '-')
}

/** 取一个路径的最后一段（POSIX 或 Windows 分隔符都可）。 */
export function baseName(path) {
  const normalized = normalizePath(path)
  if (normalized === '/') return ''
  return normalized.slice(normalized.lastIndexOf('/') + 1)
}

/** 把一个路径段拼到目录下面，沿用目标目录的分隔符风格。 */
export function childPath(directory, name) {
  const trimmed = withoutTrailing(String(directory))
  const sep = trimmed.includes('\\') ? '\\' : '/'
  return trimmed.endsWith(sep) ? trimmed + name : trimmed + sep + name
}
