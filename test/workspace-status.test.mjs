/**
 * 工作区行聚合状态点：按路径把子工作区的会话算给父工作区，点击打开状态会话，
 * 并跟着快照、语言与配置开关刷新，卸载时清掉自己补的 DOM。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const require = createRequire(import.meta.url)
const React = require('react')
const act = React.act ?? require('react-dom/test-utils').act
const { JSDOM } = require('jsdom')

const here = dirname(fileURLToPath(import.meta.url))
const clientPath = join(here, '..', 'client.js')

/** 装上 jsdom 全局，并给每个用例一个干净的 client.js 模块实例。 */
function withDom() {
  const dom = new JSDOM('<!doctype html><html><body><div id="sidebar"></div></body></html>', {
    url: 'http://localhost/',
    pretendToBeVisual: true,
  })
  const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'MouseEvent', 'Event', 'MutationObserver']
  const previous = new Map()
  for (const key of keys) previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
  for (const key of keys) {
    Object.defineProperty(globalThis, key, { value: dom.window[key], configurable: true, writable: true })
  }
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

/** 执行 client.js，拿到注册的工厂。 */
function loadClient(primitives = {}) {
  const source = readFileSync(clientPath, 'utf8')
  let registration
  const windowStub = {
    __ModuleLoader__: { load: (value) => { registration = value } },
    addEventListener() {},
    removeEventListener() {},
    get innerWidth() { return globalThis.window?.innerWidth ?? 1024 },
    get innerHeight() { return globalThis.window?.innerHeight ?? 768 },
  }
  const documentStub = {
    get body() { return globalThis.document?.body },
    get head() { return globalThis.document?.head ?? { appendChild() {} } },
    get documentElement() { return globalThis.document?.documentElement },
    querySelector(selector) { return globalThis.document?.querySelector(selector) ?? null },
    querySelectorAll(selector) { return globalThis.document?.querySelectorAll(selector) ?? [] },
    createElement(tag) { return globalThis.document?.createElement(tag) ?? { dataset: {}, remove() {} } },
    addEventListener() {},
    removeEventListener() {},
  }
  const factory = new Function('window', 'document', 'setInterval', 'clearInterval', 'module', 'exports', source)
  factory(windowStub, documentStub, () => 0, () => {}, { exports: {} }, {})
  return registration.factory((specifier) => {
    if (specifier === 'react') return React
    if (specifier === 'react/jsx-runtime') return require('react/jsx-runtime')
    if (specifier === 'react-dom') return require('react-dom')
    if (specifier === 'react-dom/client') return require('react-dom/client')
    if (specifier === 'zod') return require('zod')
    if (specifier === '@deepseek-ai/dsh-client-ui-primitives') return primitives
    throw new Error(`未预期的依赖: ${specifier}`)
  })
}

/** 一个可观察快照的替身。 */
function makeStore(initial) {
  let snapshot = initial
  const listeners = new Set()
  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    set(next) {
      snapshot = next
      for (const listener of [...listeners]) listener()
    },
  }
}

/** 与宿主 locale 服务同形的最小替身：词典按语言取，参数会代入 `{name}`。 */
function makeLocale() {
  const dictionaries = new Map()
  const listeners = new Set()
  let active = 'zh'
  let revision = 0
  return {
    register(namespace, dicts) {
      dictionaries.set(namespace, dicts)
      revision += 1
      for (const listener of [...listeners]) listener()
      return () => dictionaries.delete(namespace)
    },
    bind(namespace) {
      return (key, params) => {
        const template = dictionaries.get(namespace)?.[active]?.[key] ?? key
        if (params === undefined) return template
        return template.replace(/\{(\w+)\}/gu, (whole, name) => (name in params ? String(params[name]) : whole))
      }
    },
    getSnapshot: () => ({ active, revision }),
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    setLocale(id) {
      active = id
      revision += 1
      for (const listener of [...listeners]) listener()
    },
  }
}

