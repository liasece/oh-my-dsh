/**
 * 工作区文件夹迁移的门禁测试。
 *
 * 这个功能把用户唯一一份项目目录移动到另一个工作区之下，还要同时改 DSH 的
 * 会话日志、工作区记录、Codex 与 Claude Code 的路径设置。测试宁可铺一套真实
 * 的临时目录与最小 SQLite 库，也不把写入 mock 掉：否则最容易漏的正是「所有
 * 地方都搬到了同一个新路径」以及「哪一步失败都没留下半套数据」。
 */
import assert from 'node:assert/strict'
import { constants, zstdCompressSync } from 'node:zlib'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { createWorkspaceMove } from '../lib/workspace-move/index.js'
import { createWorkspaceRecords } from '../lib/base/workspace/records.js'
import { projectDir } from '../lib/base/workspace/paths.js'
import {
  claudeProjectDirName, isSameOrInside, owningParentFolder, remapPath, samePath,
} from '../lib/workspace-tree-move/paths.js'
import { planCodex } from '../lib/workspace-tree-move/codex.js'
import { planClaude } from '../lib/workspace-tree-move/claude.js'
import { findMappedKeyCollisions, remapAllPaths, remapPathFields, rewriteTomlPathHeaders, rewriteJsonLines } from '../lib/workspace-tree-move/harness-util.js'
import { detectRunningHarnesses, harnessOfCommand } from '../lib/workspace-tree-move/running.js'
import { FileTransaction, exists } from '../lib/workspace-tree-move/transaction.js'
import { createWorkspaceTreeMove } from '../lib/workspace-tree-move/index.js'

const HOME_KEYS = ['HOME']

function makeLog(header, batches) {
  const frame = text => zstdCompressSync(Buffer.from(text, 'utf8'), { params: { [constants.ZSTD_c_checksumFlag]: 1 } })
  return Buffer.concat([frame(JSON.stringify(header) + '\n'), ...batches.map(events => frame(events.map(event => JSON.stringify(event)).join('\n') + '\n'))])
}
function headerFor(id, cwd) {
  return { type: 'session', version: 4, id, createdAt: 1794458738848, cwd, isSeeded: false, delegationDepth: 0, agentPreset: 'standard' }
}
async function writeDshSession(root, cwd, id) {
  const dir = join(projectDir(root, cwd), id)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'session.v4.jsonl.zstd'), makeLog(headerFor(id, cwd), [[{ type: 'user/message', seq: 0 }]]))
  await writeFile(join(dir, 'session.lock'), '')
}

