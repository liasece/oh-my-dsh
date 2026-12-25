/**
 * 拖动引用的契约测试：真实渲染输入框下方的提示组件，按宿主的拖放流程派发事件。
 *
 * 这里守四件事：
 *   - 会话行会变成宿主认识的 `dsh-session:` 引用（固定向量守住线格式）；
 *   - 工作区行给出名字、目录与 ID，芯片按目录引用显示；
 *   - 关掉开关后不再旁听任何拖动；
 *   - 自引用与会话条数上限在插入前就被挡住，并且说明原因；
 *   - 0.3.0 宿主自己的会话拖动落区不会与插件重复插入。
 *
 * 这些用例不模拟整棵 Harness React 树，只按槽位注册契约把 inject 的产物当 props
 * 喂进去；拖放事件用 jsdom 的 MouseEvent 派发，因为客户端只读 `event.target`。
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

const here = dirname(fileURLToPath(import.meta.url))
const clientPath = join(here, '..', 'client.js')

/** 装上 jsdom 全局，让 React 18 的 createRoot 与文档事件可用。 */
function withDom() {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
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

/**
 * 执行 client.js，返回它注册的模块说明。
 *
 * 模块里的 `document` 是加载时传进去的对象，所以这里做一层转发：组件挂载时
 * 用到的监听器要落到当前那棵 jsdom 文档上。
 */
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
    querySelector: (selector) => globalThis.document?.querySelector(selector) ?? null,
    querySelectorAll: (selector) => globalThis.document?.querySelectorAll(selector) ?? [],
    elementsFromPoint: (...args) => globalThis.document?.elementsFromPoint?.(...args) ?? [],
    createElement: (tag) => globalThis.document?.createElement(tag) ?? { dataset: {}, remove() {} },
    addEventListener: (...args) => globalThis.document?.addEventListener(...args),
    removeEventListener: (...args) => globalThis.document?.removeEventListener(...args),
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

/** 一次写死的配置表单：开关值来自测试。 */
function fakeForm(value) {
  return {
    getSnapshot: () => ({ status: 'ready', value, writable: true, revision: 1 }),
    subscribe: () => () => {},
    mutate: async () => true,
  }
}

/**
 * 收集一次 apply 的注册面。
 * @param exports loadClient 的结果。
 * @param options 配置表单、Remote 替身与会话/工作区数据。
 */
async function applyClient(exports, { configForms, remote, data } = {}) {
  const slots = new Map()
  const dictionaries = new Map()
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
    sessions: {
      binding: () => undefined,
      list: { getSnapshot: () => ({ byId: data?.byId ?? {} }) },
      scope: (sessionId) => ({ sessionId }),
    },
    shortcuts: { observeFixedInput: () => () => {} },
    remote: {
      $mount: async () => () => {},
      // 0.3.0 起模型目录在 `models` 命名空间。
      models: { catalog: async () => ({ ok: true, value: { groups: [] } }) },
      ...(remote ?? {}),
    },
    get: (name) => {
      if (name === 'configForms') return configForms
      if (name === 'conversation') return data?.conversation
      if (name === 'workspaces') return data?.workspaces
      return undefined
    },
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
  return { slots, dictionaries }
}

/** 挂载一个组件，返回 act/unmount 与容器。 */
async function mount(Component, props) {
  const container = globalThis.document.createElement('div')
  globalThis.document.body.appendChild(container)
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
    container,
    act,
    async unmount() { await act(async () => { root.unmount() }) },
  }
}

/** 造一份输入框状态：草稿空、阶段 plain、没有引用。 */
const emptyInput = { draft: '', phase: 'plain', attachmentIds: [], occurrences: [] }

/** 输入框动作替身：记录纯度插入与插入点。 */
function fakeActions() {
  const inserts = []
  return {
    inserts,
    captureInsertion: () => ({ start: 4, end: 9, draftRev: 7 }),
    insertText: (text, span) => {
      inserts.push({ text, span })
      return true
    },
    setDraft: () => {},
    focus: () => {},
  }
}

/**
 * 搭一段与宿主一致的 DOM：侧栏的行、会话正文根节点、输入框座位与卡片。
 * @returns 行与卡片，以及按名字取元素的方法。
 */
