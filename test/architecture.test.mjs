import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { inspectModules, inspectResources } from '../tools/architecture.mjs'

const inspect = sources => inspectModules(new Map(Object.entries(sources)), { checkGlobals: false })
function reject(sources, rule) {
  const issues = inspect(sources)
  assert(issues.some(issue => issue.includes('[' + rule + ']')),
    JSON.stringify({ sources, expected: rule, issues }))
}

const api = 'client/src/data/api.js'
const data = 'client/src/data/index.js'
const runtime = 'client/src/runtime/index.js'
const screen = 'client/src/features/example/ui/view.js'
const logic = 'client/src/features/example/logic/state.js'

test('运行端独立装配，允许使用共享契约、平台钩子和按键订阅的状态查询', () => {
  assert.deepEqual(inspect({
    'index.js': "import './lib/workspace-move/index.js'",
    'lib/workspace-move/index.js': "import '../base/workspace/records.js'; ctx.on('agent/created', install)",
    'lib/base/workspace/records.js': "import './core.js'",
    'lib/base/workspace/core.js': "import { stat } from 'node:fs/promises'",
    'lib/remote.js': 'export const SERVICE = "ohMyDsh"',
    [api]: "import { SERVICE } from '../../../lib/remote.js'; export const createApi = ctx => ctx.remote[SERVICE]",
    [data]: "import { createApi } from './api.js'; export const createClientData = ctx => { const api = createApi(ctx); return { refresh: () => api.workspaces() } }",
    [runtime]: "import { createClientData } from '../data/index.js'; import '../features/example/ui/view.js'; window.addEventListener('online', refresh)",
    [logic]: 'export const keyOf = session => session.id',
    [screen]: "import '../logic/state.js'; import '../../../base/ui/layout.css'; document.addEventListener('drop', handle); form.subscribe(refresh)",
    'client/src/base/ui/layout.css': '.frame { max-height: calc(100dvh - env(safe-area-inset-top)) }',
  }), [])
})

test('引入、转出和动态导入都不能绕过运行端、功能或同层边界', () => {
  reject({ 'lib/a/index.js': "export * from '../b/index.js'", 'lib/b/index.js': '' }, 'dependency')
  reject({ 'lib/base/workspace/records.js': "import '../../a/index.js'", 'lib/a/index.js': '' }, 'dependency')
  reject({ 'lib/service.js': "import './a/index.js'", 'lib/a/index.js': '' }, 'dependency')
  reject({ [screen]: "import('./other.js')", [screen.replace('view', 'other')]: '' }, 'dependency')
  reject({ [screen]: "import '../../b/logic/data.js'", 'client/src/features/b/logic/data.js': '' }, 'dependency')
  reject({ [screen]: "import '../../../../../lib/service.js'", 'lib/service.js': '' }, 'dependency')
  reject({ [logic]: "import('../../../base/ui/button.js')", 'client/src/base/ui/button.js': '' }, 'dependency')
  reject({ [screen]: 'import(path)' }, 'import')
  reject({ [screen]: "import './missing.js'" }, 'missing')
  reject({ [screen]: "import '../logic/state.js'", [logic]: "export * from '../ui/view.js'" }, 'cycle')
})

test('页面、逻辑、辅助文件、Store 和装配入口均不能获取或转交传输能力', () => {
  reject({ [screen]: "import { createApi as read } from '../../../data/api.js'", [api]: '' }, 'dependency')
  reject({ [runtime]: "export * from '../data/api.js'", [api]: '' }, 'dependency')
  reject({ [data]: "export * from './api.js'", [api]: '' }, 'escape')
  reject({ [data]: "export function createClientData(ctx) { const api = createApi(ctx); return { call: api.catalog } }" }, 'escape')
  reject({ [runtime]: 'function registerUi(ctx) { installStore(ctx) }' }, 'escape')
  reject({ [runtime]: 'ctx.inject(["remote"], scope => attach(scope))' }, 'escape')
  reject({ [runtime]: 'export default { apply(host) { install({ store: host }) } }' }, 'escape')
  reject({ [data]: 'export function createClientData(ctx) { return { store: ctx } }' }, 'escape')
  reject({ [screen]: 'ctx.inject(["sessions"], receive)' }, 'context')
  reject({ [runtime]: 'function registerUi(ctx) { return { ...ctx } }' }, 'escape')
  reject({ [data]: "import { createApi } from './api.js'; export const createClientData = ctx => { const api = createApi(ctx); return { ...api } }", [api]: '' }, 'escape')
  reject({ [screen]: 'const { remote: rpc } = context; rpc.models.catalog()' }, 'transport')
  reject({ [runtime]: 'install({ query: ctx?.["re" + "mote"].read })' }, 'transport')
  reject({ [logic]: "const raw = ctx.get('sessions')" }, 'context')
  reject({ [screen]: 'const save = form.mutate.bind(form)' }, 'data')
  reject({ [screen]: 'const { getSnapshot: read } = injected' }, 'data')
  reject({ [screen]: 'function render({request: send}) { return send() }' }, 'data')
  reject({ [screen]: 'const browser = window; browser.fetch("/api")' }, 'transport')
  reject({ [screen]: 'const key = "fetch"; const get = globalThis[key]' }, 'transport')
  reject({ [screen]: 'const { XMLHttpRequest: Http } = window' }, 'transport')
  reject({ [runtime]: 'new WebSocket(url)' }, 'transport')
  reject({ [data]: 'fetch(url)' }, 'transport')
  reject({ 'client/src/features/a/support/helper.js': 'navigator.sendBeacon(url)' }, 'transport')
  reject({ 'client/src/features/a/store/store.js': 'export const store = { apiClient }' }, 'data')
  reject({ [screen]: 'Reflect.get(window, method)' }, 'dynamic')
  reject({ [screen]: 'window[method]()' }, 'dynamic')
  reject({ [logic]: "loadHost('react')" }, 'host')
})

