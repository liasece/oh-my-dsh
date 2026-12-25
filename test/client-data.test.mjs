import test from 'node:test'
import assert from 'node:assert/strict'
import { createClientData } from '../client/src/data/index.js'

const settle = () => new Promise(resolve => setImmediate(resolve))
const ok = value => ({ ok: true, value })
function queue() {
  const calls = []
  const method = (...args) => {
    const pending = Promise.withResolvers()
    calls.push({ ...pending, args })
    return pending.promise
  }
  return Object.assign(method, { calls })
}
function fixture(methods, form) {
  return createClientData({
    remote: { ohMyDsh: methods, models: { catalog: methods.catalog } },
    get: key => key === 'configForms' && form ? { get: () => form } : undefined,
  })
}

test('候选按会话共享，释放最后一位读者才中止，切回同一会话不收旧回复', async () => {
  const candidates = queue()
  const data = fixture({ candidates })
  const q = data.candidates
  const stop = q.subscribe('A', () => {})
  const stop2 = q.subscribe('A', () => {})
  const stopB = q.subscribe('B', () => {})
  await settle()
  assert.deepEqual(candidates.calls.map(({ args }) => args[0].sessionId), ['A', 'B'])
  const [old, b] = candidates.calls
  stop()
  assert.equal(old.args[1].aborted, false)
  stop2()
  assert.equal(old.args[1].aborted, true)
  q.subscribe('A', () => {})
  await settle()
  b.resolve(ok('B1'))
  old.resolve(ok('A1'))
  await settle()
  assert.equal(q.current('A').status, 'loading')
  assert.equal(q.current('B').value, 'B1')
  stopB()
  q.refresh('A')
  await settle()
  candidates.calls[3].resolve(ok('A3'))
  await settle()
  candidates.calls[2].reject(new Error('A2'))
  await settle()
  assert.deepEqual(q.current('A'), { status: 'ready', value: 'A3' })
  data.reconnect()
  await settle()
  assert.equal(candidates.calls.length, 5)
  assert.equal(candidates.calls[4].args[0].sessionId, 'A')
  data.dispose()
  assert.equal(candidates.calls[4].args[1].aborted, true)
  const next = fixture({ candidates })
  next.candidates.subscribe('A', () => {})
  candidates.calls[4].resolve(ok('expired'))
  await settle()
  assert.equal(q.current('A').status, 'idle')
  assert.equal(next.candidates.current('A').status, 'loading')
  next.dispose()
})

test('目录提交晚于旧读，索引落后期间补正，确认后允许外部再次变更', async () => {
  const workspaces = queue()
  const data = fixture({ workspaces, moveWorkspace: () => ok({
    ok: true, fromPath: '/old', toPath: '/new', reindexed: false,
  }) })
  const q = data.workspace.list
  const path = () => q.current('list').value.workspaces[0].path
  const list = path => ok({ available: true, workspaces: [{ id: 'A', path }] })
  q.subscribe('list', () => {})
  await settle()
  workspaces.calls[0].resolve(list('/old'))
  await settle()
  q.refresh('list')
  await settle()
  await data.workspace.moveDirectory({ workspaceId: 'A', targetPath: '/new' })
  assert.equal(path(), '/new')
  // 旧读即便碰巧包含目标路径，也不能替新请求确认索引。
  workspaces.calls[1].resolve(list('/new'))
  await settle()
  for (const [returned, expected] of [['/old', '/new'], ['/new', '/new'], ['/old', '/old']]) {
    data.reconnect()
    await settle()
    workspaces.calls.at(-1).resolve(list(returned))
    await settle()
    assert.equal(path(), expected)
  }
  data.dispose()
})

test('文件夹与目录共享排他写入口，断线只核对列表，写后旧读不能覆盖新列表', async () => {
  const workspaces = queue()
  const moveWorkspaceFolder = queue()
  const data = fixture({ workspaces, moveWorkspaceFolder })
  const { list, moveFolder, moveDirectory } = data.workspace
  const request = { workspaceId: 'A', targetPath: '/next' }
  list.subscribe('list', () => {})
  const first = moveFolder(request)
  assert.equal((await moveDirectory(request)).code, 'busy')
  moveWorkspaceFolder.calls[0].reject(new Error('offline'))
  await assert.rejects(first, /offline/)
  await settle()
  assert.equal(workspaces.calls.length, 2)
  assert.equal(moveWorkspaceFolder.calls.length, 1)
  const second = moveFolder(request)
  moveWorkspaceFolder.calls[1].resolve(ok({ ok: true, toPath: '/next', reindexed: true }))
  await second
  await settle()
  workspaces.calls[2].resolve(ok({ available: true, workspaces: [] }))
  workspaces.calls[1].reject(new Error('old'))
  await settle()
  assert.deepEqual(list.current('list'), { status: 'ready', value: { available: true, workspaces: [] } })
  data.dispose()
})

test('目标预览只接受相同目标最近一次响应，不同目标互不干扰，销毁后停止接收', async () => {
  const previewWorkspaceFolderMove = queue()
  const data = fixture({ previewWorkspaceFolderMove })
  const preview = targetPath => data.workspace.preview({ workspaceId: 'A', targetPath })
  const old = preview('/a')
  await settle()
  const a = preview('/a')
  const b = preview('/b')
  await settle()
  const calls = previewWorkspaceFolderMove.calls
  calls[0].reject(new Error('expired'))
  calls[1].resolve(ok('a'))
  calls[2].resolve(ok('b'))
  assert.deepEqual(await Promise.all([old, a, b]), [undefined, 'a', 'b'])
  const late = preview('/c')
  await settle()
  data.dispose()
  calls[3].resolve(ok('expired'))
  assert.equal(await late, undefined)
  assert.equal((await data.workspace.moveFolder({})).code, 'disabled')
})

test('配置按段串行，在执行时合并会话，失败后可继续，权限释放后不再发出排队写入', async () => {
  const mutate = queue()
  let sessions = {}
  const data = fixture({}, {
    getSnapshot: () => ({ status: 'ready', writable: true, value: { peakValley: { sessions: { get: () => sessions } } } }),
    mutate,
  })
  const s = data.settings
  assert.equal(await s.toggle('unknown', true), false)
  assert.equal(await s.route({ sessions: {} }), false)
  assert.equal(await s.candidates('enabled', 1), false)
  const first = s.session('a', true)
  const second = s.session('b', true)
  const parallel = s.toggle('workspaceMove', false)
  await settle()
  assert.equal(mutate.calls.length, 2)
  assert.equal(mutate.calls[1].args[0][0].path[0], 'workspaceMove')
  sessions = mutate.calls[0].args[0][0].value
  mutate.calls[0].resolve(true)
  mutate.calls[1].resolve(true)
  await Promise.all([first, parallel])
  await settle()
  assert.deepEqual(mutate.calls[2].args[0][0].value, { a: true, b: true })
  mutate.calls[2].reject(new Error('failed'))
  await assert.rejects(second, /failed/)
  const third = s.clearSessions()
  const last = s.session('c', true)
  await settle()
  data.dispose()
  mutate.calls[3].resolve(true)
  assert.deepEqual(await Promise.all([third, last]), [false, false])
  assert.equal(mutate.calls.length, 4)
})