function buildDom({ rowKey, sessionId }) {
  const document = globalThis.document
  const row = document.createElement('div')
  row.setAttribute('data-row-key', rowKey)
  const label = document.createElement('span')
  label.textContent = '行文字'
  row.appendChild(label)
  document.body.appendChild(row)

  const owner = document.createElement('div')
  owner.setAttribute('data-conversation-session', sessionId)
  // 会话正文：在座位之外，只用来验证「拖到正文上空」这一档提示。
  const body = document.createElement('div')
  body.setAttribute('data-conversation-scroll', '')
  const seat = document.createElement('div')
  seat.setAttribute('data-composer-seat', '')
  const card = document.createElement('div')
  card.setAttribute('data-composer-card', '')
  const input = document.createElement('textarea')
  card.appendChild(input)
  seat.appendChild(card)
  owner.appendChild(body)
  owner.appendChild(seat)
  document.body.appendChild(owner)

  /**
   * 派发一次拖动事件。
   * @param element 事件目标。
   * @param type 事件类型。
   * @param dataTransfer 可选的数据传输对象，`dragend` 用它读 `dropEffect`。
   */
  const fire = (element, type, dataTransfer, init) => {
    const event = new globalThis.window.MouseEvent(type, { bubbles: true, cancelable: true, ...init })
    if (dataTransfer !== undefined) {
      Object.defineProperty(event, 'dataTransfer', { value: dataTransfer, configurable: true })
    }
    element.dispatchEvent(event)
    return event
  }
  return { row, label, body, card, input, fire }
}

/** 一整套替身：会话输入门面、通知、动作与能力开关。 */
function fakeSessionInput() {
  const inserted = []
  const notices = []
  let focused = 0
  return {
    inserted,
    notices,
    get focused() { return focused },
    insertReference: (reference, span) => {
      inserted.push({ reference, span })
      return true
    },
    focus: () => { focused += 1 },
    notify: (level, text) => notices.push({ level, text }),
  }
}

/** 挂上拖动引用的 dock，返回组件、替身与 DOM。 */
/**
 * 伪造宿主写进 `text/plain` 的那份数据。
 * @param key 行标识：会话行是会话 id，工作区行是工作区 id。
 * @param effectAllowed 拖动意图：工作区行是 move，会话行在 0.3.0 可排序时是 copyMove。
 */
function fakeTransfer(key, effectAllowed = 'move') {
  return {
    types: ['text/plain'],
    effectAllowed,
    dropEffect: 'move',
    getData: (type) => (type === 'text/plain' ? key : ''),
  }
}

async function setUp({ enabled = true, sessionId = 's1', input = emptyInput, byId, workspaces, sessionInput, capability = true } = {}) {
  const exports = loadClient()
  const form = fakeForm({ dragReference: { enabled: { get: () => enabled } } })
  const { slots, dictionaries } = await applyClient(exports, {
    configForms: { get: () => form },
    remote: {
      ohMyDsh: {
        candidates: async () => ({ ok: true, value: { suggestions: [], reason: 'disabled' } }),
      },
      // 能力门：DSH 的 `reference` 源在，芯片才有序列化器。
      ...(capability ? { fileReferences: { list: async () => [] }, sessionReferenceResolver: { candidates: async () => [] } } : {}),
    },
    data: {
      byId: byId ?? {
        s1: { id: 's1', displayTitle: '当前会话', blank: false },
        s2: { id: 's2', displayTitle: '会话 A', blank: false },
      },
      conversation: { input: { for: () => sessionInput } },
      workspaces: workspaces ?? { list: { getSnapshot: () => ({ items: [] }) } },
    },
  })
  const entry = slots.get('conversation.input.dock#oh-my-dsh.drag-reference')
  assert.ok(entry !== undefined, '拖动引用应占 dock 槽位')
  assert.equal(entry.options.order, 50, '提示条贴着输入框卡片，排在候选条与历史条下面')
  const actions = fakeActions()
  const ui = await mount(entry.component, {
    ...entry.options.inject(),
    sessionId,
    useInput: (selector) => selector(input),
    inputActions: actions,
  })
  return { ui, actions, dictionaries, entry }
}