/** 临时根、DSH 记录/日志、Codex 和 Claude 的最小真实数据，以及宿主端口。 */
async function fixture(t, { workspaceEnabled = false } = {}) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'oh-my-dsh-tree-')))
  t.after(() => rm(base, { recursive: true, force: true }))
  const sessionsRoot = join(base, 'sessions')
  const home = join(base, 'home')
  const sourcePath = join(base, 'src', 'alpha')
  const childPath = join(sourcePath, 'packages', 'beta')
  const targetPath = join(base, 'dst', 'gamma')
  const renamedPath = join(base, 'renamed', 'alpha-renamed')
  await Promise.all([
    mkdir(sessionsRoot, { recursive: true }), mkdir(home, { recursive: true }),
    mkdir(childPath, { recursive: true }), mkdir(targetPath, { recursive: true }), mkdir(dirname(renamedPath), { recursive: true }),
  ])
  await writeFile(join(sourcePath, 'README.md'), 'alpha')
  await writeFile(join(childPath, 'child.txt'), 'beta')
  await writeFile(join(targetPath, 'keep.txt'), 'target')
  const toPath = join(targetPath, 'alpha')
  const childToPath = join(toPath, 'packages', 'beta')

  const records = new Map([
    ['ws-parent', { id: 'ws-parent', title: 'Source root', path: dirname(sourcePath), sessionIds: [] }],
    ['ws-src', { id: 'ws-src', title: 'Alpha', path: sourcePath, sessionIds: ['session-a'] }],
    ['ws-child', { id: 'ws-child', title: 'Beta', path: childPath, sessionIds: ['session-b'] }],
    ['ws-dst-parent', { id: 'ws-dst-parent', title: 'Destination root', path: dirname(targetPath), sessionIds: [] }],
    ['ws-dst', { id: 'ws-dst', title: 'Target', path: targetPath, sessionIds: [] }],
  ])
  const entities = new Map()
  const registry = {
    sessionPaths: new Map([['session-a', sourcePath], ['session-b', childPath]]),
    headers: new Map([['session-a', { cwd: sourcePath, id: 'session-a' }], ['session-b', { cwd: childPath, id: 'session-b' }]]),
    invalidSessionPaths: new Map(),
    missingSessionPaths: new Set(),
    list: () => [...entities.values()],
    get: id => entities.get(id),
  }
  for (const record of records.values()) {
    const entity = {
      id: record.id, record,
      get title() { return this.record.title },
      get path() { return this.record.path },
      get sessionIds() { return this.record.sessionIds },
      getSessionHeaders() {
        return this.sessionIds.map(id => {
          const header = registry.headers.get(id)
          if (header === undefined) throw new Error(`missing header ${id}`)
          return header
        })
      },
    }
    entities.set(record.id, entity)
  }
  const table = {
    async update(id, patch) {
      const entity = entities.get(id)
      assert.ok(entity !== undefined, `unknown workspace record ${id}`)
      entity.record = patch(entity.record)
    },
  }
  await writeDshSession(sessionsRoot, sourcePath, 'session-a')
  await writeDshSession(sessionsRoot, childPath, 'session-b')
  // 更深但没有单独登记工作区：迁移必须把它一起带走，不能留在旧项目键下。
  const deepPath = join(childPath, 'tools', 'deep')
  await mkdir(deepPath, { recursive: true })
  await writeDshSession(sessionsRoot, deepPath, 'session-deep')

  // Codex：config.toml 表头 + 全局状态 JSON。
  const codexRoot = join(home, '.codex')
  await mkdir(codexRoot, { recursive: true })
  const codexConfig = `[projects."${sourcePath}"]\ntrust_level = "trusted"\n\n[hooks.state."${sourcePath}/.codex/config.toml:post_tool_use:0:0"]\nenabled = true\n`
  await writeFile(join(codexRoot, 'config.toml'), codexConfig)
  const codexGlobals = { workspaceRoots: [sourcePath], labels: { [sourcePath]: 'Alpha' }, nested: { cwd: childPath, note: 'keep me' } }
  await writeFile(join(codexRoot, '.codex-global-state.json'), JSON.stringify(codexGlobals, null, 2) + '\n')

  // Claude Code：.claude.json / projects 目录 / sessions-index / history。
  const claudeRoot = join(home, '.claude')
  const claudeDirName = claudeProjectDirName(sourcePath)
  const claudeProjectDir = join(claudeRoot, 'projects', claudeDirName)
  await mkdir(claudeProjectDir, { recursive: true })
  const claudeConfig = { projects: { [sourcePath]: { allowedTools: [] }, [childPath]: { allowedTools: [] } }, keep: 'other' }
  await writeFile(join(home, '.claude.json'), JSON.stringify(claudeConfig, null, 2) + '\n')
  const claudeIndex = {
    version: 1,
    originalPath: sourcePath,
    entries: [{ sessionId: 'x', projectPath: sourcePath, fullPath: join(claudeProjectDir, 'x.jsonl') }],
  }
  await writeFile(join(claudeProjectDir, 'sessions-index.json'), JSON.stringify(claudeIndex, null, 2) + '\n')
  await writeFile(join(claudeProjectDir, 'x.jsonl'), JSON.stringify({ type: 'user', cwd: sourcePath, note: 'keep me' }) + '\n')
  const claudeConfigWithText = { ...claudeConfig, projects: { ...claudeConfig.projects, [sourcePath]: { allowedTools: [], lastPrompt: `check ${sourcePath}/README.md` } } }
  await writeFile(join(home, '.claude.json'), JSON.stringify(claudeConfigWithText, null, 2) + '\n')
  await writeFile(join(claudeRoot, 'history.jsonl'), JSON.stringify({ project: sourcePath, display: 'hello' }) + '\n')
  // 编码名相近但实际是另一个项目：目录名编码会把 `/` 与 `-` 折成同一字符，
  // 只有 sessions-index 的 originalPath 能区分，不能被误迁。
  const unrelatedPath = `${sourcePath}-other`
  const unrelatedDir = join(claudeRoot, 'projects', claudeProjectDirName(unrelatedPath))
  await mkdir(unrelatedDir, { recursive: true })
  await writeFile(join(unrelatedDir, 'sessions-index.json'), JSON.stringify({ version: 1, originalPath: unrelatedPath, entries: [] }, null, 2) + '\n')
  await writeFile(join(unrelatedDir, 'y.jsonl'), JSON.stringify({ cwd: unrelatedPath, message: 'keep' }) + '\n')

  const live = []
  // 只有 status === 'running' 的 attach 会话挡迁移；不在表里的当作已加载但空闲。
  const agentStatus = new Map()
  const ctx = {
    get(key) {
      if (key === 'workspaceRegistry') return registry
      if (key === 'sessions') return { list: () => live }
      if (key === 'agents') return { get: id => agentStatus.get(id) }
      if (key === 'sessionPersistence') return { config: { root: sessionsRoot } }
      if (key === 'storageDomain') {
        return { get: name => (name === 'workspace' ? { table: () => table } : undefined) }
      }
      return undefined
    },
  }
  const port = createWorkspaceRecords(ctx, { home })
  const workspaceMove = createWorkspaceMove(port, { enabled: { get: () => workspaceEnabled } })
  let running = []
  let runningChecked = true
  const options = {
    home,
    detectRunning: async () => (runningChecked ? { checked: true, harnesses: [...running] } : { checked: false, reason: 'process-list-unavailable', harnesses: [] }),
    stamp: () => 'stamp-tree',
  }
  const tree = createWorkspaceTreeMove(port, { enabled: { get: () => true } }, options)
  return {
    base, sessionsRoot, home, sourcePath, childPath, deepPath, targetPath, renamedPath, toPath, childToPath,
    records, entities, registry, live, agentStatus, tree, workspaceMove, options, ctx, port, table,
    codexRoot, codexConfig, codexGlobals, claudeRoot, claudeProjectDir, unrelatedPath, unrelatedDir,
    setRunning(next) { running = next },
    setChecked(value) { runningChecked = value },
  }
}

test('路径规则：只映射整段前缀，Claude 目录名与父工作区口径正确', () => {
  assert.equal(remapPath('/a/b/c', '/a/b', '/x/y'), '/x/y/c')
  assert.equal(remapPath('/a/b', '/a/b', '/x/y'), '/x/y')
  assert.equal(remapPath('/a/bc', '/a/b', '/x/y'), undefined)
  assert.equal(remapPath('relative/b/c', '/a/b', '/x/y'), undefined)
  assert.equal(isSameOrInside('/a/b/c', '/a/b'), true)
  assert.equal(isSameOrInside('/a/b', '/a/b'), true)
  assert.equal(isSameOrInside('/a/bc', '/a/b'), false)
  assert.equal(samePath('/a/b/', '/a/b'), true)
  assert.equal(claudeProjectDirName('/Users/a b/c.d'), '-Users-a-b-c-d')
  assert.equal(owningParentFolder('/a/b/c', ['/a', '/a/b']), '/a/b')
  assert.equal(owningParentFolder('/a/bc', ['/a/b']), undefined)
})

