import { React } from '../../../base/platform/host.js'
import { format } from '../../../base/text.js'
import { treeBaseName, treeChildPath, treeParentPath } from '../../../base/paths.js'

export function useFolderDraft(source, onCheck, canPickDirectory, pickDirectory, tr) {
  const [parent, setParent] = React.useState(() => treeParentPath(source.path))
  const [name, setName] = React.useState(() => treeBaseName(source.path))
  const [problem, setProblem] = React.useState(null)
  const [busy, setBusy] = React.useState(false)
  const targetPath = parent.trim() !== '' && name.trim() !== ''
    ? treeChildPath(parent.trim(), name.trim())
    : ''
  const submit = () => {
    if (busy) return
    if (targetPath === '' || /[/\\]/u.test(name) || ['.', '..'].includes(name.trim())) {
      setProblem(tr('dialog.folderInvalid'))
      return
    }
    setProblem(null)
    onCheck(targetPath)
  }
  const browse = () => {
    if (busy || !canPickDirectory()) return
    setBusy(true)
    setProblem(null)
    Promise.resolve().then(() => pickDirectory()).then(path => {
      if (typeof path === 'string' && path !== '') setParent(path)
    }, error => {
      setProblem(format(tr('dialog.pickFailed'), { error: error?.message ?? String(error) }))
    }).finally(() => setBusy(false))
  }
  return { parent, setParent, name, setName, problem, busy, targetPath, submit, browse }
}
