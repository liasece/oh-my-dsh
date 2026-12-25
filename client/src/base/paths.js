/** 浏览器侧的路径比较，口径与宿主 `paths.js` 一致。 */
function treeNormalizePath(path) {
  const value = String(path).replaceAll('\\', '/').replace(/\/+$/u, '')
  return value === '' ? '/' : value
}
function treeWindowsPath(path) {
  return /^[A-Za-z]:(?:[/\\]|$)/u.test(path) || path.startsWith('\\\\') || path.startsWith('//')
}
export function treeSamePath(left, right) {
  const a = treeNormalizePath(left)
  const b = treeNormalizePath(right)
  return a === b || (treeWindowsPath(left) && treeWindowsPath(right) && a.toLowerCase() === b.toLowerCase())
}
export function treeIsInside(child, parent) {
  const a = treeNormalizePath(child)
  const b = treeNormalizePath(parent)
  if (treeSamePath(child, parent)) return true
  const prefix = b === '/' ? '/' : `${b}/`
  return (treeWindowsPath(child) && treeWindowsPath(parent) ? a.toLowerCase() : a)
    .startsWith(treeWindowsPath(child) && treeWindowsPath(parent) ? prefix.toLowerCase() : prefix)
}
export function treeBaseName(path) {
  const value = treeNormalizePath(path)
  if (value === '/') return ''
  return value.slice(value.lastIndexOf('/') + 1)
}
export function treeChildPath(directory, name) {
  const trimmed = String(directory).replace(/[\\/]+$/u, '')
  const separator = directory.includes('\\') ? '\\' : '/'
  return `${trimmed}${separator}${name}`
}
/** 取父目录，保留路径原来的分隔符风格；盘符根返回 `C:\`。 */
export function treeParentPath(path) {
  const trimmed = String(path).replace(/[\\/]+$/u, '')
  const separator = trimmed.includes('\\') ? '\\' : '/'
  const index = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  if (index < 0) return trimmed
  const parent = index === 0 ? '' : trimmed.slice(0, index)
  if (/^[A-Za-z]:$/u.test(parent)) return `${parent}${separator}`
  return parent === '' ? separator : parent
}
export function workspaceFolderPath(path) {
  if (typeof path !== 'string' || path === '') return ''
  const normalized = treeNormalizePath(path)
  return treeWindowsPath(path) ? normalized.toLowerCase() : normalized
}

/** 每个工作区最近的已注册祖先工作区 id；根工作区为 undefined。 */
export function workspaceParentMap(items) {
  const normalized = items.map(item => ({
    id: item.workspaceId,
    path: workspaceFolderPath(item.path),
  }))
  const parents = new Map()
  for (const child of normalized) {
    let owner
    let longest = -1
    for (const candidate of normalized) {
      if (candidate.id === child.id) continue
      if (
        candidate.path.length > longest
        && child.path !== candidate.path
        && candidate.path !== ''
        && child.path.startsWith(candidate.path === '/' ? '/' : `${candidate.path}/`)
      ) {
        owner = candidate.id
        longest = candidate.path.length
      }
    }
    parents.set(child.id, owner)
  }
  return parents
}
