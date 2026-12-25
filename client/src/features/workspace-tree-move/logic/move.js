import { treeBaseName } from '../../../base/paths.js'

// 选择哪个目标与是否继续展示由用户意图决定。即便预览在同一作用域内仍有效，
// 已取消或换到其它目标后也不能把对话框重新打开。
export function moveActions(workspace, enabledNow, active, currentView, show) {
  /**
   * 调用 Remote 前把指针提示收起，换成检查中的对话框。
   *
   * `targetPath` 有值时走「移动到目标文件夹」：目标由父目录与名字拼成；
   * 没有时走拖动到另一棵树，目标工作区由宿主决定子目录名。
   */
  function openPreview(workspaceId, targetWorkspaceId, title, targetTitle, targetPath) {
    const exactTarget = typeof targetPath === 'string' && targetPath !== ''
    const detail = { title, targetTitle: exactTarget ? treeBaseName(targetPath) : targetTitle, targetPath }
    if (!active() || !enabledNow() || currentView()?.kind === 'moving') return
    const checking = { kind: 'checking', detail, workspaceId, targetWorkspaceId, targetPath }
    show(checking)
    workspace.preview({ workspaceId, targetWorkspaceId, targetPath }).then(result => {
      if (!active() || currentView() !== checking || !enabledNow()) return
      if (result?.ok === false) {
        show({ ...checking, kind: 'failed', code: result.code ?? 'io', message: result.message ?? '', data: result })
        return
      }
      if (result?.ok !== true || !result.toPath) {
        show({ ...checking, kind: 'failed', code: 'unavailable' })
        return
      }
      show({ ...checking, kind: 'preview', data: result })
    }, error => {
      if (!active() || currentView() !== checking || !enabledNow()) return
      show({ ...checking, kind: 'failed', code: error?.code ?? 'io', message: String(error?.message ?? error) })
    })
  }

  function applyPreview(current) {
    if (!active() || current?.kind !== 'preview' || currentView() !== current || !enabledNow()) return
    const { workspaceId, targetWorkspaceId, targetPath } = current
    const moving = { ...current, kind: 'moving' }
    show(moving)
    workspace.moveFolder({ workspaceId, targetWorkspaceId, targetPath }).then(result => {
      if (!active() || currentView() !== moving) return
      if (result?.ok === false) {
        show({ ...moving, kind: 'failed', code: result.code ?? 'io', message: result.message ?? '', data: result })
        return
      }
      if (result?.ok !== true) {
        show({ ...moving, kind: 'failed', code: 'unavailable' })
        return
      }
      show({ kind: 'success', data: result })
    }, error => {
      if (!active() || currentView() !== moving) return
      show({ ...moving, kind: 'failed', code: error?.code ?? 'io', message: String(error?.message ?? error) })
    })
  }

  return { openPreview, applyPreview }
}
