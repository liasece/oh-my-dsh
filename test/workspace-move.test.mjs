/**
 * 工作区目录迁移的门禁测试。
 *
 * 迁移动的是用户唯一一份会话历史，因此测试重点不是「成功路径能跑通」，而是
 * 三件容易出错的事：目录名编码必须与 DSH 一致、改头只能改头部那一帧、任何
 * 拒绝或不完整状态都不能留下半套数据。
 */
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { constants, zstdCompressSync } from 'node:zlib'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { applyWorkspaceMove, collectProjectSessions, MoveRefusal, planWorkspaceMove } from '../lib/base/workspace/core.js'
import { createWorkspaceMove } from '../lib/workspace-move/index.js'
import { registerRelocateTool } from '../lib/workspace-move/tool.js'
import { FakeAgentToolRegistry } from './support/agent-tools.mjs'
import { createWorkspaceRecords } from '../lib/base/workspace/records.js'
import { framesText, rewriteLogCwd, scanFrames } from '../lib/base/workspace/jsonl.js'
import { encodeSegment, projectDir, projectKey } from '../lib/base/workspace/paths.js'

/** 造一条与 DSH 同构的日志：头部一帧，此后每批事件一帧。 */
function makeLog(header, batches) {
  const frame = text => zstdCompressSync(Buffer.from(text, 'utf8'), { params: { [constants.ZSTD_c_checksumFlag]: 1 } })
  return Buffer.concat([frame(JSON.stringify(header) + '\n'), ...batches.map(events => frame(events.map(event => JSON.stringify(event)).join('\n') + '\n'))])
}

function headerFor(id, cwd, extra = {}) {
  return { type: 'session', version: 4, id, createdAt: 1794458738848, cwd, isSeeded: false, delegationDepth: 0, agentPreset: 'standard', ...extra }
}

/** 在临时会话根目录下铺一个「旧目录 + 两个会话」的工作区。 */
async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), 'oh-my-dsh-move-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'sessions')
  const from = join(base, 'old')
  const to = join(base, 'new')
  await Promise.all([mkdir(root), mkdir(from), mkdir(to)])
  const oldPath = await (await import('node:fs/promises')).realpath(from)
  const newPath = await (await import('node:fs/promises')).realpath(to)
  const directory = projectDir(root, oldPath)
  for (const id of ['session-aaa', 'session-bbb']) {
    const dir = join(directory, id)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'session.v4.jsonl.zstd'), makeLog(headerFor(id, oldPath), [
      [{ type: 'user/message', seq: 0 }],
      [{ type: 'assistant/message', seq: 1 }],
    ]))
    await writeFile(join(dir, 'session.lock'), '')
  }
  return { base, root, oldPath, newPath, directory }
}

test('项目目录名与 DSH 的持久化后端一致', async () => {
  // 真实目录名：算错一个字符，迁移后的日志就再也不会被扫描到。
  assert.equal(projectKey('/Users/jansen/src/liasece/oh-my-dsh'), '--Users-jansen-src-liasece-oh-my-dsh--')
  assert.equal(projectKey('/'), '--root--')
  assert.equal(projectKey('/a//b/'), '--a-b---')
  assert.equal(projectKey('/tmp/中文'), '--tmp-~4E2D~6587--')
  assert.equal(encodeSegment('session-a'), 'session-a')
  assert.equal(encodeSegment('..'), '~002E~002E')
  assert.throws(() => encodeSegment(''), /empty path segment/)
  assert.equal(projectDir('/root', '/x/y'), '/root/--x-y--')
  // 与磁盘上真实存在的会话目录对得上，才说明算法与宿主实现同步。
  const home = process.env.HOME
  if (home !== undefined) {
    const real = await readdir(join(home, '.dsh', 'sessions')).catch(() => [])
    if (real.includes('--Users-jansen-src-liasece-oh-my-dsh--')) {
      assert.ok(real.includes(projectKey('/Users/jansen/src/liasece/oh-my-dsh')))
    }
  }
})

