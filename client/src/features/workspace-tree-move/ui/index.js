import { moveActions } from '../logic/move.js'
import { React, h, createRoot } from '../../../base/platform/host.js'
import { format } from '../../../base/text.js'
import { treeBaseName, treeSamePath, treeChildPath, treeIsInside, workspaceParentMap } from '../../../base/paths.js'

const WORKSPACE_TREE_NS = 'oh-my-dsh.workspace-tree'
const workspaceTreeZh = {
  'menu.moveFolder': '移动到目标文件夹…',
  'hint.move': '松手后确认把「{title}」迁到「{target}」目录下',
  'hint.inside': '不能把「{title}」移进它自己的子目录',
  'dialog.checking': '正在检查路径和运行中的 Harness…',
  'dialog.title': '迁移「{title}」到「{target}」目录下？',
  'dialog.folderTitle': '移动「{title}」到目标文件夹',
  'dialog.folderHint': '改「文件夹名称」就是重命名；换一个父文件夹就是移动。目标路径必须尚不存在。',
  'dialog.currentPath': '当前路径',
  'dialog.parentPath': '目标父文件夹',
  'dialog.folderName': '文件夹名称',
  'dialog.parentPlaceholder': '例如 /Users/you/src',
  'dialog.folderNamePlaceholder': '例如 my-project',
  'dialog.browse': '浏览…',
  'dialog.pickFailed': '选择文件夹失败：{error}',
  'dialog.check': '检查并继续',
  'dialog.folderInvalid': '请填写目标父文件夹和单个文件夹名称，名称不能含路径分隔符或是 .、..。',
  'dialog.folderPreviewTitle': '把「{title}」移到这个目标文件夹？',
  'dialog.paths': '项目文件夹会整体移动，旧路径不再保留。',
  'dialog.targetPath': '目标完整路径',
  'dialog.warning': '旧会话记录会保留在备份目录。迁移失败时会尝试回滚。',
  'dialog.harnesses': '将同步的 Harness',
  'dialog.close': '关闭',
  'dialog.cancel': '取消',
  'dialog.confirm': '迁移到这个目录',
  'dialog.moving': '正在迁移…',
  'dialog.recheck': '重新检测',
  'dialog.runningTitle': '有第三方 Harness 正在使用这个工作区',
  'dialog.runningLine': '{name}（PID {pid}）',
  'dialog.runningHint': '请先关闭它们，再重新检测；迁移期间不要有进程在旧目录里读写。',
  'dialog.unchecked': '无法确认第三方 Harness 是否在运行（{reason}）。请自行确认 Codex 与 Claude Code 已关闭。',
  'dialog.failedTitle': '无法迁移',
  'dialog.successTitle': '已迁移到新目录',
  'dialog.successMoved': '已迁移 {n} 条 DSH 会话记录。',
  'dialog.successBackup': '备份目录：',
  'dialog.successRestart': '重启 DSH 后工作区树与历史索引会按新路径重建。',
  'dialog.successResident': '有 {n} 个 DSH 会话已加载但当时空闲（例如被定时任务唤醒过）。它们的写句柄还指着旧目录，重启 DSH 之前在这些会话里发消息会写不进日志。',
  'dialog.successHarness': 'Codex 与 Claude Code 重新打开后会按新路径读取记录。',
  'dialog.skipped': '另有 {n} 条会话因为目标目录已有同 id 记录没有迁移，原记录在备份里。',
  'dialog.done': '完成',
  'dialog.detail': '将更新 {n} 个工作区、{sessions} 条会话（含子工作区与更深的项目目录）。',
  'harness.dsh': 'DSH',
  'harness.codex': 'Codex',
  'harness.claude-code': 'Claude Code',
  'harness.none': '没有发现需要同步的路径设置',
  'count.sessions': '{n} 条会话',
  'count.settings': '{n} 项设置',
  'count.files': '{n} 个文件',
  'count.directories': '{n} 个目录',
  'count.skip': '未发现记录',
  'code.disabled': '工作区文件夹迁移已在设置里关闭。',
  'code.unavailable': '当前部署无法迁移工作区文件夹。',
  'code.unknown-workspace': '找不到这个工作区，可能已经被删除。',
  'code.invalid-request': '缺少工作区参数。',
  'code.invalid-source': '不能迁移这个源目录。',
  'code.source-missing': '源项目目录已经不存在。',
  'code.target-missing': '目标父目录或目标目录不存在。',
  'code.target-relative': '目标文件夹必须是绝对路径。',
  'code.invalid-target': '目标文件夹不是有效的目录名。',
  'code.target-not-directory': '目标路径不是目录。',
  'code.target-same': '目标路径就是当前目录，或这个工作区已经位于目标工作区树中。',
  'code.target-inside-source': '不能把工作区移进它自己的子目录。',
  'code.target-exists': '目标路径已经存在，请换一个文件夹名称或先移走它。',
  'code.target-owned': '新路径已经属于另一个工作区。',
  'code.target-cross-device': '项目目录与目标不在同一个文件系统，请先把目录放到目标所在磁盘再迁移。',
  'code.live-sessions': '这个工作区树里还有 DSH 会话正在跑（或刚被唤醒还没结束），等它们结束再迁移。',
  'code.harness-running': '检测到第三方 Harness 正在使用这个工作区，请先关闭。',
  'code.harness-conflict': '目标路径在第三方 Harness 中已有记录：{message}',
  'code.io': '迁移失败：{message}',
}
const workspaceTreeEn = {
  'menu.moveFolder': 'Move to target folder…',
  'hint.move': 'Release to migrate “{title}” under “{target}”',
  'hint.inside': '“{title}” cannot move inside its own subdirectory',
  'dialog.checking': 'Checking paths and running harnesses…',
  'dialog.title': 'Migrate “{title}” under “{target}”?',
  'dialog.folderTitle': 'Move “{title}” to a target folder',
  'dialog.folderHint': 'Change the folder name to rename it, or choose another parent folder to move it. The target path must not exist yet.',
  'dialog.currentPath': 'Current path',
  'dialog.parentPath': 'Target parent folder',
  'dialog.folderName': 'Folder name',
  'dialog.parentPlaceholder': 'For example /Users/you/src',
  'dialog.folderNamePlaceholder': 'For example my-project',
  'dialog.browse': 'Browse…',
  'dialog.pickFailed': 'Could not choose a folder: {error}',
  'dialog.check': 'Check and continue',
  'dialog.folderInvalid': 'Enter a parent path and a single folder name without separators. The name cannot be . or ..',
  'dialog.folderPreviewTitle': 'Move “{title}” to this target folder?',
  'dialog.paths': 'The entire project folder will move. The old path will no longer exist.',
  'dialog.targetPath': 'Full target path',
  'dialog.warning': 'Old session records are backed up. If the move fails, the plugin will attempt to roll it back.',
  'dialog.harnesses': 'Harnesses to update',
  'dialog.close': 'Close',
  'dialog.cancel': 'Cancel',
  'dialog.confirm': 'Migrate here',
  'dialog.moving': 'Migrating…',
  'dialog.recheck': 'Check again',
  'dialog.runningTitle': 'A third-party harness is using this workspace',
  'dialog.runningLine': '{name} (PID {pid})',
  'dialog.runningHint': 'Close it first and check again; no process should read or write the old directory during the move.',
  'dialog.unchecked': 'Could not confirm whether a third-party harness is running ({reason}). Make sure Codex and Claude Code are closed.',
  'dialog.failedTitle': 'Cannot migrate',
  'dialog.successTitle': 'Migrated to the new directory',
  'dialog.successMoved': 'Moved {n} DSH conversation records.',
  'dialog.successBackup': 'Backup directory:',
  'dialog.successRestart': 'Restart DSH so the workspace tree and history index rebuild on the new path.',
  'dialog.successResident': '{n} DSH conversations were loaded but idle (for example, woken up by a scheduled task). Their write handles still point at the old directory, so sending a message there before restarting DSH cannot be written to the log.',
  'dialog.successHarness': 'Reopen Codex and Claude Code to read records from the new path.',
  'dialog.skipped': '{n} conversations stayed put because the destination already had their id; the old records are in the backup.',
  'dialog.done': 'Done',
  'dialog.detail': '{n} workspaces and {sessions} conversations will be updated, including child workspaces and deeper project directories.',
  'harness.dsh': 'DSH',
  'harness.codex': 'Codex',
  'harness.claude-code': 'Claude Code',
  'harness.none': 'No path settings needed updating',
  'count.sessions': '{n} conversations',
  'count.settings': '{n} settings',
  'count.files': '{n} files',
  'count.directories': '{n} directories',
  'count.skip': 'No records found',
  'code.disabled': 'Workspace folder moves are off in settings.',
  'code.unavailable': 'This deployment cannot move workspace folders.',
  'code.unknown-workspace': 'That workspace no longer exists.',
  'code.invalid-request': 'A workspace id is missing.',
  'code.invalid-source': 'This source directory cannot be migrated.',
  'code.source-missing': 'The source project directory no longer exists.',
  'code.target-missing': 'The target parent or target directory does not exist.',
  'code.target-relative': 'The target folder must be an absolute path.',
  'code.invalid-target': 'The target folder does not have a valid folder name.',
  'code.target-not-directory': 'The target path is not a directory.',
  'code.target-same': 'The target path is the current directory, or this workspace already sits directly in that workspace tree.',
  'code.target-inside-source': 'A workspace cannot move inside its own subdirectory.',
  'code.target-exists': 'The target path already exists. Choose another folder name or move it away first.',
  'code.target-owned': 'The new path already belongs to another workspace.',
  'code.target-cross-device': 'The project folder and the destination are on different filesystems. Move the folder onto the destination disk first.',
  'code.live-sessions': 'DSH conversations are still running in this workspace tree. Close them, then migrate.',
  'code.harness-running': 'A third-party harness is using this workspace. Close it first.',
  'code.harness-conflict': 'The target path already exists in a third-party harness: {message}',
  'code.io': 'Migration failed: {message}',
}
const WORKSPACE_TREE_WORKSPACE = '[data-row-key^="workspace:"]'
/** 从事件目标找到所在工作区树的工作区行；嵌套组优先取最近的那一个。 */
function workspaceRowAt(target) {
  if (target === null || typeof target !== 'object' || typeof target.closest !== 'function') return null
  const own = target.closest(WORKSPACE_TREE_WORKSPACE)
  if (own !== null) return own
  // 组的直接容器带 `--dsh-workspace-indent`（宿主为缩进层级写的样式变量）。
  // 只在这层里找本组的工作区行，绝不一路爬到整个应用根——输入框所在的主
  // 区域也能通过共同祖先“找到”侧栏，那样会把拖进输入框误当成拖到树上。
  let element = target
  while (element !== null && element !== undefined) {
    const style = typeof element.getAttribute === 'function' ? element.getAttribute('style') ?? '' : ''
    if (style.includes('--dsh-workspace-indent') && typeof element.querySelector === 'function') {
      return element.querySelector(WORKSPACE_TREE_WORKSPACE)
    }
    element = element.parentElement
  }
  return null
}
function workspaceIdOfRow(row) {
  const key = row.getAttribute?.('data-row-key')
  if (typeof key !== 'string' || !key.startsWith('workspace:')) return undefined
  const id = key.slice('workspace:'.length)
  return id === '' ? undefined : id
}

