import { useFolderDraft } from '../logic/folder.js'
import { React, h } from '../../../base/platform/host.js'
import { format } from '../../../base/text.js'
import { treeBaseName } from '../../../base/paths.js'
import { useDialogFrame } from '../../../base/ui/floating.js'

export function createDialog({tr, show, openPreview, applyPreview, canPickDirectory, pickDirectory}) {
  function failureText(code, message) {
    const key = `code.${code ?? 'io'}`
    const text = tr(key)
    if (text !== key) return format(text, { message: message ?? '' })
    return format(tr('code.io'), { message: message ?? code ?? '' })
  }

  function harnessCounts(harness) {
    const parts = []
    if (harness.sessions > 0) parts.push(format(tr('count.sessions'), { n: harness.sessions }))
    if (harness.settings > 0) parts.push(format(tr('count.settings'), { n: harness.settings }))
    if (harness.files > 0) parts.push(format(tr('count.files'), { n: harness.files }))
    if (harness.directories > 0) parts.push(format(tr('count.directories'), { n: harness.directories }))
    return parts.length === 0 ? tr('count.skip') : parts.join(' · ')
  }
  function harnessName(harness) {
    const key = `harness.${harness.id}`
    const name = tr(key)
    return name === key ? (harness.name ?? harness.id) : name
  }
  function Dialog({title, children, moving}) {
    const frame = useDialogFrame(true)
    return h('div', {
      className: 'omd-wtBackdrop omd-backdrop', style: frame,
      onMouseDown: event => {
        if (event.target === event.currentTarget && !moving) show(null)
      },
    }, h('div', {
      className: 'omd-wtDialog omd-dialog',
      tabIndex: -1,
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': title,
      'data-omd-workspace-tree-dialog': '',
    }, title === null ? null : h('h3', { className: 'omd-wtTitle' }, title), children))
  }
  function pathBlock(path) {
    return h('code', { className: 'omd-wtPath' }, path)
  }
  function runningLine(item) {
    return h('li', { className: 'omd-wtItem', key: `${item.id}:${item.pid}` },
      h('span', { className: 'omd-wtItemText' }, format(tr('dialog.runningLine'), { name: harnessName(item), pid: item.pid })))
  }
  function harnessRows(harnesses) {
    const rows = (Array.isArray(harnesses) ? harnesses : []).filter(item => item.id === 'dsh' || item.exists !== false)
    if (rows.length === 0) return h('p', { className: 'omd-wtMeta' }, tr('harness.none'))
    return h('ul', { className: 'omd-wtList' }, rows.map(item => h('li', {
      className: 'omd-wtItem',
      key: item.id,
      'data-running': item.running === true ? 'true' : 'false',
    },
      h('span', { className: 'omd-wtItemName' }, harnessName(item)),
      h('span', { className: 'omd-wtItemText' }, harnessCounts(item)))))
  }

  /**
   * 父目录 + 文件夹名的表单。拆成两段是为了同时支持「移动」与「重命名」：
   * 换父目录是移动，改名字是重命名；拼出的完整路径交给宿主校验。
   */
  function FolderMoveForm({ source, onCheck, onCancel }) {
    const { parent, setParent, name, setName, problem, busy, targetPath, submit, browse } =
      useFolderDraft(source, onCheck, canPickDirectory, pickDirectory, tr)
    return h(React.Fragment, null,
      h('p', { className: 'omd-wtMeta' }, tr('dialog.currentPath')),
      pathBlock(source.path),
      h('label', { className: 'omd-wtField' },
        h('span', { className: 'omd-wtLabel' }, tr('dialog.parentPath')),
        h('div', { className: 'omd-wtFieldLine' },
          h('input', {
            className: 'omd-wtInput',
            type: 'text',
            spellCheck: false,
            autoComplete: 'off',
            'aria-label': tr('dialog.parentPath'),
            placeholder: tr('dialog.parentPlaceholder'),
            value: parent,
            disabled: busy,
            onChange: event => setParent(event.target.value),
            onKeyDown: event => { if (event.key === 'Enter' && !event.nativeEvent?.isComposing) submit() },
          }),
          canPickDirectory()
            ? h('button', { className: 'omd-btn', type: 'button', disabled: busy, onClick: browse }, tr('dialog.browse'))
            : null)),
      h('label', { className: 'omd-wtField' },
        h('span', { className: 'omd-wtLabel' }, tr('dialog.folderName')),
        h('input', {
          className: 'omd-wtInput',
          type: 'text',
          spellCheck: false,
          autoComplete: 'off',
          'aria-label': tr('dialog.folderName'),
          placeholder: tr('dialog.folderNamePlaceholder'),
          value: name,
          disabled: busy,
          onChange: event => setName(event.target.value),
          onKeyDown: event => { if (event.key === 'Enter' && !event.nativeEvent?.isComposing) submit() },
        })),
      h('p', { className: 'omd-wtMeta' }, tr('dialog.folderHint')),
      targetPath === '' ? null : h(React.Fragment, null,
        h('p', { className: 'omd-wtMeta' }, tr('dialog.targetPath')),
        pathBlock(targetPath)),
      problem === null ? null : h('p', { className: 'omd-wtError', role: 'alert' }, problem),
      h('div', { className: 'omd-wtActions' },
        h('button', { className: 'omd-btn', type: 'button', disabled: busy, onClick: onCancel }, tr('dialog.cancel')),
        h('button', { className: 'omd-btn omd-btnPrimary', type: 'button', disabled: busy || targetPath === '', onClick: submit }, tr('dialog.check'))))
  }

  function previewTitle(data, detail) {
    const title = data.title ?? detail.title ?? ''
    if (data.mode === 'path' || (data.targetPath !== undefined && data.targetWorkspaceId === undefined)) {
      return format(tr('dialog.folderPreviewTitle'), { title })
    }
    return format(tr('dialog.title'), { title, target: data.targetTitle ?? detail.targetTitle ?? '' })
  }

  return function renderDialog(current) {
    const dialogShell = (title, children) => h(Dialog, { title, moving: current.kind === 'moving' }, children)
    if (current === null || current === undefined || current.kind === 'hint') return null
    const data = current.data ?? {}
    const detail = current.detail ?? {}
    if (current.kind === 'folder') {
      const source = current.source ?? {}
      return dialogShell(format(tr('dialog.folderTitle'), { title: source.title ?? '' }),
        h(FolderMoveForm, {
          key: source.id, source,
          onCancel: () => show(null),
          onCheck: targetPath => openPreview(source.id, undefined, source.title, treeBaseName(targetPath), targetPath),
        }))
    }
    if (current.kind === 'checking') {
      const title = detail.targetPath !== undefined
        ? format(tr('dialog.folderTitle'), { title: detail.title ?? '' })
        : format(tr('dialog.title'), { title: detail.title ?? '', target: detail.targetTitle ?? '' })
      return dialogShell(title, h('p', { className: 'omd-wtText' }, tr('dialog.checking')))
    }
    if (current.kind === 'failed') {
      const running = data.running ?? []
      const sourceId = current.workspaceId ?? data.workspaceId
      const targetId = current.targetWorkspaceId ?? data.targetWorkspaceId
      const targetPath = current.targetPath ?? data.targetPath
      const sourceTitle = data.title ?? detail.title ?? ''
      const targetTitle = data.targetTitle ?? detail.targetTitle ?? ''
      return dialogShell(
        current.code === 'harness-running' ? tr('dialog.runningTitle') : tr('dialog.failedTitle'),
        h(React.Fragment, null,
        h('p', { className: 'omd-wtError', role: 'alert' },
          current.code === 'harness-running' ? tr('dialog.runningHint') : failureText(current.code, current.message)),
        data.fromPath !== undefined ? pathBlock(data.fromPath) : null,
        data.toPath !== undefined ? pathBlock(data.toPath) : null,
        running.length > 0 ? h('ul', { className: 'omd-wtList' }, running.map(runningLine)) : null,
        h('div', { className: 'omd-wtActions' },
          running.length > 0 && sourceId !== undefined && (targetId !== undefined || targetPath !== undefined)
            ? h('button', { className: 'omd-btn', type: 'button', onClick: () => openPreview(sourceId, targetId, sourceTitle, targetTitle, targetPath) }, tr('dialog.recheck'))
            : null,
          h('button', { className: 'omd-btn', type: 'button', onClick: () => show(null) }, tr('dialog.close')))))
    }
    if (current.kind === 'preview') {
      const title = previewTitle(data, detail)
      const running = Array.isArray(data.running) ? data.running : []
      return dialogShell(title, h(React.Fragment, null,
        h('p', { className: 'omd-wtText' }, tr('dialog.paths')),
        data.fromPath !== undefined ? pathBlock(data.fromPath) : null,
        data.toPath !== undefined ? pathBlock(data.toPath) : null,
        h('p', { className: 'omd-wtMeta' }, format(tr('dialog.detail'), { n: data.workspaces?.length ?? 0, sessions: data.sessionCount ?? 0 })),
        h('div', { className: 'omd-wtMeta' }, tr('dialog.harnesses')),
        harnessRows(data.harnesses),
        data.runningChecked === false
          ? h('p', { className: 'omd-wtWarn' }, format(tr('dialog.unchecked'), { reason: data.runningReason ?? 'unknown' }))
          : null,
        h('p', { className: 'omd-wtMeta' }, tr('dialog.warning')),
        h('div', { className: 'omd-wtActions' },
          h('button', { className: 'omd-btn', type: 'button', onClick: () => show(null) }, tr('dialog.cancel')),
          h('button', {
            className: 'omd-btn omd-btnPrimary',
            type: 'button',
            onClick: () => applyPreview(current),
          }, tr('dialog.confirm')))))
    }
    if (current.kind === 'moving') {
      return dialogShell(tr('dialog.moving'), h('p', { className: 'omd-wtText' }, tr('dialog.checking')))
    }
    if (current.kind === 'success') {
      return dialogShell(tr('dialog.successTitle'), h(React.Fragment, null,
        data.toPath !== undefined ? pathBlock(data.toPath) : null,
        h('p', { className: 'omd-wtOk' }, format(tr('dialog.successMoved'), { n: data.movedTotal ?? data.moved?.length ?? 0 })),
        data.skipped?.length > 0 ? h('p', { className: 'omd-wtMeta' }, format(tr('dialog.skipped'), { n: data.skipped.length })) : null,
        data.backupDir !== undefined ? h('p', { className: 'omd-wtMeta' }, `${tr('dialog.successBackup')} ${data.backupDir}`) : null,
        data.reindexed === false ? h('p', { className: 'omd-wtWarn' }, tr('dialog.successRestart')) : null,
        data.resident?.length > 0
          ? h('p', { className: 'omd-wtWarn' }, format(tr('dialog.successResident'), { n: data.resident.length }))
          : null,
        h('p', { className: 'omd-wtMeta' }, tr('dialog.successHarness')),
        h('div', { className: 'omd-wtActions' },
          h('button', { className: 'omd-btn omd-btnPrimary', type: 'button', onClick: () => show(null) }, tr('dialog.done')))))
    }
    return null
  }
}