test('改头只动第一帧，事件行与序号原样保留', () => {
  const before = makeLog(headerFor('session-x', '/old/dir'), [
    [{ type: 'user/message', seq: 0 }, { type: 'assistant/message', seq: 1 }],
    [{ type: 'turn/end', seq: 2 }],
  ])
  const frames = scanFrames(before).frames
  assert.equal(frames.length, 3)

  const result = rewriteLogCwd(before, '/new/dir')
  assert.equal(result.changed, true)
  assert.equal(result.header.cwd, '/new/dir')
  const after = scanFrames(result.buffer).frames
  assert.equal(after.length, 3)
  // 除头部帧以外的字节必须逐字节相同：迁移不该重新压缩历史事件。
  assert.deepEqual(result.buffer.subarray(after[0].end), before.subarray(frames[0].end))

  const text = framesText(result.buffer, after)
  const lines = text.split('\n').filter(Boolean)
  assert.equal(lines.length, 4)
  assert.deepEqual(lines.slice(1).map(line => JSON.parse(line)), [
    { type: 'user/message', seq: 0 },
    { type: 'assistant/message', seq: 1 },
    { type: 'turn/end', seq: 2 },
  ])
  assert.equal(JSON.parse(lines[0]).cwd, '/new/dir')
  // 字段顺序沿用原头部：DSH 用同一套对象形状写回时不必重排。
  assert.deepEqual(Object.keys(JSON.parse(lines[0])), Object.keys(headerFor('session-x', '/old/dir')))
})

test('已经在新目录的日志不改写，重复迁移是空操作', () => {
  const log = makeLog(headerFor('session-x', '/new/dir'), [])
  const result = rewriteLogCwd(log, '/new/dir')
  assert.equal(result.changed, false)
  assert.equal(result.buffer, log)
})

test('断尾的日志拒绝改写，避免把不完整帧写成完整世代', () => {
  const log = makeLog(headerFor('session-x', '/old/dir'), [[{ type: 'user/message', seq: 0 }]])
  const torn = log.subarray(0, log.length - 3)
  assert.throws(() => rewriteLogCwd(torn, '/new/dir'), /不完整帧/)
})

test('明文日志同样只换头部一行', () => {
  const text = `${JSON.stringify(headerFor('session-y', '/old/dir'))}\n{"type":"user/message","seq":0}\n`
  const result = rewriteLogCwd(Buffer.from(text, 'utf8'), '/new/dir', { compression: 'none' })
  assert.equal(result.changed, true)
  const lines = result.buffer.toString('utf8').split('\n').filter(Boolean)
  assert.equal(JSON.parse(lines[0]).cwd, '/new/dir')
  assert.equal(lines[1], '{"type":"user/message","seq":0}')
})

test('收集一个项目目录下的全部会话，按头部 id 而不是目录名认身份', async (t) => {
  const { root, oldPath, directory } = await fixture(t)
  // 目录名与头部 id 不一致时，以头部为准（目录名可能被人改过）。
  const stray = join(directory, 'renamed-dir')
  await mkdir(stray)
  await writeFile(join(stray, 'session.v4.jsonl.zstd'), makeLog(headerFor('session-ccc', oldPath), []))
  const { sessions } = await collectProjectSessions(root, oldPath)
  assert.deepEqual(sessions.map(session => session.id), ['session-aaa', 'session-bbb', 'session-ccc'])
})