test('JSON/TOML 重写只改路径字段和路径键，保留原格式', () => {
  const value = { cwd: '/old/p', note: 'mention /old/p in text', nested: { workingDirectory: '/old/p/sub', entries: [{ path: { path: '/old/p/a' } }] } }
  const next = remapPathFields(value, path => remapPath(path, '/old/p', '/new/p'))
  assert.equal(next.cwd, '/new/p')
  assert.equal(next.note, 'mention /old/p in text')
  assert.equal(next.nested.workingDirectory, '/new/p/sub')
  assert.equal(next.nested.entries[0].path.path, '/new/p/a')
  const all = remapAllPaths({ ['/old/p']: 1, other: { '/old/p/sub': true } }, path => remapPath(path, '/old/p', '/new/p'))
  assert.deepEqual(all, { ['/new/p']: 1, other: { ['/new/p/sub']: true } })
  const collisions = findMappedKeyCollisions({ '/old/p': 1, '/new/p': 2 }, path => remapPath(path, '/old/p', '/new/p'))
  assert.equal(collisions.length, 1)
  assert.equal(collisions[0].to, '/new/p')
  const toml = `[projects."/old/p"]\ntrust_level = "trusted"\n[hooks.state."/old/p/.codex/config.toml:post_tool_use:0:0"]\nenabled = true\nnote = "/old/p"\n`
  const rewritten = rewriteTomlPathHeaders(toml, path => remapPath(path, '/old/p', '/new/p'))
  assert.equal(rewritten.changedLines, 2)
  assert.match(rewritten.text, /\[projects\."\/new\/p"\]/)
  assert.match(rewritten.text, /\[hooks\.state\."\/new\/p\/\.codex/)
  assert.match(rewritten.text, /note = "\/old\/p"/, '值不碰，只有表头路径键')
  const lines = rewriteJsonLines('{"cwd":"/old/p"}\nBAD\n\n', line => line.includes('/old/p') ? JSON.stringify({ cwd: '/new/p' }) : line)
  assert.equal(lines.changedLines, 1)
  assert.equal(lines.text.split('\n')[1], 'BAD')
})

test('Codex 适配器：配置、全局 JSON、SQLite 与 rollout 都改到同一新路径', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'oh-my-dsh-codex-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const from = join(root, 'old', 'proj')
  const to = join(root, 'new', 'proj')
  const codex = join(root, '.codex')
  await mkdir(codex, { recursive: true })
  await mkdir(from, { recursive: true })
  const rollout = join(codex, 'rollout-a.jsonl')
  await writeFile(join(codex, 'config.toml'), `[projects."${from}"]\ntrust_level = "trusted"\n`)
  await writeFile(join(codex, '.codex-global-state.json'), JSON.stringify({ roots: [from], byKey: { [from]: 'label' } }))
  const gdb = new DatabaseSync(join(codex, '.codex-global-state.sqlite'))
  gdb.exec('CREATE TABLE settings (scope TEXT NOT NULL, key TEXT NOT NULL, value TEXT)')
  gdb.prepare('INSERT INTO settings VALUES (?, ?, ?)').run('global', 'saved', JSON.stringify({ root: from }))
  gdb.prepare('INSERT INTO settings VALUES (?, ?, ?)').run('global', 'other', 'untouched')
  gdb.close()
  const db = new DatabaseSync(join(codex, 'state_5.sqlite'))
  db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, cwd TEXT, rollout_path TEXT)')
  db.exec('CREATE TABLE project_roots (path TEXT)')
  db.prepare('INSERT INTO threads VALUES (?, ?, ?)').run('t1', from, rollout)
  db.prepare('INSERT INTO threads VALUES (?, ?, ?)').run('t2', from, rollout)
  db.prepare('INSERT INTO threads VALUES (?, ?, ?)').run('t3', '/different', '')
  db.prepare('INSERT INTO project_roots VALUES (?)').run(from)
  db.close()
  await writeFile(rollout, [
    JSON.stringify({ type: 'meta', payload: { cwd: from, note: `see ${from} text` } }),
    JSON.stringify({ type: 'event', payload: { text: 'plain words' } }),
  ].join('\n') + '\n')

  const plan = await planCodex({ home: root, fromPath: from, toPath: to })
  assert.equal(plan.exists, true)
  assert.equal(plan.sessions, 2)
  assert.equal(plan.files, 1)
  assert.ok(plan.settings >= 2)
  const tx = new FileTransaction(join(root, 'backup'))
  await tx.init()
  await plan.apply(tx)
  tx.commit()

  assert.match(await readFile(join(codex, 'config.toml'), 'utf8'), new RegExp(`\\[projects\\."${to.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')}"\\]`))
  const globals = JSON.parse(await readFile(join(codex, '.codex-global-state.json'), 'utf8'))
  assert.deepEqual(globals, { roots: [to], byKey: { [to]: 'label' } })
  const gdb2 = new DatabaseSync(join(codex, '.codex-global-state.sqlite'), { readOnly: true })
  const row = gdb2.prepare("SELECT value FROM settings WHERE key='saved'").get()
  const other = gdb2.prepare("SELECT value FROM settings WHERE key='other'").get()
  gdb2.close()
  assert.equal(JSON.parse(row.value).root, to)
  assert.equal(other.value, 'untouched')
  const db2 = new DatabaseSync(join(codex, 'state_5.sqlite'), { readOnly: true })
  assert.deepEqual(db2.prepare('SELECT cwd FROM threads WHERE id IN (\'t1\',\'t2\')').all().map(r => r.cwd), [to, to])
  assert.equal(db2.prepare("SELECT cwd FROM threads WHERE id='t3'").get().cwd, '/different')
  assert.equal(db2.prepare('SELECT path FROM project_roots').get().path, to)
  db2.close()
  const lines = (await readFile(rollout, 'utf8')).trim().split('\n').map(JSON.parse)
  assert.equal(lines[0].payload.cwd, to)
  assert.equal(lines[0].payload.note, `see ${from} text`)
  assert.deepEqual(lines[1], { type: 'event', payload: { text: 'plain words' } })

  // 目标路径键已经存在：再出现旧路径表头会产生重复 TOML 表，必须拒绝而不是写出坏配置。
  await writeFile(join(codex, 'config.toml'), `${await readFile(join(codex, 'config.toml'), 'utf8')}\n[projects."${from}"]\ntrust_level = "trusted"\n`)
  await assert.rejects(planCodex({ home: root, fromPath: from, toPath: to }), error => error.code === 'harness-conflict')
})

