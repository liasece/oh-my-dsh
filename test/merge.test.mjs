/**
 * 合并层的契约测试：一个包、一次挂载、各功能各自的入口。
 *
 * 这里不重复各功能的细节（那些在各功能自己的用例里），
 * 只守合并本身容易漏掉的东西：
 *   - 模块 id 与 inject 列表覆盖三个功能的需求；
 *   - 各功能各自占的槽位 id、顺序与所属槽位；
 *   - 三个 Remote 方法挂在同一个 `ohMyDsh` 服务上；
 *   - 每份字典都注册了，设置页才会显示成中文；
 *   - 功能开关真的能挡住行为（提示词候选一条）。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { remoteSpec } from '../lib/remote.js'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const require = createRequire(import.meta.url)
const React = require('react')
const { JSDOM } = require('jsdom')

const here = dirname(fileURLToPath(import.meta.url))
const clientPath = join(here, '..', 'client.js')

/** 装上 jsdom 全局，让 React 18 的 createRoot 可用。 */
function withDom() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://localhost/',
    pretendToBeVisual: true,
  })
  const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'MouseEvent', 'Event']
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

/** 执行 client.js，返回它注册的模块说明。 */
function loadClient() {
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
    querySelector(selector) { return globalThis.document?.querySelector(selector) ?? null },
    createElement(tag) { return globalThis.document?.createElement(tag) ?? { dataset: {}, remove() {} } },
    addEventListener() {},
    removeEventListener() {},
  }
  const factory = new Function('window', 'document', 'setInterval', 'clearInterval', 'module', 'exports', source)
  factory(windowStub, documentStub, () => 0, () => {}, { exports: {} }, {})
  assert.ok(registration !== undefined, 'client.js 必须调用模块加载器注册自己')
  return registration.factory((specifier) => {
    if (specifier === 'react') return React
    if (specifier === 'react/jsx-runtime') return require('react/jsx-runtime')
    if (specifier === 'react-dom') return require('react-dom')
    if (specifier === 'react-dom/client') return require('react-dom/client')
    if (specifier === 'zod') return require('zod')
    if (specifier === '@deepseek-ai/dsh-client-ui-primitives') {
      return {
        MenuSurface: React.forwardRef((props, ref) => React.createElement('div', { ...props, ref })),
        IconSettingsOutlineRegular: (props) => React.createElement('svg', { 'data-icon': 'settings', ...props }),
        IconCloseOutlineRegular: (props) => React.createElement('svg', { 'data-icon': 'close', ...props }),
      }
    }
    throw new Error(`未预期的依赖: ${specifier}`)
  })
}

/** 收集一次 apply 的注册面。 */
async function applyClient(exports, { configForms, remote, shortcuts, conversation } = {}) {
  const slots = new Map()
  const dictionaries = new Map()
  const mounted = []
  const ctx = {
    effect: (factory) => {
      const value = factory()
      return typeof value === 'function' ? value : () => {}
    },
    locale: {
      register: (ns, dicts) => {
        dictionaries.set(ns, dicts)
        return () => {}
      },
      bind: (ns) => (key) => dictionaries.get(ns)?.zh?.[key] ?? key,
    },
    // 0.3.0 起 dock 的 inputActions 不再有 focus，组件要通过会话作用域拿输入门面。
    sessions: { binding: () => undefined, scope: (sessionId) => ({ sessionId }) },
    shortcuts: shortcuts ?? { observeFixedInput: () => () => {} },
    remote: {
      $mount: async (spec) => {
        mounted.push(spec)
        return () => {}
      },
      // 0.3.0 起模型目录在 `models` 命名空间。
      models: { catalog: async () => ({ ok: true, value: { groups: [] } }) },
      ...(remote ?? {}),
    },
    get: (name) => (name === 'configForms' ? configForms
      : name === 'shortcuts' ? shortcuts
        : name === 'conversation' ? conversation : undefined),
    slots: {
      inject: (slot, callback) => {
        callback()
        return () => {}
      },
      register: (options, component) => {
        slots.set(`${options.name}#${options.id}`, { options, component })
        return () => {}
      },
    },
    inject: (deps, callback) => {
      callback(ctx)
      const done = Promise.resolve()
      done.dispose = async () => {}
      return done
    },
  }
  await React.act(async () => { await exports.apply(ctx) })
  return { slots, dictionaries, mounted }
}