test('拒绝与迁移前的校验', async (t) => {
  const { root, oldPath, newPath } = await fixture(t)
  const record = { id: 'ws-1', title: 'old', path: oldPath, sessionIds: [] }
  const base = { sessionsRoot: root, record, workspaces: [], liveSessions: [], targetPath: newPath }
  const code = async (options) => {
    try {
      await planWorkspaceMove(options)
    } catch (error) {
      assert.ok(error instanceof MoveRefusal, `expected MoveRefusal, got ${error}`)
      return error.code
    }
    assert.fail('expected refusal')
  }

  assert.equal(await code({ ...base, targetPath: 'relative/path' }), 'target-relative')
  assert.equal(await code({ ...base, targetPath: join(newPath, 'missing') }), 'target-missing')
  assert.equal(await code({ ...base, targetPath: await fileIn(newPath, 'plain.txt') }), 'target-not-directory')
  assert.equal(await code({ ...base, targetPath: oldPath }), 'target-same')
  assert.equal(await code({ ...base, targetPath: oldPath + '/' }), 'target-same')
  assert.equal(await code({ ...base, workspaces: [{ id: 'ws-2', title: 'other', path: newPath }] }), 'target-owned')
  assert.equal(await code({ ...base, liveSessions: [{ id: 'session-aaa', cwd: oldPath }] }), 'live-sessions')

  const plan = await planWorkspaceMove(base)
  assert.equal(plan.fromKey, projectKey(oldPath))
  assert.equal(plan.toKey, projectKey(newPath))
  assert.equal(plan.sessions.length, 2)
  assert.deepEqual(plan.collisions, [])
})

test('活动会话的 cwd 写成软链形式时仍然认得出来，照样拒绝', async (t) => {
  const { root, oldPath, newPath } = await fixture(t)
  const record = { id: 'ws-1', title: 'old', path: await realpath(oldPath), sessionIds: [] }
  // 记录是 realpath，活动会话的头部还留用户当初写的 /var/... 形式。
  await assert.rejects(
    planWorkspaceMove({ sessionsRoot: root, record, targetPath: newPath, liveSessions: [{ id: 's-live', cwd: oldPath }] }),
    error => error.code === 'live-sessions',
  )
})

test('迁移把日志搬到新目录，旧目录进备份，记录写成新路径', async (t) => {
  const { base, root, oldPath, newPath, directory } = await fixture(t)
  const record = { id: 'ws-1', title: 'old', path: oldPath, sessionIds: ['session-aaa', 'session-bbb'] }
  const written = []
  const plan = await planWorkspaceMove({ sessionsRoot: root, record, targetPath: newPath })
  const report = await applyWorkspaceMove(plan, {
    backupRoot: join(base, 'backups'),
    stamp: 'stamp-1',
    writeRecord: async path => { written.push(path) },
  })

  assert.deepEqual(written, [newPath])
  assert.deepEqual(report.moved, ['session-aaa', 'session-bbb'])
  assert.deepEqual(report.skipped, [])
  assert.ok(report.bytes > 0)

  const targetDirectory = projectDir(root, newPath)
  const sessions = await readdir(targetDirectory)
  assert.deepEqual(sessions.sort(), ['session-aaa', 'session-bbb'])
  for (const id of sessions) {
    const buffer = await readFile(join(targetDirectory, id, 'session.v4.jsonl.zstd'))
    const { frames } = scanFrames(buffer)
    const head = JSON.parse(framesText(buffer, frames.slice(0, 1)).split('\n')[0])
    assert.equal(head.cwd, newPath)
    assert.equal(head.id, id)
    // 历史事件仍然完整可解析。
    const lines = framesText(buffer, frames).split('\n').filter(Boolean)
    assert.equal(lines.length, 3)
    assert.equal(JSON.parse(lines[2]).seq, 1)
  }

  // 旧目录整目录消失，原件在备份里（含锁文件）。
  await assert.rejects(readdir(directory))
  const backup = await readdir(join(report.backupDir, 'session-aaa'))
  assert.deepEqual(backup.sort(), ['session.lock', 'session.v4.jsonl.zstd'])
})