/** 一行工作区行，形状对齐宿主的 ProjectRow：标题区之后是 hover 才出现的操作区。 */
function workspaceRowHtml(workspaceId, title) {
  return `<div data-row-key="workspace:${workspaceId}" role="treeitem">`
    + `<span class="slot"><svg aria-hidden="true"></svg></span>`
    + `<span class="projectText"><span class="title">${title}</span></span>`
    + `<span class="rowActions"><button type="button">⋯</button></span>`
    + '</div>'
}

const WORKSPACES = {
  items: [
    { workspaceId: 'ws-root', title: '根项目', path: '/proj/root', sessionIds: ['s-root', 's-archived', 's-blank'] },
    { workspaceId: 'ws-child', title: '子项目', path: '/proj/root/child', sessionIds: ['s-child'] },
    { workspaceId: 'ws-gc', title: '孙项目', path: '/proj/root/child/gc', sessionIds: ['s-gc'] },
    // 前缀相同但没有路径分隔符：不是「根项目」的子工作区。
    { workspaceId: 'ws-sibling', title: '兄弟项目', path: '/proj/rootish', sessionIds: ['s-other'] },
  ],
  archivedSessionIds: ['s-archived'],
  pinnedSessionIds: [],
}

const SESSIONS = {
  ids: ['s-root', 's-child', 's-gc', 's-other', 's-blank', 's-archived'],
  byId: {
    's-root': { id: 's-root', title: '根会话', running: false, updatedAt: 500, blank: false },
    's-child': { id: 's-child', title: '子会话', running: true, updatedAt: 400, blank: false },
    's-gc': { id: 's-gc', title: '孙会话', running: false, updatedAt: 300, blank: false },
    's-other': { id: 's-other', title: '其他会话', running: false, updatedAt: 200, blank: false },
    's-blank': { id: 's-blank', title: '', running: false, updatedAt: 0, blank: true },
    's-archived': { id: 's-archived', title: '已归档会话', running: true, updatedAt: 900, blank: false },
  },
  phase: 'ready',
  projectionsBySession: {},
}

const STATUSES = new Map([
  ['s-root', { running: false, completionUnread: true, completionFailed: false }],
  ['s-child', { running: true }],
  ['s-gc', { pendingInteraction: { kind: 'approval' } }],
  ['s-archived', { running: true }],
])