test('拖动引用：会话行落在输入框里变成一条会话引用', async () => {
  const dom = withDom()
  try {
    const sessionInput = fakeSessionInput()
    const { ui, dictionaries } = await setUp({ sessionInput })
    const { row, input, fire } = buildDom({ rowKey: 'session:s2', sessionId: 's1' })

    // 拖动期间先出现「松手会得到什么」，提示条在落点范围内才出现。
    await ui.act(async () => { fire(row, 'dragstart') })
    await ui.act(async () => { fire(input, 'dragover') })
    assert.match(ui.container.textContent, /松开即可引用会话「会话 A」/)
    assert.equal(dictionaries.has('oh-my-dsh.drag-reference'), true)

    await ui.act(async () => { fire(input, 'drop') })

    assert.equal(sessionInput.inserted.length, 1, '松手后应插入一条引用')
    assert.deepEqual(sessionInput.inserted[0].reference, {
      source: 'reference',
      ref: '@[会话 A](dsh-session:InMyIg)',
      label: '会话 A',
      appearance: 'session',
      clipboardText: '@[会话 A](dsh-session:InMyIg)',
    })
    // 插入点收成选区末尾的一点：拖动不该替换用户选中的文字。
    assert.deepEqual(sessionInput.inserted[0].span, { start: 9, end: 9, draftRev: 7 })
    assert.equal(sessionInput.focused, 1, '插完把焦点交回输入框')
    assert.deepEqual(sessionInput.notices, [])
    assert.equal(ui.container.textContent, '', '松手后提示条消失')

    await ui.unmount()
  } finally {
    dom.restore()
  }
})

test('拖动引用：会话标签里的方括号与反斜杠按宿主语法转义', async () => {
  const dom = withDom()
  try {
    const sessionInput = fakeSessionInput()
    const { ui } = await setUp({
      sessionInput,
      byId: { s1: { id: 's1', displayTitle: '当前', blank: false }, s2: { id: 's2', displayTitle: 'a]b\\c', blank: false } },
    })
    const { row, input, fire } = buildDom({ rowKey: 'session:s2', sessionId: 's1' })

    await ui.act(async () => { fire(row, 'dragstart') })
    await ui.act(async () => { fire(input, 'drop') })

    assert.equal(sessionInput.inserted[0]?.reference.ref, '@[a\\]b\\\\c](dsh-session:InMyIg)')
    await ui.unmount()
  } finally {
    dom.restore()
  }
})

test('拖动引用：工作区行给出名字、目录与 ID，芯片按目录显示', async () => {
  const dom = withDom()
  try {
    const sessionInput = fakeSessionInput()
    const { ui } = await setUp({
      sessionInput,
      workspaces: {
        list: {
          getSnapshot: () => ({
            items: [
              { workspaceId: 'w1', title: '项目 A', path: '/Users/me/项目 A' },
              { workspaceId: 'w2', title: '打包', path: '/Users/me/build dir' },
            ],
          }),
        },
      },
    })
    const { row, input, fire } = buildDom({ rowKey: 'workspace:w2', sessionId: 's1' })

    await ui.act(async () => { fire(row, 'dragstart') })
    await ui.act(async () => { fire(input, 'dragover') })
    assert.match(ui.container.textContent, /松开即可引用工作区「打包」/)

    await ui.act(async () => { fire(input, 'drop') })

    assert.deepEqual(sessionInput.inserted[0].reference, {
      source: 'reference',
      // 带空格的目录按 `@"…"` 引号形式，后面补名字与 ID：模型既知道去读哪个目录，
      // 也知道这是哪个工作区。
      ref: '@"/Users/me/build dir/" (workspace: 打包, workspaceId: w2)',
      label: '打包/',
      appearance: 'folder',
      // 复制出去的是那条目录引用。
      clipboardText: '@"/Users/me/build dir/"',
    })
    await ui.unmount()
  } finally {
    dom.restore()
  }
})

test('拖动引用：关掉开关后不理会任何拖动', async () => {
  const dom = withDom()
  try {
    const sessionInput = fakeSessionInput()
    const { ui } = await setUp({ enabled: false, sessionInput })
    const { row, input, fire } = buildDom({ rowKey: 'session:s2', sessionId: 's1' })

    await ui.act(async () => { fire(row, 'dragstart') })
    await ui.act(async () => { fire(input, 'dragover') })
    assert.equal(ui.container.textContent, '', '关掉后不该出现提示条')

    await ui.act(async () => { fire(input, 'drop') })
    assert.deepEqual(sessionInput.inserted, [])
    await ui.unmount()
  } finally {
    dom.restore()
  }
})