test('目标目录已有同 id 会话时不覆盖，旧记录留在备份里', async (t) => {
  const { base, root, oldPath, newPath } = await fixture(t)
  const targetDirectory = projectDir(root, newPath)
  await mkdir(join(targetDirectory, 'session-aaa'), { recursive: true })
  await writeFile(join(targetDirectory, 'session-aaa', 'session.v4.jsonl.zstd'), makeLog(headerFor('session-aaa', newPath), []))

  const record = { id: 'ws-1', title: 'old', path: oldPath, sessionIds: ['session-aaa', 'session-bbb'] }
  const plan = await planWorkspaceMove({ sessionsRoot: root, record, targetPath: newPath })
  assert.deepEqual(plan.collisions, ['session-aaa'])
  const report = await applyWorkspaceMove(plan, {
    backupRoot: join(base, 'backups'),
    stamp: 'stamp-2',
    writeRecord: async () => {},
  })
  assert.deepEqual(report.moved, ['session-bbb'])
  assert.deepEqual(report.skipped, [{ id: 'session-aaa', reason: 'already-in-target' }])
  const untouched = await readFile(join(targetDirectory, 'session-aaa', 'session.v4.jsonl.zstd'))
  assert.equal(JSON.parse(framesText(untouched, scanFrames(untouched).frames).split('\n')[0]).id, 'session-aaa')
})

test('旧目录里不属于任何会话的文件不会被丢掉', async (t) => {
  const { base, root, oldPath, newPath } = await fixture(t)
  await writeFile(join(projectDir(root, oldPath), 'notes.txt'), 'keep me')
  const record = { id: 'ws-1', title: 'old', path: oldPath, sessionIds: [] }
  const plan = await planWorkspaceMove({ sessionsRoot: root, record, targetPath: newPath })
  const report = await applyWorkspaceMove(plan, { backupRoot: join(base, 'backups'), stamp: 'stamp-4', writeRecord: async () => {} })
  const leftover = join(report.backupDir, 'notes.txt')
  assert.equal(await readFile(leftover, 'utf8'), 'keep me')
  assert.ok(report.backupDir.length > 0)
})

test('写记录失败时回滚：目标目录清空，旧目录原样回来', async (t) => {
  const { base, root, oldPath, newPath, directory } = await fixture(t)
  const record = { id: 'ws-1', title: 'old', path: oldPath, sessionIds: [] }
  const plan = await planWorkspaceMove({ sessionsRoot: root, record, targetPath: newPath })
  await assert.rejects(applyWorkspaceMove(plan, {
    backupRoot: join(base, 'backups'),
    stamp: 'stamp-3',
    writeRecord: async () => { throw new Error('storage offline') },
  }), /storage offline/)

  assert.deepEqual((await readdir(directory)).sort(), ['session-aaa', 'session-bbb'])
  assert.deepEqual((await readdir(join(directory, 'session-aaa'))).sort(), ['session.lock', 'session.v4.jsonl.zstd'])
  await assert.rejects(readdir(projectDir(root, newPath)))
})

