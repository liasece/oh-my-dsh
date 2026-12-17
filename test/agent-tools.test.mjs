/**
 * 0.3.0 按 Agent 工具准入的契约：普通会话可见，子代理 / 托管运行 / plan mode /
 * 功能关闭时不可见，Agent 结束后清理，条件变化时重新计算。
 *
 * 这些用例只碰 `lib/agent-tools.js`，不经过真实宿主；工具本身的业务行为在
 * session-creation、session-messaging、workspace-move 的用例里。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { mountAgentTool, topLevelAgentGate } from '../lib/agent-tools.js'
import { createEventBus, FakeAgentToolRegistry } from './support/agent-tools.mjs'

function makeAgent(id, { origin, parentSession } = {}) {
  const session = { id, header: { id, ...(origin === undefined ? {} : { origin }), ...(parentSession === undefined ? {} : { parentSession }) } }
  return { id, session }
}

function harness() {
  const bus = createEventBus()
  const agents = new Map()
  const services = { plan: undefined, subagents: undefined }
  const registry = { current: undefined }
  const ctx = {
    on: bus.on,
    get: name => (name === 'planMode' ? services.plan : name === 'subagents' ? services.subagents : undefined),
    effect(factory) {
      const disposable = factory()
      return typeof disposable === 'function' ? disposable : () => {}
    },
    agents: {
      get: id => agents.get(id),
      list: () => [...agents.values()],
    },
    tools: {
      include(value) { registry.current = value },
    },
  }
  const add = (agent, announce = true) => {
    agents.set(agent.id, agent)
    if (announce) bus.emit('agent/created', { agent })
    return agent
  }
  return { bus, agents, services, registry, ctx, add }
}

function mount(h, available = topLevelAgentGate(h.ctx), name = 'probe') {
  const tool = { name, output: { schema: {}, render: () => [] }, execute: () => {} }
  const mounted = mountAgentTool(h.ctx, FakeAgentToolRegistry, tool, available)
  h.registry.current = mounted
  return mounted
}

test('普通顶层会话看到工具；子代理、托管实例与 plan mode 看不到', () => {
  const h = harness()
  h.services.plan = { get: () => ({ active: false }) }
  h.services.subagents = { rootOf: agent => agent }
  const existing = h.add(makeAgent('existing'), false)
  const mounted = mount(h)
  // 插件加载前就存在的 Agent 由加载时补一次。
  assert.equal(mounted.get('probe', existing)?.name, 'probe')

  const ordinary = h.add(makeAgent('ordinary'))
  assert.equal(mounted.get('probe', ordinary)?.name, 'probe')

  const child = h.add(makeAgent('child', { origin: 'subagent' }))
  assert.equal(mounted.get('probe', child), undefined)

  const delegated = h.add(makeAgent('delegated', { parentSession: 'lead' }))
  h.services.subagents.rootOf = agent => (agent === delegated ? existing : agent)
  h.bus.emit('settings/document-updated', 'oh-my-dsh')
  assert.equal(mounted.get('probe', delegated), undefined)
  assert.equal(mounted.get('probe', ordinary)?.name, 'probe')
})

test('计划模式落盘后隐藏，退出后恢复；pending 选中也算生效', () => {
  const h = harness()
  h.services.plan = { get: () => ({ active: false }) }
  h.services.subagents = { rootOf: agent => agent }
  const agent = h.add(makeAgent('session-plan'))
  const mounted = mount(h)
  assert.equal(mounted.get('probe', agent)?.name, 'probe')

  h.services.plan.get = () => ({ active: true })
  h.bus.emit('session/event', agent.session, { type: 'plan/mode', data: { active: true } })
  assert.equal(mounted.get('probe', agent), undefined)

  h.services.plan.get = () => ({ active: false, pending: true })
  h.bus.emit('session/event', agent.session, { type: 'plan/mode', data: { active: false } })
  assert.equal(mounted.get('probe', agent), undefined)

  h.services.plan.get = () => ({ active: false })
  h.bus.emit('session/event', agent.session, { type: 'plan/mode', data: { active: false } })
  assert.equal(mounted.get('probe', agent)?.name, 'probe')
})

test('功能开关写设置后重新计算；Agent 结束后清空集合', () => {
  const h = harness()
  h.services.plan = { get: () => ({ active: false }) }
  h.services.subagents = { rootOf: agent => agent }
  const agent = h.add(makeAgent('session-switch'))
  let enabled = true
  const mounted = mount(h, () => enabled)
  assert.equal(mounted.get('probe', agent)?.name, 'probe')

  enabled = false
  h.bus.emit('settings/document-updated', 'oh-my-dsh')
  assert.equal(mounted.get('probe', agent), undefined)

  enabled = true
  h.bus.emit('settings/document-updated', 'other-plugin')
  assert.equal(mounted.get('probe', agent)?.name, 'probe')

  h.bus.emit('agent/disposed', { agent })
  assert.equal(mounted.get('probe', agent), undefined)
  assert.equal(mounted.has(agent), false)
})

test('准入条件抛错时当作不可见，不把异常漏给注册表', () => {
  const h = harness()
  const agent = h.add(makeAgent('session-broken'))
  const mounted = mount(h, () => { throw new Error('plan state unavailable') })
  assert.equal(mounted.get('probe', agent), undefined)
})

test('topLevelAgentGate 把 rootOf 抛错当作托管，plan mode 读不到当作生效', () => {
  const h = harness()
  const agent = makeAgent('session-gate')
  h.services.subagents = {
    rootOf: () => {
      const error = new Error('agent has no active runtime owner')
      error.code = 'UNAUTHORIZED'
      throw error
    },
  }
  h.services.plan = { get: () => ({ active: false }) }
  assert.equal(topLevelAgentGate(h.ctx)(agent), false)

  h.services.subagents.rootOf = () => agent
  assert.equal(topLevelAgentGate(h.ctx)(agent), true)

  h.services.plan.get = () => { throw new Error('plan mode is not ready') }
  assert.equal(topLevelAgentGate(h.ctx)(agent), false)

  h.services.plan.get = () => ({ active: false })
  h.services.subagents = undefined
  assert.equal(topLevelAgentGate(h.ctx)(agent), true)
})