test('拖动引用：拒绝引用自己，并说明原因', async () => {
  const dom = withDom()
  try {
    const sessionInput = fakeSessionInput()
    const { ui } = await setUp({ sessionInput })
    const { row, input, fire } = buildDom({ rowKey: 'session:s1', sessionId: 's1' })

    await ui.act(async () => { fire(row, 'dragstart') })
    await ui.act(async () => { fire(input, 'dragover') })
    assert.match(ui.container.textContent, /不能把当前会话引用给它自己/)

    await ui.act(async () => { fire(input, 'drop') })
    assert.deepEqual(sessionInput.inserted, [], '自引用不该插进草稿')
    assert.deepEqual(sessionInput.notices, [{ level: 'error', text: '当前会话不能引用自己：模型读不到自己的对话。' }])
    await ui.unmount()
  } finally {
    dom.restore()
  }
})

test('拖动引用：一条消息最多三个会话引用', async () => {
  const dom = withDom()
  try {
    // 三条已有的引用分别是 a、b、c：与要拖进来的 s2 都不同，所以再拖一个就超了。
    const referenced = ['ImEi', 'ImIi', 'ImMi'].map((payload, index) => ({
      occurrenceId: `o${index}`,
      source: 'reference',
      ref: `@[会话 ${index}](dsh-session:${payload})`,
      offset: index * 10,
      length: 10,
      label: `会话 ${index}`,
      appearance: 'session',
      clipboardText: '',
      invalid: false,
    }))
    const sessionInput = fakeSessionInput()
    const { ui } = await setUp({
      sessionInput,
      input: { ...emptyInput, occurrences: referenced },
    })
    const { row, input, fire } = buildDom({ rowKey: 'session:s2', sessionId: 's1' })

    await ui.act(async () => { fire(row, 'dragstart') })
    await ui.act(async () => { fire(input, 'dragover') })
    assert.match(ui.container.textContent, /一条消息最多引用 3 个会话/)

    await ui.act(async () => { fire(input, 'drop') })
    assert.deepEqual(sessionInput.inserted, [], '超过上限不该插进草稿')
    assert.deepEqual(sessionInput.notices, [{ level: 'error', text: '一条消息最多引用 3 个会话，先删掉一条再拖进来。' }])
    await ui.unmount()
  } finally {
    dom.restore()
  }
})

test('拖动引用：已经引用过的会话不再重复计数', async () => {
  const dom = withDom()
  try {
    // 三条已有引用里就有 s2：再拖一次 s2 只多一条同类引用，不越过上限。
    const referenced = [['s2', 'InMyIg'], ['b', 'ImIi'], ['c', 'ImMi']].map(([id, payload], index) => ({
      occurrenceId: `o${index}`,
      source: 'reference',
      ref: `@[${id}](dsh-session:${payload})`,
      offset: index * 10,
      length: 10,
      label: id,
      appearance: 'session',
      clipboardText: '',
      invalid: false,
    }))
    const sessionInput = fakeSessionInput()
    const { ui } = await setUp({
      sessionInput,
      input: { ...emptyInput, occurrences: referenced },
    })
    const { row, input, fire } = buildDom({ rowKey: 'session:s2', sessionId: 's1' })

    await ui.act(async () => { fire(row, 'dragstart') })
    await ui.act(async () => { fire(input, 'drop') })

    assert.equal(sessionInput.inserted.length, 1, '同一个会话可以再拖一次')
    assert.deepEqual(sessionInput.notices, [])
    await ui.unmount()
  } finally {
    dom.restore()
  }
})

/** 把输入框卡片放在一个已知矩形里，好让落区用指针坐标判断归属。 */
function placeCard(card) {
  card.getBoundingClientRect = () => ({
    left: 10, top: 10, right: 210, bottom: 110, width: 200, height: 100, x: 10, y: 10,
    toJSON: () => ({}),
  })
}