test('宿主端口：列工作区、拒绝活动会话、迁移后对齐内存索引', async (t) => {
  const { base, root, oldPath, newPath } = await fixture(t)
  const record = { id: 'ws-1', path: oldPath, title: 'old', sessionIds: ['session-aaa', 'session-bbb'] }
  const entity = {
    id: 'ws-1',
    record,
    get title() { return this.record.title },
    get path() { return this.record.path },
    get sessionIds() { return this.record.sessionIds },
    getSessionHeaders() {
      return this.sessionIds.map(id => {
        const header = registry.headers.get(id)
        if (header === undefined) throw new Error(`missing session header: ${id}`)
        return header
      })
    },
  }
  const registry = {
    sessionPaths: new Map([['session-aaa', oldPath], ['session-bbb', oldPath]]),
    headers: new Map([['session-aaa', { cwd: oldPath }]]),
    invalidSessionPaths: new Map([['session-aaa', oldPath]]),
    missingSessionPaths: new Set(['session-bbb']),
    list: () => [entity],
    get: id => (id === entity.id ? entity : undefined),
  }
  const table = { updates: [], async update(id, patch) { this.updates.push({ id, patch: patch(this.record) }) } }
  Object.defineProperty(table, 'record', { value: entity.record, writable: true })
  const live = []
  // 已 attach 的会话里只有 `status === 'running'` 的才挡迁移；其余是「加载着但空闲」。
  const running = new Map()
  const ctx = {
    get(key) {
      if (key === 'workspaceRegistry') return registry
      if (key === 'sessions') return { list: () => live }
      if (key === 'agents') return { get: id => running.get(id) }
      if (key === 'sessionPersistence') return { config: { root } }
      if (key === 'storageDomain') return { get: name => (name === 'workspace' ? { table: () => table } : undefined) }
      return undefined
    },
  }
  const section = { enabled: { get: () => true } }
  const port = createWorkspaceMove(createWorkspaceRecords(ctx), section)

  const listed = await port.list()
  assert.equal(listed.available, true)
  assert.deepEqual(listed.workspaces, [
    { id: 'ws-1', title: 'old', path: oldPath, sessionCount: 2, liveCount: 0, residentCount: 0 },
  ])
  assert.equal(listed.live, 0)

  // 已加载但空闲的会话（定时任务唤醒过一次就是这样）不挡迁移：它挡过一次就
  // 永远迁不走，因为宿主不会自动卸载空闲 Agent。
  live.push({ id: 'session-aaa', header: { cwd: oldPath } })
  const idleList = await port.list()
  assert.equal(idleList.workspaces[0].liveCount, 0, '空闲会话不算在跑')
  assert.equal(idleList.workspaces[0].residentCount, 1, '空闲会话单独计数')
  assert.equal(idleList.workspaces[0].path, oldPath)

  // 真在跑回合时拒绝，且不动任何文件。
  running.set('session-aaa', { status: 'running' })
  await assert.rejects(
    port.move({ workspaceId: 'ws-1', targetPath: newPath }),
    error => error.code === 'live-sessions' && error.details.sessionIds.includes('session-aaa'),
  )
  assert.equal(entity.record.path, oldPath, '拒绝时不改记录')
  running.set('session-aaa', { status: 'idle' })

  const report = await port.move({ workspaceId: 'ws-1', targetPath: newPath })
  assert.deepEqual(report.moved, ['session-aaa', 'session-bbb'])
  assert.equal(report.toPath, newPath)
  assert.equal(report.reindexed, true)
  // 那个空闲会话的写句柄仍钉着旧目录：迁移照做，但报告里要点名它，界面才能
  // 要求重启 DSH 后再用这个会话。
  assert.deepEqual(report.resident, ['session-aaa'], '已加载但空闲的会话要在结果里点名')
  // 备份放在会话根目录的上一级：备份与会话日志分开，恢复时不至于互相覆盖。
  assert.equal(report.backupDir.startsWith(join(base, 'backups')), true)
  assert.equal(table.updates.length, 1)
  assert.equal(table.updates[0].patch.path, newPath)
  // 内存索引同步：否则下一次改名会把会话从工作区里剔掉。
  assert.equal(entity.record.path, newPath)
  assert.equal(registry.sessionPaths.get('session-aaa'), newPath)
  // 0.3.0 的 getSessionHeaders() 直接读 headers；删掉条目会让它抛错，改为换成新 cwd。
  assert.deepEqual(registry.headers.get('session-aaa'), { cwd: newPath })
  assert.equal(registry.headers.get('session-bbb')?.cwd, newPath, '缺失的索引项从计划里的原头部补齐')
  assert.equal(registry.invalidSessionPaths.has('session-aaa'), false)
  assert.equal(registry.missingSessionPaths.has('session-bbb'), false)

  // 功能关掉后连列表都不读。
  const off = createWorkspaceMove(createWorkspaceRecords(ctx), { enabled: { get: () => false } })
  assert.deepEqual(await off.list(), { available: true, enabled: false, workspaces: [] })
})