test('Claude Code 适配器：项目目录改名、索引与 history 同批更新，冲突要拒绝', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'oh-my-dsh-claude-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const from = join(root, 'old', 'proj')
  const to = join(root, 'new', 'proj')
  await mkdir(join(root, '.claude', 'projects', claudeProjectDirName(from)), { recursive: true })
  await mkdir(from, { recursive: true })
  const dirName = claudeProjectDirName(from)
  const projectDir = join(root, '.claude', 'projects', dirName)
  await writeFile(join(root, '.claude.json'), JSON.stringify({ projects: { [from]: { ok: true } } }, null, 2))
  await writeFile(join(projectDir, 'sessions-index.json'), JSON.stringify({ version: 1, originalPath: from, entries: [{ fullPath: join(projectDir, 'a.jsonl'), projectPath: from }] }, null, 2))
  await writeFile(join(projectDir, 'a.jsonl'), JSON.stringify({ cwd: from, live_cwd: join(from, 'sub'), message: 'keep' }) + '\n')
  await writeFile(join(root, '.claude', 'history.jsonl'), JSON.stringify({ project: from, display: 'hi' }) + '\n')
  const plan = await planClaude({ home: root, fromPath: from, toPath: to })
  assert.equal(plan.exists, true)
  assert.equal(plan.files, 1)
  assert.equal(plan.directories, 1)
  const tx = new FileTransaction(join(root, 'backup'))
  await tx.init()
  await plan.apply(tx)
  tx.commit()
  const newDirName = claudeProjectDirName(to)
  assert.equal(await exists(join(root, '.claude', 'projects', dirName)), false)
  const nextDir = join(root, '.claude', 'projects', newDirName)
  const index = JSON.parse(await readFile(join(nextDir, 'sessions-index.json'), 'utf8'))
  assert.equal(index.originalPath, to)
  assert.equal(index.entries[0].projectPath, to)
  assert.equal(index.entries[0].fullPath, join(nextDir, 'a.jsonl'))
  assert.deepEqual(JSON.parse((await readFile(join(nextDir, 'a.jsonl'), 'utf8')).trim()), { cwd: to, live_cwd: join(to, 'sub'), message: 'keep' })
  assert.deepEqual(JSON.parse((await readFile(join(root, '.claude.json'), 'utf8'))).projects, { [to]: { ok: true } })
  assert.equal(JSON.parse((await readFile(join(root, '.claude', 'history.jsonl'), 'utf8')).trim()).project, to)

  // 目标项目已经登记：拒绝，不改任何文件。
  await writeFile(join(root, '.claude.json'), JSON.stringify({ projects: { [from]: {}, [to]: {} } }))
  await assert.rejects(planClaude({ home: root, fromPath: from, toPath: to }), error => error.code === 'harness-conflict')
})

test('运行检测只认当前目录在源目录内（含子目录）的 Harness', async () => {
  const root = '/work/project'
  const processes = [
    { pid: 101, command: '/usr/local/bin/codex app-server' },
    { pid: 102, command: 'codex --help' },
    { pid: 103, command: '/opt/claude --resume' },
    { pid: 104, command: '/Applications/Codex.app/Contents/Frameworks/Codex Framework.framework/Versions/A/Codex' },
    { pid: 105, command: 'node /usr/local/lib/node_modules/opencode/bin/opencode.js' },
  ]
  const cwd = new Map([[101, join(root, 'packages', 'x')], [102, '/'], [103, '/'], [104, root], [105, undefined]])
  const result = await detectRunningHarnesses({
    roots: [root], platform: 'linux', processes, cwdOf: async pid => cwd.get(pid),
  })
  assert.equal(result.checked, true)
  assert.deepEqual(result.harnesses.map(item => [item.id, item.pid]), [['codex', 101]])
  assert.equal(harnessOfCommand('node /usr/local/lib/node_modules/opencode/bin/opencode.js')?.id, 'opencode')
  assert.equal(harnessOfCommand('Codex Framework.framework/Versions/A/Codex'), undefined)
  // Windows 上真实进程名带 .exe；不认就会漏掉「正在使用旧目录」的判断。
  assert.equal(harnessOfCommand('C:\\Program Files\\codex.exe app-server')?.id, 'codex')
  assert.equal(harnessOfCommand('C:\\Program Files\\Claude Code\\claude.exe --resume')?.id, 'claude-code')
  assert.equal(harnessOfCommand('C:\\tools\\opencode.exe run')?.id, 'opencode')
  assert.equal(harnessOfCommand('Google Chrome Helper --type=gpu-process --user-data-dir=/x/codex'), undefined)
  const unchecked = await detectRunningHarnesses({ roots: [root], text: async () => ({ ok: false, stdout: '' }) })
  assert.equal(unchecked.checked, false)
  assert.deepEqual(unchecked.harnesses, [])
})

test('FileTransaction：写、新建、改名都按逆序恢复，失败回滚后不留备份', async (t) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'oh-my-dsh-tx-')))
  t.after(() => rm(base, { recursive: true, force: true }))
  const file = join(base, 'a.txt')
  const created = join(base, 'new.txt')
  const dir = join(base, 'dir')
  await mkdir(dir)
  await writeFile(file, 'before')
  await writeFile(join(dir, 'inside'), 'inside')
  const tx = new FileTransaction(join(base, 'backup'))
  await tx.init()
  await tx.writeFile(file, 'after')
  await tx.writeFile(created, 'fresh')
  await tx.rename(dir, join(base, 'moved'))
  let undone = 0
  tx.addUndo(async () => { undone += 1; throw new Error('undo boom') })
  const errors = await tx.rollback()
  assert.equal(undone, 1)
  assert.equal(errors.length, 1)
  assert.equal(await readFile(file, 'utf8'), 'before')
  assert.equal(await exists(created), false)
  assert.equal(await exists(join(base, 'moved')), false)
  assert.equal(await readFile(join(dir, 'inside'), 'utf8'), 'inside')
})

