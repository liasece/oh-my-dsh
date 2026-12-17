/**
 * 从 Harness 安装目录导入随包发布的运行时包（`@deepseek-ai/*`、`zod`）。
 *
 * 以目录链接方式装入 profile 的 bundle，其自身目录里没有这些依赖；而 Host
 * 进程总是由安装目录内的脚本启动（`process.argv[1]`），因此从该锚点解析
 * 得到的副本与 Harness 自己加载的是同一份。ESM 入口显式选择：`require.resolve`
 * 会命中 CommonJS 孪生文件，类身份与 Host 不一致。
 */
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

function importCondition(target) {
  while (target && typeof target === 'object') target = target.import ?? target.default ?? target.node
  return typeof target === 'string' ? target : undefined
}

/**
 * 拆出包名与子路径。`@scope/name/pipeline` 要按两级作用域名切分，不能按第一个
 * 斜杠切，否则作用域名会被当成整个包名。
 * @param specifier - 裸模块名，可带子路径。
 * @returns 包名与子路径；子路径没有时为 undefined。
 */
function splitSpecifier(specifier) {
  const parts = specifier.split('/')
  const nameLength = specifier.startsWith('@') ? 2 : 1
  return {
    name: parts.slice(0, nameLength).join('/'),
    subpath: parts.length > nameLength ? parts.slice(nameLength).join('/') : undefined,
  }
}

function resolveExportTarget(exportsField, subpath, main) {
  const key = subpath === undefined ? '.' : './' + subpath
  if (exportsField === undefined || exportsField === null) {
    return subpath === undefined ? (main ?? 'index.js') : subpath
  }
  // 少数包把条件直接写在 exports 顶层（没有 "." 这一层），包根解析沿用旧行为；
  // 子路径仍然只认精确键，避免把条件对象误当成子路径入口。
  const entry = subpath === undefined
    ? (typeof exportsField === 'object' && !Array.isArray(exportsField) ? (exportsField['.'] ?? exportsField) : exportsField)
    : (typeof exportsField === 'object' && !Array.isArray(exportsField) ? exportsField[key] : undefined)
  return importCondition(entry)
}

function resolveFromInstallation(specifier) {
  const anchor = process.argv[1]
  if (!anchor) return undefined
  const { name, subpath } = splitSpecifier(specifier)
  for (const base of createRequire(anchor).resolve.paths(name) ?? []) {
    const dir = join(base, name)
    const manifest = join(dir, 'package.json')
    if (!existsSync(manifest)) continue
    const pkg = JSON.parse(readFileSync(manifest, 'utf8'))
    const target = resolveExportTarget(pkg.exports, subpath, pkg.main)
    if (target === undefined) continue
    return pathToFileURL(join(dir, target)).href
  }
  return undefined
}

/**
 * 优先使用安装目录内的副本；找不到时回退普通解析（覆盖从 registry 安装、
 * 自带依赖的情况）。
 * @param specifier - 裸包名。
 * @returns 模块命名空间。
 */
export async function importShipped(specifier) {
  const url = resolveFromInstallation(specifier)
  return await import(url ?? specifier)
}