test('合并后：一个模块、一次挂载、一组 Remote 方法', async () => {
  const exports = loadClient()
  assert.equal(typeof exports.apply, 'function')
  for (const service of ['slots', 'remote', 'shortcuts', 'sessions', 'locale', 'remote.models']) {
    assert.ok(exports.inject.includes(service), `inject 需要 ${service}`)
  }
  assert.ok(!exports.inject.includes('remote.ohMyDsh'), 'remote.ohMyDsh 由 apply 内部挂载后再等，不写在 inject 里')

  const { mounted } = await applyClient(exports)
  assert.equal(mounted.length, 1, '三个功能共用一次 $mount')
  const spec = mounted[0]
  assert.equal(spec.package, 'oh-my-dsh')
  const methods = [
    'ohMyDsh/candidates', 'ohMyDsh/moveWorkspace', 'ohMyDsh/moveWorkspaceFolder',
    'ohMyDsh/moveWorkspaceTree', 'ohMyDsh/previewWorkspaceFolderMove',
    'ohMyDsh/previewWorkspaceTreeMove', 'ohMyDsh/workspaces',
  ]
  assert.deepEqual(Object.keys(spec.methods).sort(), methods)
  const host = remoteSpec(require('zod').z)
  for (const name of methods) {
    assert.equal(spec.methods[name].service, 'ohMyDsh', `${name} 属于同一个服务`)
    assert.deepEqual(spec.methods[name].result.spec.jsonSchema, host.methods[name].result.jsonSchema, name)
    assert.deepEqual(spec.methods[name].parameters.map(p => p.codec.jsonSchema),
      host.methods[name].parameters.map(p => p.codec.jsonSchema), name)
  }
  assert.deepEqual(spec.methods['ohMyDsh/workspaces'].parameters, [], '列出工作区不带参数')
  assert.deepEqual(spec.methods['ohMyDsh/moveWorkspace'].parameters.map(parameter => parameter.wire), ['request'])
  assert.deepEqual(spec.methods['ohMyDsh/previewWorkspaceTreeMove'].parameters.map(parameter => parameter.wire), ['request'])
  assert.deepEqual(spec.methods['ohMyDsh/moveWorkspaceTree'].parameters.map(parameter => parameter.wire), ['request'])
  assert.deepEqual(spec.methods['ohMyDsh/previewWorkspaceFolderMove'].parameters.map(parameter => parameter.wire), ['request'])
  assert.deepEqual(spec.methods['ohMyDsh/moveWorkspaceFolder'].parameters.map(parameter => parameter.wire), ['request'])
})

test('合并后：各功能的槽位都在，设置合成一页', async () => {
  const exports = loadClient()
  const { slots, dictionaries } = await applyClient(exports)

  // 槽位渲染按 order 排，注册先后只是实现细节；这里也按 order 比，比的是用户看到的顺序。
  const dock = [...slots.values()]
    .filter((entry) => entry.options.name === 'conversation.input.dock')
    .sort((left, right) => left.options.order - right.options.order)
  assert.deepEqual(
    dock.map((entry) => entry.options.id),
    ['oh-my-dsh.candidates', 'oh-my-dsh.drag-reference'],
    '候选在上、拖动提示贴着输入框',
  )
  assert.deepEqual(dock.map((entry) => entry.options.order), [30, 50])

  const right = slots.get('conversation.input.right#oh-my-dsh.peak-valley-toggle')
  assert.ok(right !== undefined, '输入框右侧应有峰谷动态开关')

  const pages = [...slots.values()].filter((entry) => entry.options.name === 'settings.section')
  assert.deepEqual(pages.map((entry) => entry.options.id), ['oh-my-dsh'], '所有设置收在唯一一页里')
  assert.deepEqual(pages.map((entry) => entry.options.order), [35])
  assert.equal(pages[0].options.label(), 'OhMyDSH', '导航名就是插件名')

  const icons = [...slots.values()].filter((entry) => entry.options.name === 'settings.section.icon')
  assert.deepEqual(icons.map((entry) => entry.options.id), ['oh-my-dsh'], '唯一一页配唯一一个导航图标')

  const namespaces = [
    'oh-my-dsh.page',
    'oh-my-dsh.peak-valley',
    'oh-my-dsh.candidates',
    'oh-my-dsh.drag-reference',
    'oh-my-dsh.workspace-tree',
  ]
  for (const ns of namespaces) {
    assert.ok(dictionaries.has(ns), `应注册 ${ns} 的字典`)
    assert.ok(Object.keys(dictionaries.get(ns).zh).length > 0)
    assert.ok(Object.keys(dictionaries.get(ns).en).length > 0)
  }
})

