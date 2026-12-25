import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import { mountCandidateReader } from '../lib/candidates/index.js'
import { registerService } from '../lib/service.js'

/** 只用仓库自带的 Cordis 和 Typert，无需启动 DSH 或访问真实会话。 */
async function mount(t, options, ports = {}) {
  const root = new Context()
  let manifest, fiber
  registerService({
    typert: { register(value) { manifest = value } },
    plugin(controller) { fiber = root.plugin(controller) },
  }, {
    mountCandidates: lifetime => mountCandidateReader(lifetime, ports, options.candidates ?? {}),
    workspaceTreeMove: options.workspaceTreeMove,
  })
  await fiber
  t.after(() => fiber.dispose())
  return { root, manifest, dispose: () => fiber.dispose(), controller: root.get('ohMyDsh') }
}

test('Host 实例暴露清单中的全部方法，菜单迁移预览和执行分开调用', async t => {
  const calls = []
  const { controller, manifest } = await mount(t, {
    workspaceTreeMove: {
      preview(request) { calls.push(['preview', request]); return { ok: true } },
      move(request) { calls.push(['move', request]); return { ok: true } },
    },
  })
  const methods = manifest.descriptors.map(({ method }) => method)
  assert.deepEqual(remoteMethods(controller).map(({ method }) => method), methods)
  assert.deepEqual(manifest.model.services[0].members.map(({ name }) => name), methods)
  const target = { workspaceId: 'example', targetPath: '/example/new' }
  await controller.previewWorkspaceFolderMove(target)
  assert.deepEqual(calls, [['preview', target]])
  await controller.moveWorkspaceFolder(target)
  assert.deepEqual(calls, [['preview', target], ['move', target]])
})

for (const action of ['关闭候选', '释放会话', '开始下一轮', '卸载服务']) {
  test(`准备模型时${action}，旧请求停止且不再发起流请求`, async t => {
    const candidates = { enabled: true, timeoutMs: 25000 }
    const ready = Promise.withResolvers()
    const session = {
      id: 's', seq: 1,
      deriveMessages: () => [
        { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '请核对' }] },
        { role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: '核对完成' }] },
      ],
      requestHeader: () => ({ config: { provider: 'p', model: 'm' } }),
    }
    let signal, streams = 0, openTurnStartSeq = null
    const { root, controller, dispose } = await mount(t, { candidates }, {
      sessions: { get: () => session },
      get: () => ({ turnBoundaryOf: () => ({ openTurnStartSeq }) }),
      logger: { info() {}, warn() {} },
      llm: {
        async prepareCall(_, deadline) {
          signal = deadline
          await ready.promise
          return { async *stream() { streams++; yield { type: 'text-delta', text: '["继续"]' } } }
        },
      },
    })
    const response = controller.candidates({ sessionId: 's' })
    if (action === '关闭候选') {
      candidates.enabled = false
      root.emit('settings/document-updated', 'oh-my-dsh')
    } else if (action === '卸载服务') {
      await dispose()
      assert.equal((await controller.candidates({ sessionId: 's' })).reason, 'aborted')
    } else if (action === '释放会话') {
      root.emit('agent/disposed', { agent: { session } })
    } else {
      openTurnStartSeq = ++session.seq
      root.emit('session/event', session, { type: 'turn/start' })
    }
    ready.resolve()
    assert.equal((await response).reason, 'aborted')
    assert.equal(signal.aborted, true)
    if (action === '开始下一轮') {
      assert.equal((await controller.candidates({ sessionId: 's' })).reason, 'not-at-turn-end')
    }
    assert.equal(streams, 0)
  })
}
