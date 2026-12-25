import { React } from '../../../base/platform/host.js'
import { format } from '../../../base/text.js'

/** 把拒绝原因码翻成一句人话；未知码退回宿主给的说明。 */
function moveFailureText(tr, outcome) {
  const key = `code.${outcome.code ?? 'io'}`
  const text = tr(key)
  return format(text === key ? tr('code.io') : text, { message: outcome.message ?? outcome.code ?? '' })
}

export function useDirectoryEditor(workspace, settings, enabled, tr) {
  const [editing, setEditing] = React.useState(null)
  const [draft, setDraft] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [problem, setProblem] = React.useState(null)
  const [result, setResult] = React.useState(null)
  const intent = React.useRef(0)
  const picking = React.useRef(0)
  const cancel = React.useCallback(() => {
    intent.current++
    picking.current++
    setEditing(null)
    setBusy(false)
    setProblem(null)
  }, [])
  React.useEffect(() => {
    if (!enabled) cancel()
    return () => { intent.current++; picking.current++ }
  }, [enabled, cancel])
  const editPath = value => {
    picking.current++
    setDraft(value)
  }
  const start = row => {
    intent.current++
    picking.current++
    setResult(null)
    setProblem(null)
    setDraft('')
    setEditing(row.id)
  }

  const pick = () => {
    if (!workspace.canPickDirectory()) return
    setProblem(null)
    const request = ++picking.current
    workspace.pickDirectory().then(path => {
      if (request === picking.current && typeof path === 'string' && path !== '') setDraft(path)
    }, error => {
      if (request === picking.current) setProblem(format(tr('pickFailed'), { error: error?.message ?? String(error) }))
    })
  }

  const submit = () => {
    const path = draft.trim()
    if (busy || editing === null || !settings.enabled('workspaceMove')) return
    if (path === '') {
      setProblem(tr('emptyPath'))
      return
    }
    const submitted = ++intent.current
    setBusy(true)
    setProblem(null)
    picking.current++
    workspace.moveDirectory({ workspaceId: editing, targetPath: path }).then(report => {
      if (submitted !== intent.current || !report) return
      setBusy(false)
      if (report.ok !== true || !report.toPath) {
        setProblem(moveFailureText(tr, report))
        return
      }
      setResult(report)
      setEditing(null)
      setDraft('')
    }).catch(error => {
      if (submitted !== intent.current) return
      setBusy(false)
      setProblem(format(tr('code.io'), { message: error?.message ?? String(error) }))
    })
  }
  const refresh = () => {
    setResult(null)
    workspace.list.refresh('list')
  }

  return { refresh, editing, draft, result, problem, busy, start, cancel, editPath, pick, submit }
}