/** 一个只回放固定值的配置表单替身。 */
function fakeForm(value, { writable = true } = {}) {
  const writes = []
  return {
    writes,
    getSnapshot: () => ({ status: 'ready', value, writable, revision: 1 }),
    subscribe: () => () => {},
    mutate: async (ops) => {
      writes.push(ops)
      return true
    },
  }
}

/** 挂载一个不渲染 DOM 的组件，返回 act/unmount。 */
async function mount(Component, props) {
  const { dom, restore } = withDom()
  const container = dom.window.document.createElement('div')
  dom.window.document.body.appendChild(container)
  const { createRoot } = require('react-dom/client')
  const root = createRoot(container)
  const act = async (body) => {
    let result
    await React.act(async () => {
      result = body === undefined ? undefined : await body()
    })
    return result
  }
  await act(async () => { root.render(React.createElement(Component, props)) })
  return {
    dom,
    container,
    act,
    update: next => act(() => root.render(React.createElement(Component, next))),
    async unmount() {
      await act(async () => { root.unmount() })
      restore()
    },
  }
}

test('提示词候选：点候选后把焦点交回输入门面', async () => {
  const focused = []
  const form = fakeForm({ candidates: { enabled: { get: () => true }, maxSuggestions: { get: () => 2 }, historyMessages: { get: () => 12 } } })
  const { slots } = await applyClient(loadClient(), {
    configForms: { get: () => form },
    // 0.3.0：焦点动作在 conversation.input.for(actx) 上，不在 dock 的 inputActions 里。
    conversation: { input: { for: (actx) => ({ focus: () => { focused.push(actx.sessionId) } }) } },
    remote: {
      ohMyDsh: {
        candidates: async () => ({ ok: true, value: { suggestions: ['候选一'], reason: 'ok' } }),
      },
    },
  })

  const entry = slots.get('conversation.input.dock#oh-my-dsh.candidates')
  const inserted = []
  const ui = await mount(entry.component, {
    ...entry.options.inject(),
    sessionId: 's1',
    useSession: (selector) => selector({ running: false }),
    useInput: (selector) => selector({ draft: '', phase: 'plain', attachmentIds: [] }),
    inputActions: {
      setDraft() {},
      insertText: (text) => { inserted.push(text); return true },
      captureInsertion: () => ({ start: 0, end: 0, draftRev: 0 }),
      // 旧宿主的 focus 仍在替身里：组件应当优先走输入门面。
      focus() {},
    },
    t: (key) => key,
  })
  await ui.act(async () => { await Promise.resolve() })
  const chip = ui.container.querySelector('.dpc-chip')
  assert.ok(chip !== null, '候选应渲染成按钮')
  await ui.act(async () => {
    chip.dispatchEvent(new ui.dom.window.MouseEvent('click', { bubbles: true }))
  })

  assert.deepEqual(inserted, ['候选一'], '点候选要写进草稿')
  assert.deepEqual(focused, ['s1'], '焦点要交回该会话的输入门面')
  await ui.unmount()
})

test('提示词候选：关掉后不请求，也不渲染', async () => {
  const exports = loadClient()
  for (const enabled of [true, false]) {
    let calls = 0
    const form = fakeForm({ candidates: { enabled: { get: () => enabled }, maxSuggestions: { get: () => 2 }, historyMessages: { get: () => 12 } } })
    const { slots } = await applyClient(exports, {
      configForms: { get: () => form },
      remote: {
        ohMyDsh: {
          candidates: async () => {
            calls += 1
            return { ok: true, value: { suggestions: [], reason: 'disabled' } }
          },
        },
      },
    })

    const entry = slots.get('conversation.input.dock#oh-my-dsh.candidates')
    const ui = await mount(entry.component, {
      ...entry.options.inject(),
      sessionId: 's1',
      useSession: (selector) => selector({ running: false }),
      useInput: (selector) => selector({ draft: '', phase: 'plain', attachmentIds: [] }),
      inputActions: { setDraft() {}, insertText: () => true, captureInsertion: () => undefined, focus() {} },
      t: (key) => key,
    })
    await ui.act(async () => { await Promise.resolve() })

    assert.equal(calls, enabled ? 1 : 0, enabled ? '开着时应请求一次' : '关掉后不该发请求')
    if (!enabled) assert.equal(ui.container.innerHTML, '', '关掉后槽位里不该有内容')

    await ui.unmount()
  }
})

