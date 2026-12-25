/**
 * 工作区文件夹迁移的浏览器侧门禁：只按宿主 DOM / contextMenus 契约与 Remote
 * 结果驱动，不挂整棵 Harness 树。这里守住：跨父树才接管，同父级仍交给 DSH
 * 原生排序；菜单表单可改名或换父目录；确认前绝不调 move；运行中的 Harness
 * 警告可以重新检测；关闭开关不显示入口，也不拦截任何东西。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const require = createRequire(import.meta.url)
const React = require('react')
const { JSDOM } = require('jsdom')
const clientPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'client.js')

function withDom() {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/', pretendToBeVisual: true })
  const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'MouseEvent', 'Event']
  const previous = new Map()
  for (const key of keys) previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
  for (const key of keys) Object.defineProperty(globalThis, key, { value: dom.window[key], configurable: true, writable: true })
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  return {
    dom,
    restore() {
      for (const key of keys) {
        const descriptor = previous.get(key)
        if (descriptor === undefined) delete globalThis[key]
        else Object.defineProperty(globalThis, key, descriptor)
      }
      dom.window.close()
    },
  }
}

function loadClient() {
  const source = readFileSync(clientPath, 'utf8')
  let registration
  const windowStub = {
    __ModuleLoader__: { load: (value) => { registration = value } },
    addEventListener: (...args) => globalThis.window?.addEventListener(...args),
    removeEventListener: (...args) => globalThis.window?.removeEventListener(...args),
    get innerWidth() { return globalThis.window?.innerWidth ?? 1024 },
    get innerHeight() { return globalThis.window?.innerHeight ?? 768 },
  }
  const documentStub = {
    get body() { return globalThis.document?.body },
    get head() { return globalThis.document?.head ?? { appendChild() {} } },
    querySelector: selector => globalThis.document?.querySelector(selector) ?? null,
    querySelectorAll: selector => globalThis.document?.querySelectorAll(selector) ?? [],
    createElement: tag => globalThis.document?.createElement(tag) ?? { dataset: {}, remove() {} },
    addEventListener: (...args) => globalThis.document?.addEventListener(...args),
    removeEventListener: (...args) => globalThis.document?.removeEventListener(...args),
  }
  new Function('window', 'document', 'setInterval', 'clearInterval', 'module', 'exports', source)(
    windowStub, documentStub, () => 0, () => {}, { exports: {} }, {},
  )
  assert.ok(registration !== undefined)
  return registration.factory(specifier => {
    if (specifier === 'react') return React
    if (specifier === 'react/jsx-runtime') return require('react/jsx-runtime')
    if (specifier === 'react-dom') return require('react-dom')
    if (specifier === 'react-dom/client') return require('react-dom/client')
    if (specifier === 'zod') return require('zod')
    if (specifier === '@deepseek-ai/dsh-client-ui-primitives') {
      return {
        MenuSurface: ({ children, ...rest }) => React.createElement('div', rest, children),
        IconSettingsOutlineRegular: props => React.createElement('svg', { 'data-icon': 'settings', ...props }),
        IconCloseOutlineRegular: props => React.createElement('svg', { 'data-icon': 'close', ...props }),
      }
    }
    throw new Error(`未预期的依赖: ${specifier}`)
  })
}

function fakeForm(value) {
  const listeners = new Set()
  return {
    getSnapshot: () => ({ status: 'ready', value, writable: true, revision: 1 }),
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
    notify() { for (const fn of listeners) fn() },
    mutate: async () => true,
  }
}

async function applyClient(exports, { configForms, remote, data } = {}) {
  const { act } = React
  const slots = new Map()
  const dictionaries = new Map()
  const menus = new Map()
  const ctx = {
    effect: (factory) => {
      const value = factory()
      return typeof value === 'function' ? value : () => {}
    },
    locale: {
      register: (ns, dicts) => { dictionaries.set(ns, dicts); return () => {} },
      bind: (ns) => (key) => dictionaries.get(ns)?.zh?.[key] ?? key,
    },
    sessions: { binding: () => undefined, list: { getSnapshot: () => ({ byId: data?.byId ?? {} }) }, scope: id => ({ sessionId: id }) },
    shortcuts: { observeFixedInput: () => () => {} },
    remote: { $mount: async () => () => {}, models: { catalog: async () => ({ ok: true, value: { groups: [] } }) }, ...(remote ?? {}) },
    contextMenus: {
      register: options => { menus.set(options.id, options); return () => {} },
    },
    get: (name) => {
      if (name === 'configForms') return configForms
      if (name === 'conversation') return data?.conversation
      if (name === 'workspaces') return data?.workspaces
      return undefined
    },
    slots: {
      inject: (_slot, callback) => { callback(); return () => {} },
      register: (options, component) => { slots.set(`${options.name}#${options.id}`, { options, component }); return () => {} },
    },
    inject: (_deps, callback) => { callback(ctx); const done = Promise.resolve(); done.dispose = async () => {}; return done },
  }
  await act(async () => { await exports.apply(ctx) })
  return { slots, dictionaries, menus }
}

const ITEMS = [
  { workspaceId: 'w-parent', title: 'Source root', path: '/repo/src', sessionIds: [] },
  { workspaceId: 'w-a', title: 'Alpha', path: '/repo/src/alpha', sessionIds: ['s-a'] },
  { workspaceId: 'w-sib', title: 'Beta', path: '/repo/src/beta', sessionIds: [] },
  { workspaceId: 'w-inside', title: 'Nested', path: '/repo/src/alpha/packages/beta', sessionIds: ['s-in'] },
  { workspaceId: 'w-b-parent', title: 'Lib root', path: '/repo/lib', sessionIds: [] },
  { workspaceId: 'w-b', title: 'Gamma', path: '/repo/lib/gamma', sessionIds: [] },
]

function makeDom() {
  const document = globalThis.document
  const make = (id, title) => {
    const section = document.createElement('div')
    section.setAttribute('style', '--dsh-workspace-indent:0px')
    const row = document.createElement('div')
    row.setAttribute('data-row-key', `workspace:${id}`)
    row.textContent = title
    section.appendChild(row)
    document.body.appendChild(section)
    return { section, row }
  }
  const groups = {}
  for (const item of ITEMS) groups[item.workspaceId] = make(item.workspaceId, item.title)
  return groups
}

function fire(element, type, transfer) {
  const event = new globalThis.window.MouseEvent(type, { bubbles: true, cancelable: true })
  if (transfer !== undefined) Object.defineProperty(event, 'dataTransfer', { value: transfer, configurable: true })
  element.dispatchEvent(event)
  return event
}

function transfer() {
  return { effectAllowed: 'move', dropEffect: 'move', types: ['text/plain'], getData: () => 'w-a' }
}

const previewValue = {
  ok: true,
  workspaceId: 'w-a', title: 'Alpha', targetWorkspaceId: 'w-b', targetTitle: 'Gamma',
  fromPath: '/repo/src/alpha', toPath: '/repo/lib/gamma/alpha',
  workspaces: [
    { id: 'w-a', title: 'Alpha', fromPath: '/repo/src/alpha', toPath: '/repo/lib/gamma/alpha', sessionCount: 2 },
    { id: 'w-inside', title: 'Nested', fromPath: '/repo/src/alpha/packages/beta', toPath: '/repo/lib/gamma/alpha/packages/beta', sessionCount: 1 },
  ],
  sessionCount: 3,
  harnesses: [
    { id: 'dsh', name: 'DSH', exists: true, running: false, sessions: 3, settings: 2, files: 0, directories: 2 },
    { id: 'codex', name: 'Codex', exists: true, running: false, sessions: 4, settings: 2, files: 1, directories: 1 },
    { id: 'claude-code', name: 'Claude Code', exists: false, running: false, sessions: 0, settings: 0, files: 0, directories: 0 },
  ],
  running: [], runningChecked: true,
}
const reportValue = {
  ...previewValue, ok: true, movedTotal: 3, moved: ['s-a', 's-in', 's-x'], skipped: [], bytes: 1234,
  backupDir: '/backups/workspace-move/stamp', reindexed: true, running: [],
}
const folderPreviewValue = {
  ...previewValue,
  mode: 'path', targetTitle: 'Alpha Renamed', targetPath: '/repo/src/alpha-renamed', toPath: '/repo/src/alpha-renamed',
  targetWorkspaceId: undefined,
  workspaces: [
    { id: 'w-a', title: 'Alpha', fromPath: '/repo/src/alpha', toPath: '/repo/src/alpha-renamed', sessionCount: 2 },
    { id: 'w-inside', title: 'Nested', fromPath: '/repo/src/alpha/packages/beta', toPath: '/repo/src/alpha-renamed/packages/beta', sessionCount: 1 },
  ],
}
const folderReportValue = {
  ...folderPreviewValue, ok: true, movedTotal: 3, moved: ['s-a', 's-in', 's-x'], skipped: [], bytes: 1234,
  backupDir: '/backups/workspace-move/stamp', reindexed: true, running: [],
  // 只被加载、没跑回合的会话：迁移照做，但成功页要说清重启前别继续用。
  resident: ['s-a'],
}

async function setUp({ enabled = true, remote } = {}) {
  const exports = loadClient()
  const form = fakeForm({ workspaceTreeMove: { enabled: { get: () => enabled } } })
  const calls = { preview: [], move: [], folderPreview: [], folderMove: [] }
  const service = {
    previewWorkspaceTreeMove: async req => { calls.preview.push(req); return remote?.preview ? remote.preview(req, calls.preview.length) : { ok: true, value: previewValue } },
    moveWorkspaceTree: async req => { calls.move.push(req); return remote?.move ? remote.move(req, calls.move.length) : { ok: true, value: reportValue } },
    previewWorkspaceFolderMove: async req => {
      calls.folderPreview.push(req)
      return remote?.folderPreview ? remote.folderPreview(req, calls.folderPreview.length) : { ok: true, value: folderPreviewValue }
    },
    moveWorkspaceFolder: async req => {
      calls.folderMove.push(req)
      return remote?.folderMove ? remote.folderMove(req, calls.folderMove.length) : { ok: true, value: folderReportValue }
    },
  }
  const mounted = await applyClient(exports, {
    configForms: { get: () => form },
    remote: { ohMyDsh: service },
    data: { workspaces: { list: { getSnapshot: () => ({ items: ITEMS }) } } },
  })
  const act = React.act
  const settle = async () => {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  }
  const groups = makeDom()
  const query = selector => globalThis.document.querySelector(selector)
  const clickText = async text => {
    const button = [...globalThis.document.querySelectorAll('button')].find(item => item.textContent.includes(text))
    assert.ok(button !== undefined, `找不到按钮：${text}`)
    await act(async () => { button.click(); await Promise.resolve(); await Promise.resolve() })
    await settle()
  }
  return { act, settle, calls, groups, query, clickText, service, menus: mounted.menus,
    disable() { enabled = false; form.notify() },
  }
}

test('拖动跨父树：dragover 接管、松手先预览，确认后才迁移并显示结果', async () => {
  const dom = withDom()
  try {
    const h = await setUp()
    const t = transfer()
    await h.act(async () => { fire(h.groups['w-a'].row, 'dragstart', t) })
    assert.equal(h.query('.omd-wtHint'), null, 'dragover 之前不出现提示')
    let over
    await h.act(async () => { over = fire(h.groups['w-b'].section, 'dragover', t) })
    assert.equal(over.defaultPrevented, true, '跨树拖动必须接管默认行为')
    assert.match(h.query('.omd-wtHint')?.textContent ?? '', /松手后确认把「Alpha」迁到「Gamma」目录下/)
    assert.equal(h.groups['w-b'].row.classList.contains('omd-wtTarget'), true, '目标工作区行有高亮')
    assert.equal(h.calls.preview.length, 0, 'dragover 不写任何数据')
    let drop
    await h.act(async () => { drop = fire(h.groups['w-b'].section, 'drop', t); await Promise.resolve(); await Promise.resolve() })
    assert.equal(drop.defaultPrevented, true)
    await h.settle()
    assert.deepEqual(h.calls.preview, [{ workspaceId: 'w-a', targetWorkspaceId: 'w-b' }], '默认只预览，不迁移')
    assert.equal(h.calls.move.length, 0)
    const dialog = h.query('[data-omd-workspace-tree-dialog]')
    assert.ok(dialog !== null, '松手后打开确认对话框')
    assert.match(dialog.textContent, /迁移「Alpha」到「Gamma」目录下？/)
    assert.match(dialog.textContent, /\/repo\/src\/alpha/)
    assert.match(dialog.textContent, /\/repo\/lib\/gamma\/alpha/)
    assert.match(dialog.textContent, /DSH/)
    assert.match(dialog.textContent, /Codex/)
    assert.match(dialog.textContent, /3 条会话/)
    assert.equal(h.query('.omd-wtHint'), null, '对话框打开后提示条收起')

    await h.clickText('迁移到这个目录')
    assert.deepEqual(h.calls.move, [{ workspaceId: 'w-a', targetWorkspaceId: 'w-b' }], '只有确认按钮才调 move')
    assert.match(h.query('.omd-wtDialog')?.textContent ?? '', /已迁移到新目录/)
    assert.match(h.query('.omd-wtDialog')?.textContent ?? '', /已迁移 3 条 DSH 会话记录/)
    assert.match(h.query('.omd-wtDialog')?.textContent ?? '', /\/backups\/workspace-move\/stamp/)
    assert.equal(h.query('.omd-wtTarget')?.classList.contains('omd-wtTarget') ?? false, false, 'drop 后清掉高亮')

    await h.clickText('完成')
    assert.equal(h.query('[data-omd-workspace-tree-dialog]'), null, '完成后对话框消失')
  } finally {
    dom.restore()
  }
})

test('同父级仍交给 DSH 原生排序；往自己子目录拖被挡住并说明原因', async () => {
  const dom = withDom()
  try {
    const h = await setUp()
    const t = transfer()
    await h.act(async () => { fire(h.groups['w-a'].row, 'dragstart', t) })
    let same
    await h.act(async () => { same = fire(h.groups['w-sib'].section, 'dragover', t) })
    assert.equal(same.defaultPrevented, false, '同父级不能抢 DSH 的 dragover')
    assert.equal(h.query('.omd-wtHint'), null)
    assert.equal(h.groups['w-sib'].row.classList.contains('omd-wtTarget'), false)

    let inside
    await h.act(async () => { inside = fire(h.groups['w-inside'].section, 'dragover', t) })
    assert.equal(inside.defaultPrevented, true)
    assert.match(h.query('.omd-wtHint')?.textContent ?? '', /不能把「Alpha」移进它自己的子目录/)
    await h.act(async () => { fire(h.groups['w-inside'].section, 'drop', t); await Promise.resolve() })
    await h.settle()
    assert.equal(h.calls.preview.length, 0, '客户端先拒绝，不发远端预览')
    assert.match(h.query('.omd-wtDialog')?.textContent ?? '', /不能把工作区移进它自己的子目录/)
  } finally {
    dom.restore()
  }
})

test('Harness 正在运行时显示名单并可重新检测；关掉开关不再接管拖动', async () => {
  const dom = withDom()
  try {
    let attempts = 0
    const blocked = {
      ok: false, code: 'harness-running', message: 'Codex 正在使用',
      workspaceId: 'w-a', title: 'Alpha', targetWorkspaceId: 'w-b', targetTitle: 'Gamma',
      fromPath: '/repo/src/alpha', toPath: '/repo/lib/gamma/alpha',
      workspaces: previewValue.workspaces, sessionCount: 3,
      harnesses: [
        { id: 'dsh', name: 'DSH', exists: true, running: false, sessions: 3, settings: 2, files: 0, directories: 2 },
        { id: 'codex', name: 'Codex', exists: true, running: true, sessions: 4, settings: 2, files: 1, directories: 1 },
      ],
      running: [{ id: 'codex', name: 'Codex', pid: 4321, cwd: '/repo/src/alpha' }], runningChecked: true,
    }
    const h = await setUp({ remote: { preview: async () => ({ ok: true, value: (attempts++ === 0 ? blocked : previewValue) }) } })
    const t = transfer()
    await h.act(async () => { fire(h.groups['w-a'].row, 'dragstart', t) })
    await h.act(async () => { fire(h.groups['w-b'].row, 'dragover', t) })
    await h.act(async () => { fire(h.groups['w-b'].row, 'drop', t); await Promise.resolve() })
    await h.settle()
    let dialog = h.query('.omd-wtDialog')
    assert.match(dialog?.textContent ?? '', /有第三方 Harness 正在使用这个工作区/)
    assert.match(dialog?.textContent ?? '', /Codex（PID 4321）/)
    assert.match(dialog?.textContent ?? '', /重新检测/)
    assert.equal(h.calls.move.length, 0)

    await h.clickText('重新检测')
    assert.equal(h.calls.preview.length, 2, '重新检测再走一次预览')
    dialog = h.query('.omd-wtDialog')
    assert.match(dialog?.textContent ?? '', /迁移「Alpha」到「Gamma」目录下？/)
    // 取消不迁移。
    await h.clickText('取消')
    assert.equal(h.calls.move.length, 0)
    assert.equal(h.query('.omd-wtDialog'), null)

  } finally {
    dom.restore()
  }
})

test('关掉开关后跨树拖动不再被拦截', async () => {
  const dom = withDom()
  try {
    const h = await setUp({ enabled: false })
    const t = transfer()
    await h.act(async () => { fire(h.groups['w-a'].row, 'dragstart', t) })
    let over
    await h.act(async () => { over = fire(h.groups['w-b'].row, 'dragover', t) })
    assert.equal(over.defaultPrevented, false)
    assert.equal(h.query('.omd-wtHint'), null)
    assert.equal(h.calls.preview.length, 0)
  } finally {
    dom.restore()
  }
})

test('drop 未触发时用 dragend 兜底打开预览，且不二次弹窗', async () => {
  const dom = withDom()
  try {
    const h = await setUp()
    const t = transfer()
    await h.act(async () => { fire(h.groups['w-a'].row, 'dragstart', t) })
    await h.act(async () => { fire(h.groups['w-b'].row, 'dragover', t) })
    await h.act(async () => { fire(h.groups['w-b'].row, 'dragend', t); await Promise.resolve(); await Promise.resolve() })
    await h.settle()
    assert.equal(h.calls.preview.length, 1, 'dragend 兜底只预览一次')
    assert.match(h.query('.omd-wtDialog')?.textContent ?? '', /迁移「Alpha」/)
    // 再发一次 dragend 不应重复打开或重发预览。
    await h.act(async () => { fire(h.groups['w-b'].row, 'dragend', t) })
    await h.settle()
    assert.equal(h.calls.preview.length, 1)
  } finally {
    dom.restore()
  }
})

test('侧栏工作区菜单：移动到目标文件夹，父目录与名字可改，确认前只预览', async () => {
  const dom = withDom()
  try {
    const h = await setUp()
    const menu = h.menus.get('oh-my-dsh.workspace-folder')
    assert.ok(menu !== undefined, '注册了工作区菜单入口')
    const actions = menu.resolve({ workspaceId: 'w-a', path: '/repo/src/alpha', displayTitle: 'Alpha' })
    assert.equal(actions.length, 1)
    assert.equal(actions[0].label, '移动到目标文件夹…')

    await h.act(async () => { actions[0].run(); await Promise.resolve() })
    const dialog = h.query('.omd-wtDialog')
    assert.match(dialog?.textContent ?? '', /移动「Alpha」到目标文件夹/)
    assert.match(dialog?.textContent ?? '', /当前路径/)
    const inputs = [...globalThis.document.querySelectorAll('.omd-wtInput')]
    assert.equal(inputs.length, 2)
    assert.equal(inputs[0].value, '/repo/src')
    assert.equal(inputs[1].value, 'alpha')

    // 改最后一段就是重命名；浏览器侧只把拼好的完整路径交给宿主。
    await h.act(async () => {
      const setter = Object.getOwnPropertyDescriptor(globalThis.window.HTMLInputElement.prototype, 'value').set
      setter.call(inputs[1], 'alpha-renamed')
      inputs[1].dispatchEvent(new globalThis.window.Event('input', { bubbles: true }))
    })
    assert.match(h.query('.omd-wtDialog')?.textContent ?? '', /\/repo\/src\/alpha-renamed/)

    await h.clickText('检查并继续')
    assert.deepEqual(h.calls.folderPreview, [{ workspaceId: 'w-a', targetPath: '/repo/src/alpha-renamed' }])
    assert.equal(h.calls.folderMove.length, 0, '预览不迁移')
    assert.match(h.query('.omd-wtDialog')?.textContent ?? '', /把「Alpha」移到这个目标文件夹？/)
    assert.match(h.query('.omd-wtDialog')?.textContent ?? '', /\/repo\/src\/alpha-renamed/)

    await h.clickText('迁移到这个目录')
    assert.deepEqual(h.calls.folderMove, [{ workspaceId: 'w-a', targetPath: '/repo/src/alpha-renamed' }])
    assert.match(h.query('.omd-wtDialog')?.textContent ?? '', /已迁移到新目录/)
    assert.match(h.query('.omd-wtDialog')?.textContent ?? '', /1 个 DSH 会话已加载但当时空闲/)
  } finally {
    dom.restore()
  }
})

test('关掉开关后工作区菜单不显示移动入口', async () => {
  const dom = withDom()
  try {
    const h = await setUp({ enabled: false })
    const menu = h.menus.get('oh-my-dsh.workspace-folder')
    assert.ok(menu !== undefined, '菜单贡献仍注册，但 resolve 为空')
    assert.deepEqual(menu.resolve({ workspaceId: 'w-a', path: '/repo/src/alpha', displayTitle: 'Alpha' }), [])
  } finally {
    dom.restore()
  }
})

test('检查时取消或关闭开关，迟到的预览不能重新打开对话框', async () => {
  const dom = withDom()
  try {
    const pending = Promise.withResolvers()
    const h = await setUp({ remote: { folderPreview: () => pending.promise } })
    const action = h.menus.get('oh-my-dsh.workspace-folder').resolve({ workspaceId: 'w-a', path: '/repo/src/alpha' })[0]
    await h.act(async () => action.run())
    await h.clickText('检查并继续')
    await h.act(async () => {
      document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    assert.ok(!h.query('.omd-wtDialog'))
    await h.act(async () => pending.resolve({ ok: true, value: folderPreviewValue }))
    assert.ok(!h.query('.omd-wtDialog'))
    await h.act(async () => action.run())
    await h.clickText('检查并继续')
    assert.ok(h.query('.omd-wtDialog'))
    await h.act(async () => h.disable())
    assert.ok(!h.query('.omd-wtDialog'))
    assert.equal(h.calls.folderMove.length, 0)
  } finally {
    dom.restore()
  }
})

test('跨树悬停后直接松到同级行，清掉高亮并把落点交还原生排序', async () => {
  const dom = withDom()
  try {
    const h = await setUp()
    const t = transfer()
    await h.act(async () => {
      fire(h.groups['w-a'].row, 'dragstart', t)
      fire(h.groups['w-b'].row, 'dragover', t)
      assert.equal(fire(h.groups['w-sib'].row, 'drop', t).defaultPrevented, false)
      fire(h.groups['w-a'].row, 'dragend', t)
    })
    assert.equal(h.query('.omd-wtTarget'), null)
    assert.equal(h.calls.preview.length, 0)
  } finally {
    dom.restore()
  }
})