/** 造一个宿主的会话拖动落区（0.3.0 的 ui-reference 会把它 portal 到 body）。 */
function hostZone(onDrop) {
  const zone = globalThis.document.createElement('div')
  zone.setAttribute('data-drop-zone', '')
  zone.addEventListener('drop', onDrop)
  globalThis.document.body.appendChild(zone)
  return zone
}

test('拖动引用：宿主的会话落区上由插件插入，只插一条', async () => {
  const dom = withDom()
  try {
    const sessionInput = fakeSessionInput()
    const { ui } = await setUp({ sessionInput })
    const { row, card, fire } = buildDom({ rowKey: 'session:s2', sessionId: 's1' })
    placeCard(card)
    let hostDrops = 0
    const zone = hostZone(() => { hostDrops += 1 })

    await ui.act(async () => { fire(row, 'dragstart') })
    await ui.act(async () => { fire(zone, 'dragover', undefined, { clientX: 50, clientY: 50 }) })
    assert.match(ui.container.textContent, /松开即可引用会话「会话 A」/, '插件自己的提示要出现')

    await ui.act(async () => { fire(zone, 'drop', undefined, { clientX: 50, clientY: 50 }) })
    assert.equal(sessionInput.inserted.length, 1, '插件插一条')
    assert.equal(hostDrops, 0, '宿主的落区不该再收到这次 drop')
    await ui.unmount()
  } finally {
    dom.restore()
  }
})

test('拖动引用：会话引用到顶时，宿主的落区也要被拦下', async () => {
  const dom = withDom()
  try {
    // 三条已有引用分别指向别的会话：再拖 s2 就超过宿主的上限。
    const referenced = ['ImEi', 'ImIi', 'ImMi'].map((payload, index) => ({
      occurrenceId: `o${index}`,
      source: 'reference',
      ref: `@[会话 ${index}](dsh-session:${payload})`,
      offset: index * 10,
      length: 10,
      label: `会话 ${index}`,
      appearance: 'session',
      clipboardText: '',
      invalid: false,
    }))
    const sessionInput = fakeSessionInput()
    const { ui } = await setUp({
      sessionInput,
      input: { ...emptyInput, occurrences: referenced },
    })
    const { row, card, fire } = buildDom({ rowKey: 'session:s2', sessionId: 's1' })
    placeCard(card)
    let hostDrops = 0
    const zone = hostZone(() => { hostDrops += 1 })

    await ui.act(async () => { fire(row, 'dragstart') })
    await ui.act(async () => { fire(zone, 'dragover', undefined, { clientX: 50, clientY: 50 }) })
    assert.match(ui.container.textContent, /一条消息最多引用 3 个会话/)

    await ui.act(async () => { fire(zone, 'drop', undefined, { clientX: 50, clientY: 50 }) })
    assert.equal(hostDrops, 0, '宿主落区不该收到这次 drop')
    assert.deepEqual(sessionInput.inserted, [], '超过上限不该插进草稿')
    assert.deepEqual(sessionInput.notices, [{ level: 'error', text: '一条消息最多引用 3 个会话，先删掉一条再拖进来。' }])
    await ui.unmount()
  } finally {
    dom.restore()
  }
})

test('拖动引用：拿不到输入门面时退化成纯文本', async () => {
  const dom = withDom()
  try {
    const { ui, actions } = await setUp({ sessionInput: undefined })
    const { row, input, fire } = buildDom({ rowKey: 'session:s2', sessionId: 's1' })

    await ui.act(async () => { fire(row, 'dragstart') })
    await ui.act(async () => { fire(input, 'drop') })

    assert.deepEqual(actions.inserts, [{ text: '@[会话 A](dsh-session:InMyIg)', span: { start: 9, end: 9, draftRev: 7 } }])
    await ui.unmount()
  } finally {
    dom.restore()
  }
})

test('拖动引用：别的会话的输入框不接受落点', async () => {
  const dom = withDom()
  try {
    const sessionInput = fakeSessionInput()
    const { ui } = await setUp({ sessionInput })
    const { row, input, fire } = buildDom({ rowKey: 'session:s2', sessionId: 'other' })

    await ui.act(async () => { fire(row, 'dragstart') })
    await ui.act(async () => { fire(input, 'dragover') })
    assert.equal(ui.container.textContent, '', '不属于本会话的卡片不该出现提示')
    await ui.act(async () => { fire(input, 'drop') })
    assert.deepEqual(sessionInput.inserted, [])
    await ui.unmount()
  } finally {
    dom.restore()
  }
})