test('工作区树预览：源与其已登记子工作区一起规划；运行中、活会话、目标和嵌套都拒绝', async (t) => {
  const f = await fixture(t)
  await f.tree.preview({ workspaceId: 'ws-src', targetWorkspaceId: 'ws-dst' }).then(preview => {
    assert.equal(preview.ok, true)
    assert.equal(preview.fromPath, f.sourcePath)
    assert.equal(preview.toPath, f.toPath)
    assert.deepEqual(preview.workspaces.map(item => [item.id, item.toPath, item.sessionCount]), [
      ['ws-src', f.toPath, 1], ['ws-child', f.childToPath, 1],
    ])
    // 2 个已登记会话 + 1 个未登记工作区、但位于源子树更深目录的会话。
    assert.equal(preview.sessionCount, 3)
    const dsh = preview.harnesses.find(item => item.id === 'dsh')
    assert.deepEqual({ sessions: dsh.sessions, settings: dsh.settings, directories: dsh.directories }, { sessions: 3, settings: 2, directories: 3 })
    assert.equal(preview.harnesses.find(item => item.id === 'codex').exists, true)
    assert.equal(preview.harnesses.find(item => item.id === 'claude-code').exists, true)
  })
  // 预览期间没有移动任何东西。
  assert.equal(await exists(f.sourcePath), true)

  f.setRunning([{ id: 'codex', name: 'Codex', pid: 4242, cwd: f.sourcePath }])
  const blocked = await f.tree.preview({ workspaceId: 'ws-src', targetWorkspaceId: 'ws-dst' })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.code, 'harness-running')
  assert.deepEqual(blocked.running, [{ id: 'codex', name: 'Codex', pid: 4242, cwd: f.sourcePath }])
  assert.equal(blocked.toPath, f.toPath)
  await assert.rejects(f.tree.move({ workspaceId: 'ws-src', targetWorkspaceId: 'ws-dst' }), error => error.code === 'harness-running')
  f.setRunning([])

  // 已加载但空闲（例如被定时任务唤醒过一次）不挡迁移，否则这种子树永远迁不走。
  f.live.push({ id: 'live-1', header: { cwd: join(f.childPath, 'deeper') } })
  assert.equal((await f.tree.preview({ workspaceId: 'ws-src', targetWorkspaceId: 'ws-dst' })).code, undefined)
  // 真在跑回合才拒绝，且名单里就是这个会话。
  f.agentStatus.set('live-1', { status: 'running' })
  const blockedLive = await f.tree.preview({ workspaceId: 'ws-src', targetWorkspaceId: 'ws-dst' })
  assert.equal(blockedLive.code, 'live-sessions')
  assert.deepEqual(blockedLive.sessionIds, ['live-1'])
  f.agentStatus.set('live-1', { status: 'idle' })
  f.live.length = 0

  const inside = await f.tree.preview({ workspaceId: 'ws-src', targetWorkspaceId: 'ws-child' })
  assert.equal(inside.code, 'target-inside-source')
  const same = await f.tree.preview({ workspaceId: 'ws-child', targetWorkspaceId: 'ws-child' })
  assert.equal(same.code, 'target-same')

  await mkdir(f.toPath)
  assert.equal((await f.tree.preview({ workspaceId: 'ws-src', targetWorkspaceId: 'ws-dst' })).code, 'target-exists')
  await rm(f.toPath, { recursive: true })
})

