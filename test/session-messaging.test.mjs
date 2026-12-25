/**
 * `message_session` 的宿主行为：目标解析、本轮授权、投递与回复通道、中继上限。
 *
 * 替身只实现工具真正用到的那几个服务，边界条件（归档、子代理会话、等待恢复
 * 期间取消或归档）用开关模拟；这些用例不碰真实 DSH 的会话日志。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { z } from 'zod'
import { Config } from '../lib/session-messaging/index.js'
import { registerMessageSession } from '../lib/session-messaging/tool.js'
import { createEventBus, FakeAgentToolRegistry } from './support/agent-tools.mjs'

function makeSession(id, { title, origin } = {}) {
  const session = {
    id,
    header: { id, cwd: '/tmp/project', ...(origin === undefined ? {} : { origin }) },
    events: [],
    append(type, data, extras) {
      this.events.push({ type, data, ...extras })
    },
  }
  return session
}

function makeAgent(session, route = { provider: 'example', model: 'current' }) {
  const agent = {
    id: session.id,
    session,
    model: { current: () => route },
    inbox: [],
    // 分开记两条投递通道：`followup` 落 next-turn（等回合结束），`steer` 落
    // next-step（下一个 step 边界就消费）。断言只看 `inbox` 会让两种语义混在一起。
    steered: [],
    followedUp: [],
    followup(message) { this.followedUp.push(message); this.inbox.push(message) },
    steer(message) { this.steered.push(message); this.inbox.push(message) },
  }
  return agent
}

async function harness(t) {
  const bus = createEventBus()
  const disposers = []
  const env = {
    enabled: true,
    plan: false,
    live: new Map(),
    titles: new Map(),
    archived: [],
    resolvable: new Map(),
    busy: new Set(),
    missing: new Set(),
    resolveGate: undefined,
    resolveCalls: [],
    step: 1,
    turnCount: 0,
    tool: undefined,
    visible: undefined,
    unload() { while (disposers.length) disposers.pop()() },
  }
  const ctx = {
    on: bus.on,
    effect(factory) {
      const disposable = factory()
      if (typeof disposable === 'function') disposers.push(disposable)
      return typeof disposable === 'function' ? disposable : () => {}
    },
    get: key => (key === 'planMode' ? { get: () => ({ active: env.plan }) } : key === 'subagents' ? { rootOf: agent => agent } : undefined),
    agents: {
      get: id => env.live.get(id),
      list: () => [...env.live.values()],
      turnBoundaryOf: () => ({ lastStepStartSeq: env.step, lastTurn: env.turnCount }),
    },
    tools: {
      include(registry) { env.registry = registry },
    },
    sessionProjections: {
      async register(unit) {
        return { stateOf: session => session.events.reduce(unit.apply, unit.init(session.header)) }
      },
    },
    sessionQuery: {
      async listSessions() {
        return [...env.live.values()].map(agent => ({ header: agent.session.header, live: true, persisted: true }))
      },
      async readTitleSnapshots(ids) {
        return ids.map((id) => {
          const title = env.titles.get(id)
          return {
            sessionId: id,
            status: 'fulfilled',
            value: { session: env.live.get(id)?.session.header ?? { id }, ...(title === undefined ? {} : { title: { title } }) },
          }
        })
      },
    },
    sessionController: {
      async resolveAgent(id) {
        env.resolveCalls.push(id)
        if (env.resolveGate !== undefined) await env.resolveGate
        if (env.busy.has(id)) return { error: { code: 'session/agent-busy', message: `session "${id}" is owned by subagent routing` } }
        if (env.missing.has(id)) return { error: { code: 'session/not-found', message: `session "${id}" does not exist` } }
        const agent = env.live.get(id) ?? env.resolvable.get(id)
        return agent === undefined ? { error: { code: 'session/not-found', message: `session "${id}" does not exist` } } : { agent }
      },
    },
    workspaceRegistry: { get archivedSessionIds() { return env.archived } },
  }
  let messageSeq = 0
  await registerMessageSession(ctx, { enabled: { get: () => env.enabled } }, {
    z,
    defineTool: spec => spec,
    AgentToolRegistry: FakeAgentToolRegistry,
    createUserMessage: value => ({ id: `message-${++messageSeq}`, role: 'user', ...value }),
  })
  env.tool = env.registry.tools.get('message_session')
  assert.equal(env.tool.name, 'message_session')
  env.visible = agent => env.registry.get('message_session', agent) !== undefined
  env.refresh = () => bus.emit('settings/document-updated', 'oh-my-dsh')
  env.setEnabled = value => { env.enabled = value; env.refresh() }
  env.setPlan = value => {
    env.plan = value
    bus.emit('session/event', env.parent.session, { type: 'plan/mode', data: { active: value } })
  }

  const add = (id, meta) => {
    const agent = makeAgent(makeSession(id, meta))
    env.live.set(id, agent)
    bus.emit('agent/created', { agent })
    return agent
  }
  env.add = add
  env.parent = add('session-parent', {})
  env.target = add('session-target', {})
  env.titles.set(env.target.id, '文档审阅')
  env.titles.set(env.parent.id, '主会话')
  env.add('session-other', {})
  env.titles.set('session-other', '另一个会话')

  env.turn = (speaker = env.parent, source = { kind: 'user' }) => {
    env.turnCount++
    speaker.session.append('turn/start', {})
    speaker.session.append('user/message', { source }, { surfaceOp: 'append' })
  }
  env.call = (args, { speaker = env.parent, callId = 'call-1', signal = new AbortController().signal } = {}) =>
    env.tool.execute(args, { agent: speaker, callId, signal })
  env.turn()
  return env
}

test('用户回合可以把消息投给另一个独立会话，正文带发送方身份和回复方式', async t => {
  const h = await harness(t)
  assert.equal(Config({}).enabled.get(), true)
  const result = await h.call({ session: '文档审阅', message: '检查 README 的安装步骤' })
  assert.deepEqual(result, { sessionId: 'session-target', title: '文档审阅', messageId: 'message-1' })
  assert.deepEqual(h.resolveCalls, ['session-target'])
  const [message] = h.target.inbox
  assert.equal(message.role, 'user')
  assert.deepEqual(message.source, { kind: 'agent-message', form: 'relay', senderSessionId: 'session-parent' })
  assert.deepEqual(message.content, [
    { type: 'text', text: 'Session session-parent sent a message: ' },
    { type: 'text', text: '检查 README 的安装步骤' },
  ])
})

test('消息走 steer 立即进 next-step 队列，不挂在 next-turn 等回合结束', async t => {
  const h = await harness(t)
  await h.call({ session: 'session-target', message: '对方正卡在 wait_agent' })
  assert.equal(h.target.steered.length, 1)
  assert.equal(h.target.followedUp.length, 0, 'followup 只在回合边界投递，协作延迟太大')
  assert.equal(h.target.steered[0].source.form, 'relay')
})

test('正文保留缩进与换行，空白同样计入字节上限', async t => {
  const h = await harness(t)
  const message = '    print("hi")\n'
  await h.call({ session: h.target.id, message })
  assert.equal(h.target.inbox[0].content[1].text, message)
  await assert.rejects(h.call({ session: h.target.id, message: ' '.repeat(65536) + 'a' }, { callId: 'long' }), /too long/)
})

test('同一步重放同一调用只投一次，新一步可以再发', async t => {
  const h = await harness(t)
  const args = { session: 'session-target', message: '第一条' }
  const [first, replay] = await Promise.all([h.call(args), h.call(args)])
  assert.deepEqual(first, replay)
  assert.equal(h.target.inbox.length, 1)
  assert.equal(h.resolveCalls.length, 1)
  h.step++
  await h.call({ ...args, message: '第二条' }, { callId: 'call-2' })
  assert.equal(h.target.inbox.length, 2)
})

test('只有用户本人发起的回合能主动发；访客、计划模式、子代理会话与关掉的开关都不行', async t => {
  const h = await harness(t)
  assert.equal(h.visible(h.parent), true)
  h.setEnabled(false)
  assert.equal(h.visible(h.parent), false)
  await assert.rejects(h.call({ session: 'session-target', message: 'x' }), /unavailable/)
  h.setEnabled(true)
  assert.equal(h.visible(h.parent), true)
  h.setPlan(true)
  assert.equal(h.visible(h.parent), false)
  await assert.rejects(h.call({ session: 'session-target', message: 'x' }), /unavailable/)
  h.setPlan(false)
  assert.equal(h.visible(h.parent), true)
  for (const source of [{ kind: 'user', principal: { kind: 'guest' } }, { kind: 'agent-message' }, { kind: 'schedule' }]) {
    h.turn(h.parent, source)
    await assert.rejects(h.call({ session: 'session-target', message: 'x' }), /requires a request/)
  }
  h.parent.session.header.origin = 'subagent'
  h.refresh()
  assert.equal(h.visible(h.parent), false)
  assert.equal(h.target.inbox.length, 0)
})

test('收到 relay 的回合只能回复发送方，不能发给第三方', async t => {
  const h = await harness(t)
  await h.call({ session: '文档审阅', message: '第一条任务' })
  h.step++
  h.turn(h.target, { kind: 'agent-message', senderSessionId: 'session-parent' })
  const reply = await h.call({ session: 'session-parent', message: '收到，正在处理' }, { speaker: h.target })
  assert.deepEqual(reply, { sessionId: 'session-parent', title: '主会话', messageId: 'message-2' })
  assert.equal(h.parent.inbox.length, 1)
  assert.equal(h.parent.inbox[0].source.senderSessionId, 'session-target')

  h.step++
  h.turn(h.target, { kind: 'agent-message', senderSessionId: 'session-parent' })
  await assert.rejects(
    h.call({ session: 'session-other', message: '绕开回复通道' }, { speaker: h.target }),
    /only reply to the conversation that messaged you/,
  )
})

test('用户再发言后重新获得主动发送权', async t => {
  const h = await harness(t)
  await h.call({ session: 'session-target', message: 'ping' })
  h.step++
  h.turn(h.target, { kind: 'agent-message', senderSessionId: 'session-parent' })
  await h.call({ session: 'session-parent', message: 'pong' }, { speaker: h.target })
  h.step++
  h.turn(h.target)
  const result = await h.call({ session: 'session-other', message: '用户让我找另一个会话' }, { speaker: h.target })
  assert.equal(result.sessionId, 'session-other')
})

test('正在跑的回合只可回复最后一个中继发送方，访客不能借中继发送消息', async t => {
  const h = await harness(t)
  const append = source => h.parent.session.append('user/message', { source }, { surfaceOp: 'append' })
  const relay = senderSessionId => append({ kind: 'agent-message', form: 'relay', senderSessionId })
  relay(h.target.id)
  relay('session-other')
  await assert.rejects(h.call({ session: h.target.id, message: '旧发送方' }), /only reply/)
  await h.call({ session: 'session-other', message: '新发送方' }, { callId: 'reply' })
  h.turn(h.parent, { kind: 'user', principal: { kind: 'guest' } })
  relay(h.target.id)
  await assert.rejects(h.call({ session: h.target.id, message: '访客回合' }, { callId: 'guest' }), /requires a request/)
  assert.equal(h.target.inbox.length, 0)
})

test('中继链到上限后拒绝继续，要求用户接手', async t => {
  const h = await harness(t)
  const parent = h.parent
  const target = h.target
  // 第一跳由用户发起，之后交替回复：第 2..8 跳各成功一次，第 9 跳被拒。
  await h.call({ session: target.id, message: 'hop 1' })
  let speaker = target
  let receiver = parent
  for (let hop = 2; hop <= 9; hop++) {
    h.step++
    h.turn(speaker, { kind: 'agent-message', senderSessionId: receiver.id })
    const call = h.call({ session: receiver.id, message: `hop ${hop}` }, { speaker })
    if (hop <= 8) await call
    else await assert.rejects(call, /relay chain already ran 8 hops/)
    ;[speaker, receiver] = [receiver, speaker]
  }
  assert.equal(parent.inbox.length, 4)
  assert.equal(target.inbox.length, 4)
})

test('目标解析：ID、标题、歧义、找不到、自己、归档与子代理会话', async t => {
  const h = await harness(t)
  assert.equal((await h.call({ session: 'session-other', message: 'a' })).title, '另一个会话')

  const twin = h.add('session-twin', {})
  h.titles.set(twin.id, '文档审阅')
  h.step++
  await assert.rejects(h.call({ session: '文档审阅', message: 'b' }), /Several conversations are titled "文档审阅"/)

  h.step++
  await assert.rejects(h.call({ session: '不存在的会话', message: 'c' }, { callId: 'c1' }), /No conversation matches "不存在的会话"/)
  await assert.rejects(h.call({ session: 'session-00000000', message: 'c' }, { callId: 'c2' }), /No conversation has the session ID/)
  await assert.rejects(h.call({ session: 'session-parent', message: 'c' }, { callId: 'c3' }), /cannot message itself/)
  await assert.rejects(h.call({ session: '主会话', message: 'c' }, { callId: 'c4' }), /cannot message itself/)

  h.archived.push('session-other')
  h.step++
  await assert.rejects(h.call({ session: 'session-other', message: 'd' }), /is archived/)

  const child = h.add('session-child', { origin: 'subagent' })
  h.step++
  await assert.rejects(h.call({ session: child.id, message: 'e' }), /is a subagent session/)
  h.busy.add(twin.id)
  h.step++
  await assert.rejects(h.call({ session: twin.id, message: 'f' }), /is a subagent session/)
  const gone = h.add('session-gone-0001', {})
  h.missing.add(gone.id)
  h.step++
  await assert.rejects(h.call({ session: gone.id, message: 'g' }), /Could not open conversation/)
})

test('冷恢复失败不占已投递条数，五次并发投递仍只有四次能进收件箱', async t => {
  const h = await harness(t)
  h.missing.add(h.target.id)
  await assert.rejects(h.call({ session: h.target.id, message: '失败' }), /Could not open/)
  h.missing.clear()
  const results = await Promise.allSettled(Array.from({ length: 5 }, (_, i) =>
    h.call({ session: h.target.id, message: '重试' }, { callId: 'retry-' + i })))
  assert.equal(h.target.inbox.length, 4)
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 4)
  assert.match(results.find(result => result.status === 'rejected').reason.message, /already sent 4/)
})

test('等待冷恢复时开关、工具生命周期、调用方与本轮授权变化都会阻止旧请求', async t => {
  for (const revoke of [
    h => h.setEnabled(false),
    h => h.unload(),
    h => h.setPlan(true),
    h => h.live.delete(h.parent.id),
    h => h.turn(),
    h => h.parent.session.append('user/message', {
      source: { kind: 'agent-message', form: 'relay', senderSessionId: 'session-other' },
    }, { surfaceOp: 'append' }),
  ]) {
    const h = await harness(t)
    const { promise, resolve } = Promise.withResolvers()
    h.resolveGate = promise
    const pending = h.call({ session: h.target.id, message: '失效任务' })
    await new Promise(done => setImmediate(done))
    assert.equal(h.resolveCalls.length, 1)
    revoke(h)
    resolve()
    await assert.rejects(pending, /unavailable|changed/)
    assert.equal(h.target.inbox.length, 0)
  }
})

test('一个回合里的投递次数有上限，下一回合重新计数', async t => {
  const h = await harness(t)
  for (let i = 0; i < 4; i++) {
    await h.call({ session: 'session-target', message: `第 ${i} 条` }, { callId: `c${i}` })
  }
  await assert.rejects(
    h.call({ session: 'session-target', message: '第 5 条' }, { callId: 'c5' }),
    /already sent 4 messages/,
  )
  h.step++
  h.turn()
  await h.call({ session: 'session-target', message: '新回合可以继续' }, { callId: 'c6' })
  assert.equal(h.target.inbox.length, 5)
})

test('空消息、超长消息与取消的调用不会投递', async t => {
  const h = await harness(t)
  await assert.rejects(h.call({ session: 'session-target', message: '  \n ' }), /must contain text/)
  const tooLong = 'x'.repeat(64 * 1024 + 1)
  await assert.rejects(h.call({ session: 'session-target', message: tooLong }), /too long/)
  await assert.rejects(
    h.call({ session: 'session-target', message: 'hello' }, { signal: AbortSignal.abort(new Error('stopped')) }),
    /stopped/,
  )
  assert.equal(h.target.inbox.length, 0)
})

test('等待冷会话恢复时被取消：立即停手，不把消息投进收件箱', async t => {
  const h = await harness(t)
  let release
  h.resolveGate = new Promise((resolve) => { release = resolve })
  const controller = new AbortController()
  const pending = h.call({ session: 'session-target', message: 'hello' }, { signal: controller.signal })
  for (let i = 0; i < 1000 && h.resolveCalls.length === 0; i += 1) {
    await new Promise((resolve) => setImmediate(resolve))
  }
  assert.equal(h.resolveCalls.length, 1, '应已经卡在恢复目标会话')
  controller.abort(new Error('stopped'))
  release()
  await assert.rejects(pending, /stopped/)
  assert.equal(h.target.inbox.length, 0, '取消后不能再投递')
})

test('等待冷会话恢复期间目标被归档：回来后重新检查并拒绝投递', async t => {
  const h = await harness(t)
  let release
  h.resolveGate = new Promise((resolve) => { release = resolve })
  const pending = h.call({ session: 'session-target', message: 'hello' })
  for (let i = 0; i < 1000 && h.resolveCalls.length === 0; i += 1) {
    await new Promise((resolve) => setImmediate(resolve))
  }
  assert.equal(h.resolveCalls.length, 1, '应已经卡在恢复目标会话')
  h.archived.push('session-target')
  release()
  await assert.rejects(pending, /archived/)
  assert.equal(h.target.inbox.length, 0, '已归档的目标不能再投递')
})

test('回执是收件箱接受的消息 id，渲染也明确说明语义', async t => {
  const h = await harness(t)
  const result = await h.call({ session: 'session-target', message: 'a' })
  assert.equal(result.messageId, 'message-1')
  const [block] = h.tool.output.render({}, { sessionId: 'session-target', title: '文档审阅', messageId: result.messageId })
  assert.match(block.text, /message-1/)
  assert.match(block.text, /accepted into the inbox/)
})

test('冷会话通过 resolveAgent 取到 Agent 后同样可投递', async t => {
  const h = await harness(t)
  const cold = makeAgent(makeSession('session-cold', {}))
  h.titles.set('session-cold', '冷会话')
  h.resolvable.set(cold.id, cold)
  h.live.set('session-cold', cold) // 让列表与标题解析都看得到它
  const result = await h.call({ session: '冷会话', message: '醒来干活' })
  assert.equal(result.sessionId, 'session-cold')
  assert.equal(cold.inbox.length, 1)
})