test('拖动引用：落在会话正文上空时只说明该往哪里放', async () => {
  const dom = withDom()
  try {
    const sessionInput = fakeSessionInput()
    const { ui } = await setUp({ sessionInput })
    const { row, body, fire } = buildDom({ rowKey: 'session:s2', sessionId: 's1' })

    await ui.act(async () => { fire(row, 'dragstart') })
    await ui.act(async () => { fire(body, 'dragover') })
    assert.match(ui.container.textContent, /把「会话 A」放到输入框里就能引用/)

    // 正文不是落点：在这里松手不该插入任何东西。
    await ui.act(async () => { fire(body, 'drop') })
    assert.deepEqual(sessionInput.inserted, [])
    await ui.unmount()
  } finally {
    dom.restore()
  }
})

test('拖动引用：drop 没送到时由 dragend 补插一次', async () => {
  const dom = withDom()
  try {
    const sessionInput = fakeSessionInput()
    const { ui } = await setUp({ sessionInput })
    const { row, input, fire } = buildDom({ rowKey: 'session:s2', sessionId: 's1' })

    await ui.act(async () => { fire(row, 'dragstart') })
    // 停在卡片上，但宿主的排序逻辑没把 drop 交过来。
    await ui.act(async () => { fire(input, 'dragover') })
    await ui.act(async () => { fire(row, 'dragend', { dropEffect: 'move' }) })

    assert.equal(sessionInput.inserted.length, 1, '松开的位置确实是卡片，就该插入')
    assert.equal(sessionInput.inserted[0].reference.ref, '@[会话 A](dsh-session:InMyIg)')
    assert.equal(ui.container.textContent, '', '松手后提示条消失')
    await ui.unmount()
  } finally {
    dom.restore()
  }
})

test('拖动引用：按 Esc 取消拖动时不插入', async () => {
  const dom = withDom()
  try {
    const sessionInput = fakeSessionInput()
    const { ui } = await setUp({ sessionInput })
    const { row, input, fire } = buildDom({ rowKey: 'session:s2', sessionId: 's1' })

    await ui.act(async () => { fire(row, 'dragstart') })
    await ui.act(async () => { fire(input, 'dragover') })
    // 取消拖动时 dropEffect 是 none。
    await ui.act(async () => { fire(row, 'dragend', { dropEffect: 'none' }) })

    assert.deepEqual(sessionInput.inserted, [], '取消不该插入')
    await ui.unmount()
  } finally {
    dom.restore()
  }
})

test('拖动引用：一次落点不会插两次', async () => {
  const dom = withDom()
  try {
    const sessionInput = fakeSessionInput()
    const { ui } = await setUp({ sessionInput })
    const { row, input, fire } = buildDom({ rowKey: 'session:s2', sessionId: 's1' })

    await ui.act(async () => { fire(row, 'dragstart') })
    await ui.act(async () => { fire(input, 'dragover') })
    await ui.act(async () => { fire(input, 'drop') })
    // drop 之后宿主的 dragend 还会来一次，兜底不能重复插入。
    await ui.act(async () => { fire(row, 'dragend', { dropEffect: 'move' }) })

    assert.equal(sessionInput.inserted.length, 1)
    await ui.unmount()
  } finally {
    dom.restore()
  }
})

test('拖动引用：宿主没有引用服务时说明原因，而不是一声不响', async () => {
  const dom = withDom()
  try {
    const sessionInput = fakeSessionInput()
    const { ui } = await setUp({ sessionInput, capability: false })
    const { row, input, fire } = buildDom({ rowKey: 'session:s2', sessionId: 's1' })

    await ui.act(async () => { fire(row, 'dragstart') })
    await ui.act(async () => { fire(input, 'dragover') })
    assert.match(ui.container.textContent, /这一版没有引用服务/)

    await ui.act(async () => { fire(input, 'drop') })
    assert.deepEqual(sessionInput.inserted, [], '没有序列化器就不该插入')
    assert.equal(sessionInput.notices.length, 1)
    assert.equal(sessionInput.notices[0].level, 'error')
    assert.match(sessionInput.notices[0].text, /宿主没有注册引用源/)
    await ui.unmount()
  } finally {
    dom.restore()
  }
})