/**
 * 注册工作区树拖动。数据从宿主公开的 workspaces 快照读取；开关在每次拖动
 * 与设置页里都检查，关掉后这里完全不动宿主的拖动行为。
 */
export function registerWorkspaceTreeMove(ctx, settings, sidebar, workspace, createDialog) {
  ctx.effect(
    () => ctx.locale.register(WORKSPACE_TREE_NS, { zh: workspaceTreeZh, en: workspaceTreeEn }),
    'oh-my-dsh: workspace tree move dictionaries',
  )
  const translate = ctx.locale.bind(WORKSPACE_TREE_NS)
  // 菜单在浮层之外，只能通过这个控制器把「选中的工作区」交给同一套对话框。
  const control = { openFolder: null }
  ctx.effect(
    () => installWorkspaceTreeDrag(settings, sidebar, workspace, createDialog, translate, control),
    'oh-my-dsh: workspace tree drag target',
  )
  ctx.withMenus(menuCtx => {
    if (typeof menuCtx.contextMenus?.register !== 'function') return
    menuCtx.effect(() => menuCtx.contextMenus.register({
      id: 'oh-my-dsh.workspace-folder',
      target: 'workspace',
      order: 150,
      resolve: ({ workspaceId, path, displayTitle }) => {
        if (!settings.enabled('workspaceTreeMove')) return []
        if (typeof workspaceId !== 'string' || workspaceId === '') return []
        if (typeof path !== 'string' || path === '') return []
        return [{
          id: 'move-to-folder',
          label: translate('menu.moveFolder'),
          run: () => control.openFolder?.({ workspaceId, path, title: displayTitle ?? workspaceId }),
        }]
      },
    }), 'oh-my-dsh: workspace folder menu')
  })
}