/** 建一个完整的浏览器侧装配：服务替身、可写配置表单和已渲染的侧栏行。 */
async function setup(options = {}) {
  const env = withDom()
  const { document } = env.dom.window
  document.getElementById('sidebar').innerHTML = Object.keys({
    'ws-root': '根项目', 'ws-child': '子项目', 'ws-gc': '孙项目', 'ws-sibling': '兄弟项目',
  }).map((workspaceId) => workspaceRowHtml(workspaceId, {
    'ws-root': '根项目', 'ws-child': '子项目', 'ws-gc': '孙项目', 'ws-sibling': '兄弟项目',
  }[workspaceId])).join('')
  document.body.appendChild(document.createElement('style'))

  const workspaceList = makeStore(WORKSPACES)
  const sessionList = makeStore(SESSIONS)
  const statusTable = makeStore(options.statuses ?? STATUSES)
  const locale = makeLocale()
  const workspaceUi = {
    opened: [],
    openSession(sessionId) { this.opened.push(sessionId) },
  }
  const formState = { enabled: options.enabled ?? true }
  const formListeners = new Set()
  const form = {
    getSnapshot: () => ({
      status: 'ready',
      writable: true,
      revision: 1,
      value: { workspaceStatus: { enabled: { get: () => formState.enabled } } },
    }),
    subscribe(listener) {
      formListeners.add(listener)
      return () => formListeners.delete(listener)
    },
    emit() {
      for (const listener of [...formListeners]) listener()
    },
  }
  const configForms = { get(name) { return name === 'oh-my-dsh' ? form : undefined } }
  const cleanups = []
  const slots = new Map()
  const ctx = {
    effect(factory) {
      const value = factory()
      const cleanup = typeof value === 'function' ? value : () => {}
      cleanups.push(cleanup)
      return cleanup
    },
    locale,
    sessions: sessionList ?? { binding: () => undefined, scope: (sessionId) => ({ sessionId }) },
    workspaces: { list: workspaceList },
    shortcuts: { observeFixedInput: () => () => {} },
    remote: {
      $mount: async () => () => {},
      models: { catalog: async () => ({ ok: true, value: { groups: [] } }) },
    },
    get(name) {
      if (name === 'configForms') return configForms
      if (name === 'shortcuts') return ctx.shortcuts
      if (name === 'conversation') return undefined
      if (name === 'workspaces') return ctx.workspaces
      if (name === 'sessions') return ctx.sessions
      if (name === 'uiSession.sessionStatus') return statusTable
      if (name === 'uiSession') return { sessionStatus: statusTable }
      if (name === 'uiWorkspace') return workspaceUi
      if (name === 'locale') return locale
      return undefined
    },
    slots: {
      inject(slot, callback) { callback(); return () => {} },
      register(entry, component) {
        slots.set(`${entry.name}#${entry.id}`, { entry, component })
        return () => {}
      },
    },
    inject(deps, callback) {
      // mock 不等依赖：回调同步执行；真正的 Cordis 在服务就绪前保持该子插件不激活。
      callback(ctx)
      const done = Promise.resolve()
      done.dispose = async () => {}
      return done
    },
  }
  // 驱动 sync 的会话服务就是 mock ctx 里的那一个 list 快照。
  ctx.sessions = {
    ...ctx.sessions,
    list: sessionList,
  }

  const exports = loadClient(options.primitives ?? {})
  let dispose
  await act(async () => {
    dispose = await exports.apply(ctx)
  })
  await settle()

  const rows = () => [...document.querySelectorAll('[data-row-key^="workspace:"]')]
  const row = (workspaceId) => rows().find(element => element.getAttribute('data-row-key') === `workspace:${workspaceId}`)
  const marker = (workspaceId) => row(workspaceId)?.querySelector('.omd-wsStatus')

  return {
    env,
    document,
    locale,
    formState,
    form,
    workspaceList,
    sessionList,
    statusTable,
    workspaceUi,
    slots,
    row,
    rows,
    marker,
    async change(body) {
      await act(async () => {
        body()
        await Promise.resolve()
      })
      await settle()
    },
    teardown: async () => {
      await act(async () => {
        await dispose()
        // mock 的 effect 清理没有随 ui.dispose 自动跑；真实 Cordis 会替我们调它们。
        for (const cleanup of cleanups.reverse()) await cleanup()
      })
      env.restore()
    },
  }
}

/** 让 MutationObserver、Promise.then 与 React 的调度都跑完。 */
async function settle() {
  await act(async () => {
    for (let index = 0; index < 3; index += 1) {
      await Promise.resolve()
      await new Promise(resolve => setTimeout(resolve, 0))
    }
  })
}