test('拖动引用：行对应的记录已经不在列表里时说明原因', async () => {
  const dom = withDom()
  try {
    const sessionInput = fakeSessionInput()
    // 拖动行用的 id 不在会话快照里：可能刚被归档或删除。
    const { ui } = await setUp({ sessionInput })
    const { row, input, fire } = buildDom({ rowKey: 'session:gone', sessionId: 's1' })

    await ui.act(async () => { fire(row, 'dragstart') })
    await ui.act(async () => { fire(input, 'dragover') })
    assert.match(ui.container.textContent, /这一行现在取不到内容/)

    await ui.act(async () => { fire(input, 'drop') })
    assert.deepEqual(sessionInput.inserted, [])
    assert.match(sessionInput.notices[0].text, /已经不在列表里/)
    await ui.unmount()
  } finally {
    dom.restore()
  }
})

test('拖动引用：没赶上 dragstart 也能靠落点上的数据认出这一行', async () => {
  const dom = withDom()
  try {
    const sessionInput = fakeSessionInput()
    const { ui } = await setUp({ sessionInput })
    const { input, fire } = buildDom({ rowKey: 'session:s2', sessionId: 's1' })

    // 一条 dragstart 都不发：宿主写进 text/plain 的裸会话 id 就够认出这一行。
    await ui.act(async () => { fire(input, 'drop', fakeTransfer('s2')) })

    assert.equal(sessionInput.inserted.length, 1)
    assert.equal(sessionInput.inserted[0].reference.ref, '@[会话 A](dsh-session:InMyIg)')
    await ui.unmount()
  } finally {
    dom.restore()
  }
})

test('拖动引用：裸的工作区 id 落下来变成工作区引用', async () => {
  const dom = withDom()
  try {
    const sessionInput = fakeSessionInput()
    const { ui } = await setUp({
      sessionInput,
      workspaces: {
        list: {
          getSnapshot: () => ({
            items: [{ workspaceId: 'w2', title: '打包', path: '/Users/me/build dir' }],
          }),
        },
      },
    })
    const { input, fire } = buildDom({ rowKey: 'workspace:w2', sessionId: 's1' })

    await ui.act(async () => { fire(input, 'drop', fakeTransfer('w2')) })

    assert.equal(sessionInput.inserted.length, 1)
    assert.equal(
      sessionInput.inserted[0].reference.ref,
      '@"/Users/me/build dir/" (workspace: 打包, workspaceId: w2)',
    )
    await ui.unmount()
  } finally {
    dom.restore()
  }
})

test('拖动引用：认不出这一行时只给通用提示，不猜内容', async () => {
  const dom = withDom()
  try {
    const sessionInput = fakeSessionInput()
    const { ui } = await setUp({ sessionInput })
    const { input, fire } = buildDom({ rowKey: 'empty', sessionId: 's1' })

    // 从侧栏拖过来，但 trick 不出来是哪一条记录（空状态行之类）。
    const over = await ui.act(async () => { return fire(input, 'dragover', fakeTransfer('unknown')) })
    assert.equal(over.defaultPrevented, true, '卡片仍然是落点')

    await ui.act(async () => { fire(input, 'drop', fakeTransfer('unknown')) })
    assert.deepEqual(sessionInput.inserted, [], '认不出就不插')
    assert.deepEqual(sessionInput.notices, [], '不插也不报错')
    await ui.unmount()
  } finally {
    dom.restore()
  }
})

test('拖动引用：拖动选中文字之类的复制拖动不当成行', async () => {
  const dom = withDom()
  try {
    const sessionInput = fakeSessionInput()
    const { ui } = await setUp({ sessionInput })
    const { input, fire } = buildDom({ rowKey: 'session:s2', sessionId: 's1' })

    const over = await ui.act(async () => { return fire(input, 'dragover', fakeTransfer('s2', 'copy')) })
    assert.equal(over.defaultPrevented, false, '不是行的那次拖动不该被接管')
    assert.equal(ui.container.textContent, '', '也不该出现提示条')
    await ui.unmount()
  } finally {
    dom.restore()
  }
})