test('宿主端口：索引形状不是预期 Map 时不半改 record 和索引', async (t) => {
  const { root, oldPath, newPath } = await fixture(t)
  const record = { id: 'ws-1', path: oldPath, title: 'old', sessionIds: ['session-aaa', 'session-bbb'] }
  const entity = {
    id: 'ws-1',
    record,
    get title() { return this.record.title },
    get path() { return this.record.path },
    get sessionIds() { return this.record.sessionIds },
  }
  const registry = {
    sessionPaths: new Map([['session-aaa', oldPath], ['session-bbb', oldPath]]),
    // 0.3.0 里这里是 Map；换成坏形状时宁可只报告"需要重启"，不能只改一半。
    headers: [],
    invalidSessionPaths: new Map(),
    missingSessionPaths: new Set(),
    list: () => [entity],
    get: id => (id === entity.id ? entity : undefined),
  }
  const table = { updates: [], async update(id, patch) { this.updates.push({ id, patch: patch(this.record) }) } }
  Object.defineProperty(table, 'record', { value: entity.record, writable: true })
  const ctx = {
    get(key) {
      if (key === 'workspaceRegistry') return registry
      if (key === 'sessions') return { list: () => [] }
      if (key === 'sessionPersistence') return { config: { root } }
      if (key === 'storageDomain') return { get: name => (name === 'workspace' ? { table: () => table } : undefined) }
      return undefined
    },
  }
  const port = createWorkspaceMove(createWorkspaceRecords(ctx), { enabled: { get: () => true } })
  const report = await port.move({ workspaceId: 'ws-1', targetPath: newPath })

  assert.equal(report.reindexed, false, '形状不完整就交给重启重建索引')
  assert.equal(entity.record.path, oldPath, '不能只改 record.path')
  assert.equal(registry.sessionPaths.get('session-aaa'), oldPath, '内存索引保持原样')
  assert.equal(registry.sessionPaths.get('session-bbb'), oldPath, '内存索引保持原样')
  assert.equal(table.updates.length, 1, '磁盘上的工作区记录已经写好')
})

test('宿主端口：缺少注册表时列表报告不可用，迁移给出 code', async (t) => {
  const ctx = { get: () => undefined }
  const port = createWorkspaceMove(createWorkspaceRecords(ctx), {})
  const listed = await port.list()
  assert.equal(listed.available, false)
  assert.equal(listed.code, 'unavailable')
  await assert.rejects(port.move({ workspaceId: 'ws', targetPath: '/tmp' }), error => error.code === 'unavailable')
})

/** 在目录里造一个普通文件并返回它的路径。 */
async function fileIn(directory, name) {
  const path = join(directory, name)
  await writeFile(path, '')
  return path
}

test('符号链接指向同一目录时按同一目录处理', async (t) => {
  const { root, oldPath, newPath } = await fixture(t)
  const link = join(join(newPath, '..'), 'link')
  await symlink(newPath, link)
  const record = { id: 'ws-1', title: 'old', path: oldPath, sessionIds: [] }
  const plan = await planWorkspaceMove({ sessionsRoot: root, record, targetPath: link })
  assert.equal(plan.toPath, newPath)
})

/**
 * 迁移的「活着」判定：`sessions.list()` 里的是**已 attach** 的会话，不等于
 * 正在跑回合。这个区别在真实场景里很要命——定时任务把空闲会话唤醒一次后，
 * 回合结束、状态回到 idle，可 Agent 不会自动卸载，于是它会永远留在
 * `list()` 里；按「在列表里」判定，这个工作区就再也迁不走。
 */