test('工作区树迁移成功：文件夹、DSH 记录/日志、Codex 与 Claude Code 都在同一批更新', async (t) => {
  const f = await fixture(t, { workspaceEnabled: false })
  // 有一个会话被加载着但空闲（定时任务唤醒过一次后就是这样）：迁移照做，
  // 但它的写句柄还钉着旧目录，报告里要点名，界面才能要求先重启 DSH。
  f.live.push({ id: 'session-a', header: { cwd: f.sourcePath } })
  f.live.push({ id: 'session-deep', header: { cwd: f.deepPath } })
  const report = await f.tree.move({ workspaceId: 'ws-src', targetWorkspaceId: 'ws-dst' })
  assert.equal(report.ok, true)
  assert.deepEqual(report.resident.sort(), ['session-a', 'session-deep'], '迁走的空闲会话要在报告里点名')
  assert.equal(report.fromPath, f.sourcePath)
  assert.equal(report.toPath, f.toPath)
  assert.equal(report.movedTotal, 3)
  // 有深层项目时内存索引要重启才重扫，不能报告已对齐。
  assert.equal(report.reindexed, false)
  assert.equal(report.backupDir, join(f.sessionsRoot, '..', 'backups', 'workspace-move', 'stamp-tree'))
  assert.equal(await exists(report.backupDir), true)
  assert.ok(report.bytes > 0)

  // 项目文件夹整个搬走，目标目录原本的东西还在。
  assert.equal(await exists(f.sourcePath), false)
  assert.equal(await readFile(join(f.toPath, 'README.md'), 'utf8'), 'alpha')
  assert.equal(await readFile(join(f.childToPath, 'child.txt'), 'utf8'), 'beta')
  assert.equal(await readFile(join(f.targetPath, 'keep.txt'), 'utf8'), 'target')

  // DSH 的两个工作区记录都指向新位置，内存索引与日志头部也一致。
  assert.equal(f.entities.get('ws-src').record.path, f.toPath)
  assert.equal(f.entities.get('ws-child').record.path, f.childToPath)
  assert.equal(f.registry.headers.get('session-a').cwd, f.toPath)
  assert.equal(f.registry.headers.get('session-b').cwd, f.childToPath)
  assert.equal(f.registry.sessionPaths.get('session-a'), f.toPath)
  assert.equal(f.registry.sessionPaths.get('session-b'), f.childToPath)
  assert.equal(await exists(projectDir(f.sessionsRoot, f.sourcePath)), false)
  const migrated = await import('../lib/base/workspace/core.js').then(m => m.collectProjectSessions(f.sessionsRoot, f.toPath))
  assert.deepEqual(migrated.sessions.map(session => session.id), ['session-a'])
  assert.equal(migrated.sessions[0].header.cwd, f.toPath)
  const migratedChild = await import('../lib/base/workspace/core.js').then(m => m.collectProjectSessions(f.sessionsRoot, f.childToPath))
  assert.deepEqual(migratedChild.sessions.map(session => session.id), ['session-b'])
  assert.equal(migratedChild.sessions[0].header.cwd, f.childToPath)
  // 没有独立工作区登记、但在源子树更深目录的会话也要跟着走，不能留在旧项目键。
  const migratedDeep = await import('../lib/base/workspace/core.js')
    .then(m => m.collectProjectSessions(f.sessionsRoot, join(f.childToPath, 'tools', 'deep')))
  assert.deepEqual(migratedDeep.sessions.map(session => session.id), ['session-deep'])
  assert.equal(migratedDeep.sessions[0].header.cwd, join(f.childToPath, 'tools', 'deep'))
  assert.equal(await exists(projectDir(f.sessionsRoot, f.deepPath)), false)

  // Codex。
  const config = await readFile(join(f.codexRoot, 'config.toml'), 'utf8')
  assert.ok(!config.includes(f.sourcePath))
  assert.match(config, new RegExp(`\\[projects\\."${f.toPath.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')}"\\]`))
  assert.match(config, new RegExp(`\\[hooks\\.state\\."${f.toPath.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')}/`))
  const globals = JSON.parse(await readFile(join(f.codexRoot, '.codex-global-state.json'), 'utf8'))
  assert.deepEqual(globals.workspaceRoots, [f.toPath])
  assert.equal(globals.nested.cwd, f.childToPath)
  assert.equal(globals.nested.note, 'keep me')

  // Claude Code：配置键、项目目录、索引与 history。
  const claude = JSON.parse(await readFile(join(f.home, '.claude.json'), 'utf8'))
  assert.deepEqual(Object.keys(claude.projects).sort(), [f.toPath, f.childToPath].sort())
  assert.equal(claude.keep, 'other')
  // `projects` 里不是路径字段的提示文本要原样保留，不能被当成路径整份重写。
  assert.equal(claude.projects[f.toPath].lastPrompt, `check ${f.sourcePath}/README.md`)
  const newClaudeDir = join(f.claudeRoot, 'projects', claudeProjectDirName(f.toPath))
  assert.equal(await exists(f.claudeProjectDir), false)
  assert.equal(await exists(newClaudeDir), true)
  const index = JSON.parse(await readFile(join(newClaudeDir, 'sessions-index.json'), 'utf8'))
  assert.equal(index.originalPath, f.toPath)
  assert.equal(index.entries[0].projectPath, f.toPath)
  assert.equal(index.entries[0].fullPath, join(newClaudeDir, 'x.jsonl'))
  assert.equal(JSON.parse((await readFile(join(newClaudeDir, 'x.jsonl'), 'utf8')).trim()).cwd, f.toPath)
  assert.equal(JSON.parse((await readFile(join(f.claudeRoot, 'history.jsonl'), 'utf8')).trim()).project, f.toPath)
  // 编码名相近但不是源子树的 Claude 项目必须原样保留：目录名编码有损，
  // 只有 sessions-index 的 originalPath 能证明归属。
  assert.equal(await exists(f.unrelatedDir), true)
  assert.equal(JSON.parse((await readFile(join(f.unrelatedDir, 'y.jsonl'), 'utf8')).trim()).cwd, f.unrelatedPath)

  // 备份保留有原文件。
  assert.equal(await exists(join(report.backupDir, 'harness-files', 'files')), true)
})

test('移动到目标文件夹：可改父目录与名字，目标由完整路径决定，不要求登记目标工作区', async (t) => {
  const f = await fixture(t)
  const expectedTo = f.renamedPath
  const expectedChild = join(expectedTo, 'packages', 'beta')
  const expectedDeep = join(expectedChild, 'tools', 'deep')

  const preview = await f.tree.preview({ workspaceId: 'ws-src', targetPath: expectedTo })
  assert.equal(preview.ok, true)
  assert.equal(preview.mode, 'path')
  assert.equal(preview.targetWorkspaceId, undefined)
  assert.equal(preview.targetTitle, 'alpha-renamed')
  assert.equal(preview.targetPath, expectedTo)
  assert.equal(preview.fromPath, f.sourcePath)
  assert.equal(preview.toPath, expectedTo)
  assert.deepEqual(preview.workspaces.map(item => [item.id, item.toPath]), [
    ['ws-src', expectedTo], ['ws-child', expectedChild],
  ])
  assert.equal(preview.sessionCount, 3, '深层未登记项目的会话也算进预览')
  assert.equal(await exists(f.sourcePath), true, '预览不搬目录')

  // 校验：同一路径、已有目标、放进自己的子目录、缺父目录、相对路径都不能开始。
  assert.equal((await f.tree.preview({ workspaceId: 'ws-src', targetPath: f.sourcePath })).code, 'target-same')
  const taken = join(dirname(f.sourcePath), 'taken')
  await mkdir(taken)
  assert.equal((await f.tree.preview({ workspaceId: 'ws-src', targetPath: taken })).code, 'target-exists')
  assert.equal((await f.tree.preview({ workspaceId: 'ws-src', targetPath: join(f.sourcePath, 'inside') })).code, 'target-inside-source')
  assert.equal((await f.tree.preview({ workspaceId: 'ws-src', targetPath: join(f.base, 'missing', 'x') })).code, 'target-missing')
  assert.equal((await f.tree.preview({ workspaceId: 'ws-src', targetPath: 'relative/x' })).code, 'target-relative')
  assert.equal((await f.tree.preview({ workspaceId: 'ws-src', targetPath: expectedTo, targetWorkspaceId: 'ws-dst' })).code, 'invalid-request')

  const report = await f.tree.move({ workspaceId: 'ws-src', targetPath: expectedTo })
  assert.equal(report.ok, true)
  assert.equal(report.mode, 'path')
  assert.equal(report.targetWorkspaceId, undefined)
  assert.equal(report.targetTitle, 'alpha-renamed')
  assert.equal(report.targetPath, expectedTo)
  assert.equal(report.toPath, expectedTo)
  assert.equal(report.movedTotal, 3)
  assert.equal(report.reindexed, false)
  assert.equal(await exists(f.sourcePath), false)
  assert.equal(await exists(expectedTo), true)
  assert.equal(f.entities.get('ws-src').record.path, expectedTo)
  assert.equal(f.entities.get('ws-child').record.path, expectedChild)
  assert.equal(await exists(projectDir(f.sessionsRoot, f.deepPath)), false)
  const deep = await import('../lib/base/workspace/core.js')
    .then(m => m.collectProjectSessions(f.sessionsRoot, expectedDeep))
  assert.deepEqual(deep.sessions.map(session => session.id), ['session-deep'])
  assert.equal(deep.sessions[0].header.cwd, expectedDeep)
  const codexConfig = await readFile(join(f.codexRoot, 'config.toml'), 'utf8')
  assert.ok(!codexConfig.includes(f.sourcePath))
  assert.match(codexConfig, /alpha-renamed/)
  const claude = JSON.parse(await readFile(join(f.home, '.claude.json'), 'utf8'))
  assert.deepEqual(Object.keys(claude.projects).sort(), [expectedTo, expectedChild].sort())
  // 目标工作区没有被误当成挂载点。
  assert.equal(await exists(f.targetPath), true)
  assert.equal(f.entities.get('ws-dst').record.path, f.targetPath)
})