test('拖动引用：0.3.0 的输入门面走 canInsertReferences → focus → addReferences', async () => {
  const dom = withDom()
  try {
    const calls = []
    const inserted = []
    const sessionInput = {
      canInsertReferences() { calls.push('canInsertReferences'); return true },
      focus() { calls.push('focus') },
      addReferences(references) { calls.push('addReferences'); inserted.push(...references); return true },
      insertReference() { calls.push('legacy insertReference'); return true },
      notify(level, text) { calls.push('notify') },
    }
    const { ui } = await setUp({ sessionInput })
    const { row, input, fire } = buildDom({ rowKey: 'session:s2', sessionId: 's1' })

    await ui.act(async () => { fire(row, 'dragstart') })
    await ui.act(async () => { fire(input, 'drop') })

    assert.deepEqual(calls, ['canInsertReferences', 'focus', 'addReferences'])
    assert.deepEqual(inserted, [{
      source: 'reference',
      ref: '@[会话 A](dsh-session:InMyIg)',
      label: '会话 A',
      appearance: 'session',
      clipboardText: '@[会话 A](dsh-session:InMyIg)',
    }])
    await ui.unmount()
  } finally {
    dom.restore()
  }
})

test('拖动引用：只写 application/x-dsh-session 的会话行也认得', async () => {
  const dom = withDom()
  try {
    const sessionInput = fakeSessionInput()
    const { ui } = await setUp({ sessionInput })
    const { input, fire } = buildDom({ rowKey: 'session:s2', sessionId: 's1' })
    const transfer = {
      types: ['application/x-dsh-session'],
      effectAllowed: 'copy',
      dropEffect: 'move',
      getData: (type) => (type === 'application/x-dsh-session' ? 's2' : ''),
    }

    await ui.act(async () => { fire(input, 'drop', transfer) })

    assert.equal(sessionInput.inserted.length, 1, '没有 text/plain 也要能从会话 MIME 认出 id')
    assert.equal(sessionInput.inserted[0].reference.label, '会话 A')
    await ui.unmount()
  } finally {
    dom.restore()
  }
})

test('拖动引用：宿主落区下按 elementsFromPoint 的顶层元素认本会话卡片', async () => {
  const dom = withDom()
  try {
    const sessionInput = fakeSessionInput()
    const { ui } = await setUp({ sessionInput })
    const { row, card, input, fire } = buildDom({ rowKey: 'session:s2', sessionId: 's1' })
    input.setAttribute('data-composer-input', '')
    input.setAttribute('contenteditable', 'true')
    let hostDrops = 0
    const zone = hostZone(() => { hostDrops += 1 })
    dom.dom.window.document.elementsFromPoint = () => [zone, input]

    await ui.act(async () => { fire(row, 'dragstart') })
    await ui.act(async () => { fire(zone, 'dragover', undefined, { clientX: 50, clientY: 50 }) })
    assert.match(ui.container.textContent, /松开即可引用会话「会话 A」/)
    await ui.act(async () => { fire(zone, 'drop', undefined, { clientX: 50, clientY: 50 }) })

    assert.equal(sessionInput.inserted.length, 1)
    assert.equal(hostDrops, 0, '认出来源后要截住宿主落区')
    await ui.unmount()
  } finally {
    dom.restore()
  }
})

test('松手时拒绝已移除的会话，普通复制的文本即使和会话 ID 相等也不转成引用', async () => {
  const dom = withDom()
  try {
    const byId = { s2: { id: 's2', displayTitle: '已有会话' } }
    const sessionInput = fakeSessionInput()
    const { ui } = await setUp({ sessionInput, byId })
    const { row, input, fire } = buildDom({ rowKey: 'session:s2', sessionId: 's1' })
    await ui.act(() => {
      assert.equal(fire(input, 'drop', fakeTransfer('s2', 'copy')).defaultPrevented, false)
      fire(row, 'dragstart')
      fire(input, 'dragover')
      delete byId.s2
      fire(input, 'drop')
    })
    assert.deepEqual(sessionInput.inserted, [])
    assert.match(sessionInput.notices[0].text, /已经不在列表里/)
    await ui.unmount()
  } finally {
    dom.restore()
  }
})