test('运行判定：attached 但空闲不算在跑，agents 缺席时退回保守口径', async (t) => {
  const { root, oldPath, newPath } = await fixture(t)
  const record = { id: 'ws-1', title: 'old', path: oldPath, sessionIds: ['session-aaa'] }
  const attached = [
    { id: 'session-aaa', header: { cwd: oldPath } },
    { id: 'session-bbb', header: { cwd: oldPath } },
  ]
  const agents = new Map([
    ['session-aaa', { status: 'idle' }],
    ['session-bbb', { status: 'running' }],
  ])
  const ctxWith = agentService => ({
    get(key) {
      if (key === 'workspaceRegistry') {
        return { list: () => [record], get: id => (id === record.id ? record : undefined) }
      }
      if (key === 'sessions') return { list: () => attached }
      if (key === 'agents') return agentService
      if (key === 'sessionPersistence') return { config: { root } }
      if (key === 'storageDomain') return { get: name => (name === 'workspace' ? { table: () => undefined } : undefined) }
      return undefined
    },
  })

  // 一个 idle、一个 running：只有 running 那个挡迁移，名单里也只有它。
  const port = createWorkspaceMove(createWorkspaceRecords(ctxWith({ get: id => agents.get(id) })), { enabled: { get: () => true } })
  const listed = await port.list()
  assert.equal(listed.live, 1, '只有 status=running 的算在跑')
  assert.equal(listed.workspaces[0].liveCount, 1)
  assert.equal(listed.workspaces[0].residentCount, 1, 'idle 的单独计入 residentCount')
  await assert.rejects(
    port.move({ workspaceId: 'ws-1', targetPath: newPath }),
    error => error.code === 'live-sessions' && !error.details.sessionIds.includes('session-aaa'),
  )

  // agents 服务缺席时无法确认状态，退回旧口径：已 attach 就当作在跑。宁可误拒
  // 一次迁移，也不能让一个正在写日志的会话被搬走。
  const blind = createWorkspaceMove(createWorkspaceRecords(ctxWith(undefined)), { enabled: { get: () => true } })
  assert.equal((await blind.list()).live, 2, '取不到运行状态时保守地全算在跑')
})

test('运行判定：认不出的 Agent 状态按在跑处理，不冒进', async (t) => {
  const { root, oldPath, newPath } = await fixture(t)
  const record = { id: 'ws-1', title: 'old', path: oldPath, sessionIds: ['session-aaa'] }
  const ctx = {
    get(key) {
      if (key === 'workspaceRegistry') return { list: () => [record], get: id => (id === record.id ? record : undefined) }
      if (key === 'sessions') return { list: () => [{ id: 'session-aaa', header: { cwd: oldPath } }] }
      // 0.3.x 只有 idle / running 两种状态；读到别的东西说明口径变了。
      if (key === 'agents') return { get: () => ({ status: 'paused' }) }
      if (key === 'sessionPersistence') return { config: { root } }
      if (key === 'storageDomain') return { get: () => undefined }
      return undefined
    },
  }
  const port = createWorkspaceMove(createWorkspaceRecords(ctx), { enabled: { get: () => true } })
  await assert.rejects(
    port.move({ workspaceId: 'ws-1', targetPath: newPath }),
    error => error.code === 'live-sessions',
    '状态不可识别时不能当作空闲放行',
  )
})

test('写记录失败时只撤销本次创建的目录，源目录的遗留文件和目标原有数据都在', async t => {
  const { base, root, oldPath, newPath, directory } = await fixture(t)
  const target = projectDir(root, newPath)
  await mkdir(join(target, 'session-aaa'), { recursive: true })
  await writeFile(join(target, 'session-aaa', 'session.jsonl'), 'original')
  await writeFile(join(directory, 'notes'), 'keep')
  const plan = await planWorkspaceMove({ sessionsRoot: root, record: { path: oldPath }, targetPath: newPath })
  await assert.rejects(applyWorkspaceMove(plan, {
    backupRoot: join(base, 'backups'), stamp: 'failed',
    writeRecord: async () => { throw new Error('storage offline') },
  }), /storage offline/)
  assert.deepEqual((await readdir(directory)).sort(), ['notes', 'session-aaa', 'session-bbb'])
  assert.deepEqual(await readdir(target), ['session-aaa'])
  assert.equal(await readFile(join(target, 'session-aaa', 'session.jsonl'), 'utf8'), 'original')
})