test('工作区树迁移中段失败：文件夹搬回、已迁的 DSH 记录反向迁、外部文件回滚', async (t) => {
  const f = await fixture(t)
  const beforeConfig = await readFile(join(f.codexRoot, 'config.toml'), 'utf8')
  const beforeClaude = await readFile(join(f.home, '.claude.json'), 'utf8')
  await writeDshSession(f.sessionsRoot, f.childToPath, 'unrelated')
  const originalTarget = projectDir(f.sessionsRoot, f.childToPath)
  const originalLog = join(originalTarget, 'unrelated', 'session.v4.jsonl.zstd')
  const originalData = await readFile(originalLog)
  await writeFile(join(projectDir(f.sessionsRoot, f.childPath), 'notes'), 'keep')
  const update = f.table.update
  f.table.update = async (id, patch) => {
    if (id === 'ws-src') throw new Error('boom after child')
    await update(id, patch)
  }
  await assert.rejects(f.tree.move({ workspaceId: 'ws-src', targetWorkspaceId: 'ws-dst' }), error => error.message === 'boom after child')

  assert.equal(await exists(f.sourcePath), true)
  assert.equal(await exists(f.toPath), false)
  assert.equal(await exists(join(f.sourcePath, 'README.md')), true)
  assert.equal(f.entities.get('ws-src').record.path, f.sourcePath)
  assert.equal(f.entities.get('ws-child').record.path, f.childPath)
  assert.equal(f.registry.headers.get('session-a').cwd, f.sourcePath)
  assert.equal(f.registry.headers.get('session-b').cwd, f.childPath)
  assert.equal(await exists(projectDir(f.sessionsRoot, f.sourcePath)), true)
  assert.equal(await exists(projectDir(f.sessionsRoot, f.childPath)), true)
  assert.equal(await exists(projectDir(f.sessionsRoot, f.toPath)), false)
  assert.deepEqual(await readdir(originalTarget), ['unrelated'])
  assert.deepEqual(await readFile(originalLog), originalData)
  assert.deepEqual((await readdir(projectDir(f.sessionsRoot, f.childPath))).sort(), ['notes', 'session-b'])
  assert.equal(await readFile(join(f.codexRoot, 'config.toml'), 'utf8'), beforeConfig)
  assert.equal(await readFile(join(f.home, '.claude.json'), 'utf8'), beforeClaude)
})

test('工作区树端口：harness 清单与拒绝原因走稳定 code；关闭后预览不工作', async (t) => {
  const f = await fixture(t)
  const off = createWorkspaceTreeMove(f.port, { enabled: { get: () => false } }, f.options)
  assert.equal((await off.preview({ workspaceId: 'ws-src', targetWorkspaceId: 'ws-dst' })).code, 'disabled')
  await assert.rejects(off.move({ workspaceId: 'ws-src', targetWorkspaceId: 'ws-dst' }), error => error.code === 'disabled')
  assert.equal((await f.tree.preview({ workspaceId: 'missing', targetWorkspaceId: 'ws-dst' })).code, 'unknown-workspace')
  f.setChecked(false)
  const unchecked = await f.tree.preview({ workspaceId: 'ws-src', targetWorkspaceId: 'ws-dst' })
  assert.equal(unchecked.runningChecked, false)
  assert.equal(unchecked.runningReason, 'process-list-unavailable')
  assert.equal(unchecked.ok, true)
})

test('Windows 盘符、网络共享、带引号的进程名以及根目录拼接遵守相同路径规则', async () => {
  const { childPath } = await import('../lib/workspace-tree-move/paths.js')
  const { mentionsPath } = await import('../lib/workspace-tree-move/harness-util.js')
  assert.equal(childPath('/', 'work'), '/work')
  assert.equal(childPath('C:\\', 'work'), 'C:\\work')
  assert.equal(isSameOrInside('C:\\PROJECT', 'c:\\project'), true)
  assert.equal(isSameOrInside('\\\\Server\\Share\\project', '\\\\server\\share'), true)
  assert.equal(mentionsPath(JSON.stringify({ cwd: 'C:\\PROJECT' }), 'c:\\project'), true)
  const result = await detectRunningHarnesses({
    platform: 'win32', roots: ['C:\\project'],
    processes: [{ pid: 124, command: '"C:\\Program Files\\Codex\\codex.exe" app-server' }],
  })
  assert.equal(result.harnesses[0]?.id, 'codex')
})