/**
 * 全页面只装一套拖动监听与一个浮层；所有交互都在这里。
 * @param ctx 已激活的客户端上下文。
 * @param tr 本功能字典。
 */
function installWorkspaceTreeDrag(settings, sidebar, workspace, createDialog, tr, control) {
  if (typeof document === 'undefined' || document.body === undefined
    || typeof document.body.appendChild !== 'function' || typeof document.createElement !== 'function') {
    return () => {}
  }
  let disposed = false
  if (typeof createRoot !== 'function') return () => {}

  let view = null
  let setView = () => {}
  let drag = null
  let targetRow = null
  let disposedRoot = null

  function show(next) {
    if (disposed) return
    view = next
    setView(next)
  }
  function clearTarget() {
    if (targetRow !== null) {
      targetRow.classList.remove('omd-wtTarget')
      targetRow = null
    }
  }
  function highlight(row) {
    if (targetRow === row) return
    clearTarget()
    targetRow = row
    row.classList.add('omd-wtTarget')
  }
  function clearDrag() {
    drag = null
    clearTarget()
  }

  const workspaceItems = sidebar.items
  function itemOf(id) {
    return workspaceItems().find(item => item.workspaceId === id)
  }
  const enabledNow = () => settings.enabled('workspaceTreeMove')

  /**
   * 落点分为：同树重排（交给 DSH，不管）、跨树可迁移、以及无效的阻塞。
   * 返回 null 表示指针不在任何工作区树上。
   */
  function candidateFor(source, eventTarget) {
    const row = workspaceRowAt(eventTarget)
    if (row === null) return null
    const targetId = workspaceIdOfRow(row)
    if (targetId === undefined || targetId === source.id) return { kind: 'ignore' }
    const items = workspaceItems()
    const target = items.find(item => item.workspaceId === targetId)
    if (target === undefined || target.path === undefined) return null
    const parents = workspaceParentMap(items)
    if (parents.get(targetId) === parents.get(source.id)) return { kind: 'ignore' }
    if (treeIsInside(target.path, source.path)) {
      return { kind: 'blocked', code: 'target-inside-source', title: source.title, targetTitle: target.title, targetId, row }
    }
    const toPath = treeChildPath(target.path, treeBaseName(source.path))
    if (treeSamePath(toPath, source.path)) return { kind: 'ignore' }
    return {
      kind: 'nest', targetId, row, toPath,
      title: source.title, targetTitle: target.title ?? target.workspaceId,
    }
  }

  function rememberDrag(event) {
    if (!enabledNow()) return
    const target = event.target
    const row = target?.closest?.('[data-row-key]')
    const key = row?.getAttribute?.('data-row-key') ?? ''
    if (!key.startsWith('workspace:')) {
      drag = null
      return
    }
    const id = key.slice('workspace:'.length)
    const item = itemOf(id)
    if (item === undefined || item.path === undefined) {
      drag = null
      return
    }
    clearTarget()
    drag = { id, title: item.title ?? item.workspaceId, path: item.path, armed: null }
  }

  function onDragStart(event) {
    if (disposed || (view && view.kind !== 'hint')) return
    clearDrag()
    show(null)
    rememberDrag(event)
  }

  function onDragOver(event) {
    if (disposed || drag === null) return
    if (!enabledNow()) {
      clearDrag()
      if (view?.kind === 'hint') show(null)
      return
    }
    const candidate = candidateFor(drag, event.target)
    if (candidate === null) {
      drag.armed = null
      clearTarget()
      if (view?.kind === 'hint') show(null)
      return
    }
    if (candidate.kind === 'ignore') {
      // 同父级的工作区重排是 DSH 原生能力，不能抢它的 dragover。
      drag.armed = null
      clearTarget()
      if (view?.kind === 'hint') show(null)
      return
    }
    event.preventDefault()
    event.stopPropagation()
    try {
      if (event.dataTransfer !== null && event.dataTransfer !== undefined) event.dataTransfer.dropEffect = 'move'
    } catch {
      // 某些测试替身的 dataTransfer 是只读对象；不写它也能走。
    }
    if (candidate.kind === 'blocked') {
      drag.armed = candidate
      highlight(candidate.row)
      show({ kind: 'hint', tone: 'warn', text: format(tr('hint.inside'), { title: candidate.title }) })
      return
    }
    drag.armed = candidate
    highlight(candidate.row)
    show({
      kind: 'hint', tone: 'info',
      text: format(tr('hint.move'), { title: candidate.title, target: candidate.targetTitle }),
    })
  }

  function onDrop(event) {
    if (disposed || drag === null || drag.armed === null) return
    // 最后一次 dragover 之后指针可能已移到同级行或输入框。按真实落点决定归属。
    const candidate = enabledNow() ? candidateFor(drag, event.target) : null
    const source = drag
    clearDrag()
    if (view?.kind === 'hint') show(null)
    if (candidate === null || candidate.kind === 'ignore') return
    event.preventDefault()
    event.stopPropagation()
    if (candidate.kind === 'blocked') {
      show({ kind: 'failed', code: candidate.code, detail: { title: candidate.title, targetTitle: candidate.targetTitle } })
      return
    }
    openPreview(source.id, candidate.targetId, source.title, candidate.targetTitle)
  }

  function onDragEnd(event) {
    if (disposed) return
    if (!enabledNow()) {
      clearDrag()
      if (view?.kind === 'hint') show(null)
      return
    }
    if (drag !== null && drag.armed !== null) {
      const source = drag
      const candidate = drag.armed
      clearDrag()
      if (view?.kind === 'hint') show(null)
      if (event.dataTransfer?.dropEffect !== 'none') {
        if (candidate.kind === 'blocked') {
          show({ kind: 'failed', code: candidate.code, detail: { title: candidate.title, targetTitle: candidate.targetTitle } })
        } else {
          openPreview(source.id, candidate.targetId, source.title, candidate.targetTitle)
        }
      }
      return
    }
    if (drag !== null) clearDrag()
    if (view?.kind === 'hint') show(null)
  }

  const { openPreview, applyPreview } = moveActions(workspace, enabledNow, () => !disposed, () => view, show)
  const renderDialog = createDialog({
    show, tr, openPreview, applyPreview,
    canPickDirectory: workspace.canPickDirectory, pickDirectory: workspace.pickDirectory,
  })
  function Overlay() {
    const [local, setLocal] = React.useState(view)
    setView = setLocal
    const modal = local != null && local.kind !== 'hint'
    React.useLayoutEffect(() => {
      if (!modal) return
      const previous = host.ownerDocument.activeElement
      return () => previous?.focus?.({ preventScroll: true })
    }, [modal])
    React.useLayoutEffect(() => {
      if (!modal) return
      const dialog = host.querySelector('.omd-wtDialog')
      if (!dialog) return
      dialog.scrollTop = 0
      dialog.focus({ preventScroll: true })
    }, [local])
    React.useEffect(() => {
      setLocal(view)
    }, [])
    return h(React.Fragment, null,
      renderDialog(local),
      local?.kind === 'hint'
        ? h('div', { className: 'omd-wtHint omd-floatingHint', role: 'status', 'data-tone': local.tone ?? 'info' },
          h('span', { className: 'omd-wtHintText omd-floatingHintText' }, local.text))
        : null)
  }

  const host = document.createElement('div')
  host.className = 'omd-wtOverlayRoot'
  if (typeof host.setAttribute === 'function') host.setAttribute('data-oh-my-dsh-workspace-tree', '')
  document.body.appendChild(host)
  const root = createRoot(host)
  root.render(h(Overlay))
  disposedRoot = root
  control.openFolder = target => {
    if (disposed || !enabledNow() || view?.kind === 'moving') return
    clearDrag()
    const item = itemOf(target.workspaceId)
    show({
      kind: 'folder',
      source: {
        id: target.workspaceId,
        title: item?.title ?? target.title ?? target.workspaceId,
        path: item?.path ?? target.path,
      },
    })
  }

  document.addEventListener('dragstart', onDragStart, true)
  document.addEventListener('dragover', onDragOver, true)
  document.addEventListener('drop', onDrop, true)
  window.addEventListener('dragend', onDragEnd, true)
  const stopForm = settings.subscribe(() => {
    if (!enabledNow()) {
      clearDrag()
      show(null)
    }
  })
  const onKeyDown = event => {
    if (!view || view.kind === 'hint' || event.isComposing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      if (view.kind !== 'moving') show(null)
    }
    if (event.key !== 'Tab') return
    const dialog = host.querySelector('.omd-wtDialog')
    if (!dialog) return
    const controls = [...dialog.querySelectorAll('input:enabled,button:enabled')]
    const active = host.ownerDocument.activeElement
    const index = controls.indexOf(active)
    if (index === -1 || (event.shiftKey ? index === 0 : index === controls.length - 1)) {
      event.preventDefault()
      const next = (event.shiftKey ? controls.at(-1) : controls[0]) ?? dialog
      next.focus()
    }
  }
  document.addEventListener('keydown', onKeyDown, true)

  return () => {
    disposed = true
    control.openFolder = null
    stopForm?.()
    document.removeEventListener('dragstart', onDragStart, true)
    document.removeEventListener('dragover', onDragOver, true)
    document.removeEventListener('drop', onDrop, true)
    window.removeEventListener('dragend', onDragEnd, true)
    document.removeEventListener('keydown', onKeyDown, true)
    clearTarget()
    try {
      disposedRoot?.unmount()
    } catch {
      // 宿主拆根时可能已经卸载过，避免清理阶段再抛一次。
    }
    host.remove()
  }
}