test('挂载失败和重复卸载都释放 Remote，界面清理抛错也不会遗留挂载', async () => {
  const client = loadClient()
  let mounted = 0
  const remote = { $mount: async () => { mounted++; return () => { mounted-- } } }
  await assert.rejects(client.apply({ remote, inject() { throw new Error('inject failed') } }), /inject failed/)
  assert.equal(mounted, 0)
  const cleanup = await client.apply({
    remote,
    inject: () => Object.assign(Promise.resolve(), { dispose() { throw new Error('dispose failed') } }),
  })
  await assert.rejects(cleanup(), /dispose failed/)
  await assert.rejects(cleanup(), /dispose failed/)
  assert.equal(mounted, 0)
})

test('同一槽位切换会话时立即清掉旧候选，返回时按 Host 最新回合读取', async () => {
  let text = 'A 的第一轮'
  const pending = Promise.withResolvers()
  const { slots } = await applyClient(loadClient(), {
    remote: { ohMyDsh: {
      candidates: async ({ sessionId }) => sessionId === 'B'
        ? pending.promise : { ok: true, value: { suggestions: [text] } },
    } },
  })
  const { component } = slots.get('conversation.input.dock#oh-my-dsh.candidates')
  const props = {
    sessionId: 'A', useSession: select => select({}), useInput: select => select({}),
    inputActions: { insertText: () => false, setDraft: () => assert.fail('不能覆盖输入框的新内容') },
  }
  const ui = await mount(component, props)
  try {
    assert.match(ui.container.textContent, /A 的第一轮/)
    await ui.act(() => ui.container.querySelector('.dpc-chip').click())
    await ui.update({ ...props, sessionId: 'B' })
    assert.equal(ui.container.textContent, '')
    text = 'A 的第二轮'
    await ui.update(props)
    await ui.act(() => pending.resolve({ ok: true, value: { suggestions: ['B 的迟到结果'] } }))
    assert.equal(ui.container.querySelector('.dpc-chip').textContent, text)
  } finally {
    await ui.unmount()
  }
})

test('设置只改变可写状态时所有开关能恢复，关闭期间不读取工作区', async () => {
  const listeners = new Set()
  const state = { status: 'loading', writable: false, value: { workspaceMove: { enabled: false } } }
  const form = {
    getSnapshot: () => state,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
    mutate() { throw new Error('写入被拒绝') },
  }
  let calls = 0
  const { slots } = await applyClient(loadClient(), {
    configForms: { get: () => form },
    remote: { ohMyDsh: { workspaces: async () => {
      calls++
      return { ok: true, value: { available: false, workspaces: [] } }
    } } },
  })
  const { component, options } = slots.get('settings.section#oh-my-dsh')
  const ui = await mount(component, options.inject())
  const change = patch => ui.act(() => {
    Object.assign(state, patch)
    for (const listener of [...listeners]) listener()
  })
  try {
    assert.match(ui.container.textContent, /正在读取设置/)
    await change({ status: 'ready' })
    assert.equal(ui.container.querySelectorAll('.omd-blockHead button:disabled').length, 8)
    await change({ writable: true })
    assert.equal(ui.container.querySelectorAll('.omd-blockHead button:disabled').length, 0)
    assert.equal(calls, 0)
    const toggle = ui.container.querySelector('[data-feature="workspaceMove"] button')
    await ui.act(() => toggle.click())
    assert.match(ui.container.textContent, /写入被拒绝/)
    assert.equal(toggle.disabled, false)
    await change({ value: { workspaceMove: { enabled: true } } })
    assert.equal(calls, 1)
    assert.match(ui.container.textContent, /没有提供工作区注册表/)
    assert.doesNotMatch(ui.container.textContent, /还没有登记过工作区/)
  } finally {
    await ui.unmount()
  }
})