test('配置和历史只改路径字段，保留提示词、无关表头、注释和未变化行', async t => {
  const f = await fixture(t)
  const from = f.sourcePath
  const to = join(f.targetPath, "O'Brien")
  const config = join(f.codexRoot, 'config.toml')
  const history = join(f.claudeRoot, 'history.jsonl')
  const original = `[other."${from}"]\n[projects.'${from}'] # "${from}"\n`
  await writeFile(config, original)
  const other = ' { "messages": [ "unchanged" ] }\r\n'
  await writeFile(history, other + JSON.stringify({ project: from }) + '\r\n')
  const globals = join(f.codexRoot, '.codex-global-state.json')
  const prompt = from + '/src 请看一下'
  await writeFile(globals, JSON.stringify({ roots: [from], 'prompt-history': [prompt] }))
  const claude = join(f.home, '.claude.json')
  await writeFile(claude, JSON.stringify({ githubRepoPaths: { repo: [from] }, lastPrompt: prompt }))

  await f.tree.move({ workspaceId: 'ws-src', targetPath: to })
  assert.equal(await readFile(config, 'utf8'), `[other."${from}"]\n[projects."${to}"] # "${from}"\n`)
  assert.deepEqual(JSON.parse(await readFile(globals)), { roots: [to], 'prompt-history': [prompt] })
  assert.deepEqual(JSON.parse(await readFile(claude)), { githubRepoPaths: { repo: [to] }, lastPrompt: prompt })
  assert.equal(await readFile(history, 'utf8'), other + JSON.stringify({ project: to }) + '\r\n')
})

test('目标 TOML 表头的引号、空格和注释不同也拒绝合并', async t => {
  const f = await fixture(t)
  await writeFile(join(f.codexRoot, 'config.toml'), f.codexConfig + `[ projects . '${f.toPath}' ] # target\n`)
  const preview = await f.tree.preview({ workspaceId: 'ws-src', targetWorkspaceId: 'ws-dst' })
  assert.equal(preview.code, 'harness-conflict')
})

test('目录和文件夹操作共用迁移互斥，失败释放后能再次执行', async t => {
  const f = await fixture(t, { workspaceEnabled: true })
  // Cordis 对可追踪的服务每次读取都可能返回新代理。互斥范围属于持久化根。
  const original = f.ctx.get
  f.ctx.get = key => key === 'workspaceRegistry' ? new Proxy(f.registry, {}) : original(key)
  const tree = createWorkspaceTreeMove(f.port, {}, {
    ...f.options,
    detectRunning: async () => {
      await assert.rejects(f.workspaceMove.move({ workspaceId: 'ws-src', targetPath: f.targetPath }), /另一个工作区正在迁移/)
      throw new Error('detection failed')
    },
  })
  const request = { workspaceId: 'ws-src', targetWorkspaceId: 'ws-dst' }
  await assert.rejects(tree.move(request), /detection failed/)
  assert.equal((await f.tree.move(request)).ok, true)
})

test('规划后配置或数据库被其他写入者更新，撤销本次改动并保留外部更新', async t => {
  const f = await fixture(t)
  const request = { home: f.home, fromPath: f.sourcePath, toPath: f.toPath }
  const globals = join(f.codexRoot, '.codex-global-state.json')
  const config = join(f.codexRoot, 'config.toml')
  const plan = await planCodex(request)
  await writeFile(globals, '{"roots":["/changed"]}')
  const tx = new FileTransaction(join(f.base, 'tx'))
  await tx.init()
  await assert.rejects(plan.apply(tx), /变更/)
  assert.deepEqual(await tx.rollback(), [])
  assert.equal(await readFile(globals, 'utf8'), '{"roots":["/changed"]}')
  assert.equal(await readFile(config, 'utf8'), f.codexConfig)

  const db = new DatabaseSync(join(f.codexRoot, 'state_5.sqlite'))
  t.after(() => db.close())
  db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, cwd TEXT)')
  db.prepare('INSERT INTO threads VALUES (?, ?)').run('one', f.sourcePath)
  const next = await planCodex(request)
  db.prepare('UPDATE threads SET cwd = ?').run('/other')
  const tx2 = new FileTransaction(join(f.base, 'tx2'))
  await tx2.init()
  await assert.rejects(next.apply(tx2), /变更/)
  assert.deepEqual(await tx2.rollback(), [])
  assert.equal(db.prepare('SELECT cwd FROM threads').get().cwd, '/other')
  assert.equal(await readFile(config, 'utf8'), f.codexConfig)
})

test('外部程序改写了已迁移配置时，回滚保留外部版本和原件备份', async t => {
  const f = await fixture(t)
  const file = join(f.codexRoot, 'config.toml')
  const tx = new FileTransaction(join(f.base, 'rollback'))
  await tx.init()
  await tx.writeFile(file, 'intermediate')
  await writeFile(file, 'concurrent update')
  const errors = await tx.rollback()
  assert.match(errors[0], /变更/)
  assert.equal(await readFile(file, 'utf8'), 'concurrent update')
  assert.equal(await readFile(join(tx.backupDir, 'files', '0001-config.toml'), 'utf8'), f.codexConfig)
})

test('只读检查期间关闭文件夹迁移开关，执行取消且不移动项目或改写第三方配置', async t => {
  const f = await fixture(t)
  const section = { enabled: true }
  const tree = createWorkspaceTreeMove(f.port, section, {
    ...f.options,
    async detectRunning() {
      section.enabled = false
      return { checked: true, harnesses: [] }
    },
  })
  await assert.rejects(tree.move({ workspaceId: 'ws-src', targetWorkspaceId: 'ws-dst' }),
    error => error.code === 'disabled')
  assert.equal(await exists(f.sourcePath), true)
  assert.equal(await exists(f.toPath), false)
  assert.equal(await readFile(join(f.codexRoot, 'config.toml'), 'utf8'), f.codexConfig)
})

test('文件夹迁移在异步检测期间卸载，晚到的请求无法移动原件', async t => {
  const f = await fixture(t)
  const tree = createWorkspaceTreeMove(f.port, {}, {
    ...f.options,
    async detectRunning() {
      f.port.dispose()
      return { checked: true, harnesses: [] }
    },
  })
  await assert.rejects(tree.move({ workspaceId: 'ws-src', targetWorkspaceId: 'ws-dst' }), error => error.code === 'disabled')
  assert.equal(await exists(f.sourcePath), true)
  assert.equal(await exists(f.toPath), false)
  assert.equal(await readFile(join(f.codexRoot, 'config.toml'), 'utf8'), f.codexConfig)
})