test('工作区状态：按路径把子孙工作区会话聚合到祖先，只画一个优先级最高的点', async () => {
  const fx = await setup()
  try {
    const root = fx.marker('ws-root')
    assert.ok(root !== null, '根工作区应有聚合状态点')
    const button = root.querySelector('button.omd-wsStatusButton')
    assert.equal(button.getAttribute('data-workspace-state'), 'warning', '待处理交互优先于运行中与未读')
    assert.equal(button.querySelector('[data-state]').getAttribute('data-state'), 'warning')
    const aria = button.getAttribute('aria-label')
    assert.match(aria, /等待审批 1/)
    assert.match(aria, /进行中 1/)
    assert.match(aria, /未读 1/)
    assert.match(aria, /含子工作区/)
    assert.match(aria, /点击打开「孙会话」/)
    assert.ok(button.getAttribute('title') !== null, '没有宿主 Tooltip 时用原生 title')
    assert.match(button.getAttribute('title'), /点击打开「孙会话」/)

    // 子工作区只有孙工作区那一份待审批（含子工作区），孙工作区只有自己的。
    assert.equal(fx.marker('ws-child').querySelector('button').getAttribute('data-workspace-state'), 'warning')
    assert.match(fx.marker('ws-child').querySelector('button').getAttribute('aria-label'), /含子工作区/)
    const grandchild = fx.marker('ws-gc').querySelector('button')
    assert.equal(grandchild.getAttribute('data-workspace-state'), 'warning')
    assert.doesNotMatch(grandchild.getAttribute('aria-label'), /含子工作区/)
    assert.match(grandchild.getAttribute('aria-label'), /点击打开「孙会话」/)

    // 前缀相同却没有路径分隔符的兄弟项目不继承；没有活动状态的列表不出状态点。
    assert.equal(fx.marker('ws-sibling'), null, '没有活动状态的工作区不显示点')
    assert.equal(fx.rows().length, 4, '四行工作区行都还在')
    assert.equal(fx.document.querySelectorAll('.omd-wsStatus').length, 3, '三个有状态的工作区各一个点')
    // 已归档会话（还在运行）不参与汇总，否则根项目的「进行中」会变成 2。
    assert.match(fx.marker('ws-root').querySelector('button').getAttribute('aria-label'), /进行中 1 · 未读 1/)
  } finally {
    await fx.teardown()
  }
})