test('计划生成后目标出现同名会话，执行不得覆盖或删除它', async t => {
  const { base, root, oldPath, newPath, directory } = await fixture(t)
  const plan = await planWorkspaceMove({ sessionsRoot: root, record: { path: oldPath }, targetPath: newPath })
  const dir = join(plan.toDirectory, 'session-bbb')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'session.v4.jsonl.zstd'), 'another writer')
  await assert.rejects(applyWorkspaceMove(plan, {
    backupRoot: join(base, 'backups'), stamp: 'conflict', writeRecord: async () => {},
  }))
  assert.deepEqual((await readdir(directory)).sort(), ['session-aaa', 'session-bbb'])
  assert.deepEqual(await readdir(plan.toDirectory), ['session-bbb'])
  assert.equal(await readFile(join(dir, 'session.v4.jsonl.zstd'), 'utf8'), 'another writer')
})

test('项目目录名有损：拒绝把不同 cwd 的日志一起挪走，也拒绝源目标共用项目键', async t => {
  const { root, oldPath, newPath, directory } = await fixture(t)
  const nested = join(oldPath, 'other')
  const flat = oldPath + '-other'
  await mkdir(nested)
  await mkdir(flat)
  assert.equal(projectKey(nested), projectKey(flat))
  await assert.rejects(planWorkspaceMove({ sessionsRoot: root, record: { path: nested }, targetPath: flat }), /项目键/)
  await writeFile(join(directory, 'session-aaa', 'session.v4.jsonl.zstd'), makeLog(headerFor('session-aaa', flat), []))
  await assert.rejects(planWorkspaceMove({ sessionsRoot: root, record: { path: oldPath }, targetPath: newPath }), /cwd/)
})

test('复制期间旧日志又被写入，即使此时回合已经结束也不能切换记录', async t => {
  const { base, root, oldPath, newPath, directory } = await fixture(t)
  const plan = await planWorkspaceMove({ sessionsRoot: root, record: { path: oldPath }, targetPath: newPath })
  const log = join(directory, 'session-aaa', 'session.v4.jsonl.zstd')
  const latest = makeLog(headerFor('session-aaa', oldPath), [[{ type: 'turn/end', seq: 10 }]])
  let writes = 0
  await assert.rejects(applyWorkspaceMove(plan, {
    backupRoot: join(base, 'backups'), stamp: 'update',
    onProgress: ({ moved }) => { if (moved === 1) writeFileSync(log, latest) },
    writeRecord: async () => { writes++ },
  }), /迁移期间/)
  assert.equal(writes, 0)
  assert.deepEqual(await readFile(log), latest)
  await assert.rejects(readdir(plan.toDirectory), { code: 'ENOENT' })
})

test('relocate_workspace 同一步重放仅迁移一次，过期回合与已卸载工具无权写入', async () => {
  const agent = { id: 'agent', session: { id: 'agent', header: {} } }
  const project = { id: 'proj', title: 'Demo', path: '/source' }
  const disposers = []
  let tool, calls = 0, turn = 1
  const ctx = {
    effect(start) { disposers.push(start()) },
    on() {},
    get() {},
    tools: { include(registry) { tool = registry.tools.get('relocate_workspace') } },
    agents: {
      get: () => agent, list: () => [agent],
      turnBoundaryOf: () => ({ lastStepStartSeq: 4, lastTurn: turn }),
    },
    workspaceRegistry: { list: () => [project], get: () => undefined },
  }
  const gate = Promise.withResolvers()
  registerRelocateTool(ctx, {
    enabled: () => true,
    async move(request, authorized) {
      calls++
      assert.equal(request.workspaceId, project.id)
      await gate.promise
      if (!authorized()) throw new Error('stale')
      return { moved: ['session'], skipped: [] }
    },
  }, { AgentToolRegistry: FakeAgentToolRegistry, defineTool: spec => spec })
  const execute = () => tool.execute({ workspace: 'Demo', path: '/target' },
    { agent, callId: '1', signal: new AbortController().signal })
  const request = execute()
  turn++
  gate.resolve()
  assert.equal((await request).message, 'stale')
  const [first, replay] = await Promise.all([execute(), execute()])
  assert.equal(first.ok, true)
  assert.deepEqual(replay, first)
  assert.equal(calls, 2)
  for (const dispose of disposers.reverse()) dispose()
  await assert.rejects(execute(), /unavailable/)
})