test('基础布局不认识业务，业务不能自行占用视口或扣除安全区', () => {
  reject({ 'client/src/base/ui/button.js': "import '../../features/example/ui/view.js'", [screen]: '' }, 'dependency')
  reject({ [screen]: 'const { innerHeight: height } = window' }, 'layout')
  reject({ [logic]: 'const style = "padding:env(safe-area-inset-left)"' }, 'layout')
  reject({ 'client/src/features/a/ui/page.css': '.page{height:100dvh}' }, 'layout')
  reject({ 'client/src/base/ui/page.css': '@import "third-party.css"' }, 'resource')
})

test('业务事件总线与新入口不能藏在旧目录检查范围之外', () => {
  assert.ok(inspectModules(new Map([[screen, 'setResult(null)']])).some(issue => issue.includes('[global] setResult')))
  reject({ [screen]: "document.addEventListener('new-config', refresh)" }, 'event')
  reject({ [screen]: "window.dispatchEvent(new CustomEvent('new-config'))" }, 'event')
  reject({ [screen]: "store['em' + 'it']('finished')" }, 'event')
  reject({ 'lib/agent-tools.js': "ctx.on('private/topic', fn)" }, 'event')
  reject({ 'lib/new/index.js': "import { EventEmitter as Bus } from 'node:events'" }, 'import')
  reject({ 'lib/new/index.js': 'const req = require' }, 'import')
  reject({ 'src/legacy/loader.js': 'export const bypass = true' }, 'location')
  reject({ 'client/src/new/store.ts': '' }, 'location')
  reject({ 'lib/new/index.js': 'this is broken JS' }, 'syntax')
})

test('插件实际导出路径、安装默认段与双语资源必须和 Host 一起可用', () => {
  const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8')
  const pkg = JSON.parse(read('package.json'))
  const files = new Map(['client/src/data/settings.js', 'client/src/runtime/settings.js', 'package.json', 'locale/zh.json', 'locale/en.json', pkg.dsh.bundle.patch.slice(2),
    ...Object.values(pkg.exports).filter(path => !path.includes('*')).map(path => path.slice(2)),
  ].map(path => [path, read(path)]))
  assert.deepEqual(inspectResources(files), [])
  files.set('client/src/data/settings.js', files.get('client/src/data/settings.js').replace('workspaceStatus', 'missing'))
  files.delete('locale/en.json')
  files.delete('client.js')
  files.set('cordis.patch.yml', files.get('cordis.patch.yml').replace('enabled: true', 'enabled: false'))
  files.set('icon.svg', '<svg onload="go()"/>')
  const issues = inspectResources(files).join('\n')
  for (const expected of ['client/src/data/settings.js', 'locale/en.json', './client', 'cordis.patch.yml', 'icon.svg']) assert(issues.includes(expected))
})

test('功能样式可组织子项，但不接管开关留白', () => {
  const file = 'client/src/features/candidates/ui/styles.css'
  assert.deepEqual(inspect({ [file]: '.omd-switch .hint{padding:0}.row{gap:8px}' }), [])
  reject({ [file]: '.row .omd-switch{padding:2px}', 'client/src/base/ui/layout.css': '.omd-switch{display:flex}' }, 'layout')
  reject({ [file]: '.omd-switch{margin-inline:4px}' }, 'layout')
})

test('未知名称的组件同样受检查', () => {
  const name = '.probe-' + Math.random().toString(36).slice(2);
  const control = 'client/src/base/ui/layout.css'
  const host = 'client/src/features/candidates/ui/styles.css'
  assert.deepEqual(inspect({[control]: name+'{padding:6px}',[host]: '.row{gap:5px}'}), [])
  reject({[control]: name+'{padding:6px}',[host]: '.row '+name+'{padding-inline:4px}'}, 'layout')
  reject({[control]: name+'{margin:6px}'}, 'layout')
});