test('工作区状态：点击状态点打开聚合出的会话，不触发展开/折叠工作区行', async () => {
  const fx = await setup()
  try {
    const rowClicks = []
    const targetRow = fx.row('ws-root')
    targetRow.addEventListener('click', () => rowClicks.push('row'))
    const button = fx.marker('ws-root').querySelector('button')
    await fx.change(() => {
      button.dispatchEvent(new fx.env.dom.window.MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    assert.deepEqual(fx.workspaceUi.opened, ['s-gc'], '根工作区最优先的是孙工作区的待审批会话')
    assert.equal(rowClicks.length, 0, '状态点上的点击不冒泡到工作区行')

    // 去掉孙会话的待审批后，根工作区先显示运行中的子会话。
    const withoutPending = new Map(fx.statusTable.getSnapshot())
    withoutPending.set('s-gc', { running: false })
    await fx.change(() => fx.statusTable.set(withoutPending))
    assert.equal(fx.marker('ws-root').querySelector('button').getAttribute('data-workspace-state'), 'ongoing')
    await fx.change(() => fx.marker('ws-root').querySelector('button').click())
    assert.deepEqual(fx.workspaceUi.opened, ['s-gc', 's-child'])

    // 子会话也不跑了，只剩未读完成的根会话；未读完成用 done 绿点。
    const onlyDone = new Map(withoutPending)
    onlyDone.set('s-child', { running: false })
    await fx.change(() => fx.statusTable.set(onlyDone))
    assert.equal(fx.marker('ws-root').querySelector('button').getAttribute('data-workspace-state'), 'done')
    assert.equal(fx.marker('ws-child'), null, '子工作区没有状态后点被拿走')
    assert.equal(fx.marker('ws-gc'), null)
    await fx.change(() => fx.marker('ws-root').querySelector('button').click())
    assert.deepEqual(fx.workspaceUi.opened, ['s-gc', 's-child', 's-root'])
  } finally {
    await fx.teardown()
  }
})

test('工作区状态：失败压过运行中，读屏与悬停文案跟着状态与语言刷新', async () => {
  const fx = await setup()
  try {
    const failed = new Map(fx.statusTable.getSnapshot())
    failed.set('s-root', { running: false, completionUnread: true, completionFailed: true })
    await fx.change(() => fx.statusTable.set(failed))
    assert.equal(fx.marker('ws-root').querySelector('button').getAttribute('data-workspace-state'), 'warning', '根项目里孙会话仍在待审批')
    const button = fx.marker('ws-root').querySelector('button')
    assert.match(button.getAttribute('aria-label'), /运行出错 1/)

    let label = fx.marker('ws-root').querySelector('button').getAttribute('aria-label')
    assert.match(label, /等待审批/)
    await fx.change(() => fx.locale.setLocale('en'))
    label = fx.marker('ws-root').querySelector('button').getAttribute('aria-label')
    assert.match(label, /Waiting for approval 1/)
    assert.match(label, /Run failed 1/)
    assert.match(label, /includes child workspaces/)
    assert.match(label, /Click to open “孙会话”/)

    // 去掉高优先级的两种后，失败（error）压过运行中（ongoing）。
    const onlyRunAndFail = new Map([
      ['s-root', { running: false, completionUnread: true, completionFailed: true }],
      ['s-child', { running: true }],
    ])
    await fx.change(() => fx.statusTable.set(onlyRunAndFail))
    const state = fx.marker('ws-root').querySelector('button').getAttribute('data-workspace-state')
    assert.equal(state, 'error', '失败比运行中更需要用户关注')
  } finally {
    await fx.teardown()
  }
})

test('工作区状态：运行中的子代理按 ongoing 贡献，归档与空白会话不参与', async () => {
  const statuses = new Map([['s-other', {}]])
  const fx = await setup({
    statuses,
  })
  try {
    assert.equal(fx.marker('ws-sibling'), null)
    const withChildAgent = {
      ...SESSIONS,
      byId: {
        ...SESSIONS.byId,
        's-other': { ...SESSIONS.byId['s-other'], running: false },
        'sub-run': { id: 'sub-run', origin: 'subagent', running: true, updatedAt: 10, blank: false },
      },
      projectionsBySession: {
        's-other': { values: { subagentCatalog: [{ id: 'sub-run' }] } },
      },
    }
    await fx.change(() => fx.sessionList.set(withChildAgent))
    const button = fx.marker('ws-sibling').querySelector('button')
    assert.equal(button.getAttribute('data-workspace-state'), 'ongoing')
    assert.match(button.getAttribute('aria-label'), /进行中 1/)
    assert.equal(fx.workspaceUi.opened.length, 0)
    await fx.change(() => button.click())
    assert.deepEqual(fx.workspaceUi.opened, ['s-other'], '有在跑子代理的会话被点击打开')
  } finally {
    await fx.teardown()
  }
})

test('工作区状态：配置关掉立即移除点，再打开就回来；关着时不往 DOM 里补节点', async () => {
  const fx = await setup()
  try {
    assert.equal(fx.document.querySelectorAll('.omd-wsStatus').length, 3)
    await fx.change(() => {
      fx.formState.enabled = false
      fx.form.emit()
    })
    assert.equal(fx.document.querySelectorAll('.omd-wsStatus').length, 0, '关掉后把补的节点全部拿掉')
    assert.equal(fx.document.querySelectorAll('[data-row-key^="workspace:"]').length, 4, '宿主行不受影响')

    // 关着的时候新加一行，也不应该被插入状态点。
    await fx.change(() => {
      const row = fx.document.createElement('div')
      row.setAttribute('data-row-key', 'workspace:ws-late')
      row.innerHTML = '<span class="title">后来的项目</span><span class="rowActions"></span>'
      fx.document.getElementById('sidebar').appendChild(row)
    })
    assert.equal(fx.row('ws-late').querySelector('.omd-wsStatus'), null)
    fx.workspaceList.set({
      ...WORKSPACES,
      items: [...WORKSPACES.items, { workspaceId: 'ws-late', path: '/late', title: '后来的项目', sessionIds: ['s-root'] }],
    })
    await settle()
    assert.equal(fx.row('ws-late').querySelector('.omd-wsStatus'), null, '关闭期间不应显示状态点')

    await fx.change(() => {
      fx.formState.enabled = true
      fx.form.emit()
    })
    assert.equal(fx.document.querySelectorAll('.omd-wsStatus').length, 4, '重新打开后包括后来加的工作区也有点')
  } finally {
    await fx.teardown()
  }
})

test('工作区状态：宿主重建工作区行时重新挂，卸载后清理观察与所有 root', async () => {
  const fx = await setup()
  let tornDown = false
  try {
    const oldRow = fx.row('ws-root')
    await fx.change(() => {
      const replacement = fx.document.createElement('div')
      replacement.setAttribute('data-row-key', 'workspace:ws-root')
      replacement.innerHTML = '<span class="projectText"><span class="title">根项目</span></span><span class="rowActions"></span>'
      oldRow.replaceWith(replacement)
    })
    assert.equal(fx.row('ws-root').querySelectorAll('.omd-wsStatus').length, 1, '重建后的行只有一个点')
    assert.equal(fx.document.querySelectorAll('.omd-wsStatus').length, 3, '其它行的点没受影响')
    assert.equal(fx.marker('ws-root').querySelector('button').getAttribute('data-workspace-state'), 'warning')

    await fx.change(() => {
      // 模拟 React 把整行做 key 级重建：先把行拿走，再放回新行。
      const current = fx.row('ws-child')
      current.remove()
    })
    assert.equal(fx.document.querySelectorAll('.omd-wsStatus').length, 2, '行被宿主拿走时点也跟着没了')
    await fx.change(() => {
      const sidebar = fx.document.getElementById('sidebar')
      sidebar.insertAdjacentHTML('beforeend', workspaceRowHtml('ws-child', '子项目'))
    })
    assert.equal(fx.marker('ws-child')?.querySelector('button')?.getAttribute('data-workspace-state'), 'warning')

    const beforeCount = fx.document.querySelectorAll('.omd-wsStatus').length
    await fx.teardown()
    tornDown = true
    assert.equal(fx.document.querySelectorAll('.omd-wsStatus').length, 0, '卸载时移除自己的节点')
    assert.equal(beforeCount, 3)
    // 卸载后的快照与 DOM 变动不应再把按钮加回来。
    await fx.change(() => fx.statusTable.set(new Map()))
    assert.equal(fx.document.querySelectorAll('.omd-wsStatus').length, 0, '卸载后的订阅与观察都应已断开')
  } finally {
    if (!tornDown) await fx.teardown()
  }
})

test('工作区状态：宿主提供 StateDot 与 Tooltip 时用宿主原件，而不是退化点与 title', async () => {
  const seen = []
  const StateDot = (props) => React.createElement('span', {
    'data-host-dot': props.state,
    'aria-hidden': true,
  })
  const Tooltip = (props) => React.cloneElement(props.children, { 'data-tip': props.label })
  const fx = await setup({ primitives: { StateDot, Tooltip } })
  try {
    const button = fx.marker('ws-root').querySelector('button')
    assert.equal(button.querySelector('[data-host-dot]').getAttribute('data-host-dot'), 'warning', '用宿主 StateDot 画状态')
    assert.equal(button.querySelector('.omd-wsDot'), null, '有宿主原件就不必用退化点')
    assert.equal(button.getAttribute('title'), null, '有宿主 Tooltip 时不再叠一个原生 title')
    const tip = button.getAttribute('data-tip')
    assert.match(tip, /等待审批 1/)
    assert.match(tip, /点击打开「孙会话」/)
    seen.push(fx.marker('ws-child').querySelector('button').getAttribute('data-workspace-state'))
    assert.deepEqual(seen, ['warning'])
  } finally {
    await fx.teardown()
  }
})

test('Windows 的子路径按盘符和目录大小写归并，网络共享使用相同规则', async () => {
  const fx = await setup()
  try {
    for (const path of ['C:\\Work', '\\\\Server\\Share']) {
      const root = { workspaceId: 'ws-root', path, sessionIds: [] }
      const child = { workspaceId: 'ws-child', path: path.toLowerCase() + '/child', sessionIds: ['s-child'] }
      await fx.change(() => fx.workspaceList.set({ items: [root, child] }))
      assert.match(fx.marker('ws-root')?.querySelector('button').title ?? '', /子会话/)
    }
  } finally {
    await fx.teardown()
  }
})
