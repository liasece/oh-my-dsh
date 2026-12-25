/**
 * `lib/shipped.js` 的解析契约：从宿主安装目录锚点找包，并且支持子路径导出。
 *
 * 0.3.0 的 `AgentToolRegistry` 只在 `@deepseek-ai/dsh-tools/pipeline` 这个子路径
 * 导出，所以解析器必须读懂 `exports` 里的 `"./pipeline"`；只按包根解析会在
 * link 安装的 profile 里找不到模块。
 */
import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { importShipped } from '../lib/shipped.js'

test('按安装目录锚点解析包根与 exports 子路径', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'oh-my-dsh-shipped-'))
  const original = process.argv[1]
  t.after(async () => {
    process.argv[1] = original
    await rm(dir, { recursive: true, force: true })
  })

  const pkg = join(dir, 'node_modules', '@scope', 'fake-package')
  await mkdir(join(pkg, 'lib'), { recursive: true })
  await writeFile(join(pkg, 'package.json'), JSON.stringify({
    name: '@scope/fake-package',
    type: 'module',
    exports: {
      '.': { types: './lib/types.d.ts', default: './lib/index.js' },
      './pipeline': { default: './lib/pipeline.js' },
    },
  }))
  await writeFile(join(pkg, 'lib', 'index.js'), 'export const root = true\n')
  await writeFile(join(pkg, 'lib', 'pipeline.js'), 'export const subpath = true\n')
  const anchor = join(dir, 'anchor.mjs')
  await writeFile(anchor, '\n')
  process.argv[1] = anchor

  assert.equal((await importShipped('@scope/fake-package')).root, true)
  assert.equal((await importShipped('@scope/fake-package/pipeline')).subpath, true)
})

test('链接安装的插件不带 node_modules，Host 入口仍能从宿主解析全部配置段', async t => {
  const bundle = await mkdtemp(join(tmpdir(), 'oh-my-dsh-bundle-'))
  t.after(() => rm(bundle, { recursive: true, force: true }))
  for (const file of ['package.json', 'index.js', 'lib']) {
    await cp(new URL('../' + file, import.meta.url), join(bundle, file), { recursive: true })
  }
  const { Config } = await import(pathToFileURL(join(bundle, 'index.js')))
  const config = Config({})
  assert.equal(config.peakValley.enabled.get(), true)
  assert.equal(config.candidates.enabled.get(), true)
})
