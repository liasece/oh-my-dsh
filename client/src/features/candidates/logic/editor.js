import { React } from '../../../base/platform/host.js'
import { format } from '../../../base/text.js'

/**
 * 设置页只调这两项：宿主把 volatile 字段投影成一份可写表单。
 * `maxSuggestions` 与 `historyMessages` 在 Host 侧是活引用，写入后下一次生成就生效。
 */
const DEFAULTS = { maxSuggestions: 2, historyMessages: 12 }
export const SUGGESTION_CHOICES = [1, 2, 3, 4, 5]
export const HISTORY_MIN = 1
export const HISTORY_MAX = 40

/** 把表单快照摊成页面直接使用的形状。 */
const readForm = form => {
  const snapshot = form.snapshot()
  const value = form.section('candidates')
  const pick = key => (Number.isInteger(value[key]) ? value[key] : DEFAULTS[key])
  return {
    status: snapshot?.status ?? 'missing',
    writable: snapshot.writable,
    maxSuggestions: pick('maxSuggestions'),
    historyMessages: pick('historyMessages'),
  }
}

export function useCandidateEditor(settings, tr) {
  const view = readForm(settings)
  const [edited, setDraft] = React.useState()
  const draft = edited ?? String(view.historyMessages)
  const [saved, setSaved] = React.useState(false)
  const [error, setError] = React.useState(null)
  const [busy, setBusy] = React.useState(false)
  /** 在途写入数：>0 时不要拿旧快照覆盖用户刚输入的值。 */
  const pending = React.useRef(0)

  const write = (field, value) => {
    if (pending.current > 0) return
    pending.current += 1
    setBusy(true)
    setError(null)
    setSaved(false)
    settings.candidates(field, value)
      .then(accepted => {
        if (accepted === false) throw new Error(tr('settings.notWritable'))
        setSaved(true)
      })
      .catch(failure => setError(format(tr('settings.saveFailed'), { error: failure?.message ?? String(failure) })))
      .finally(() => {
        pending.current -= 1
        setBusy(false)
        if (field === 'historyMessages') setDraft(undefined)
      })
  }

  /** 条数输入框：离开焦点或回车时提交，非法值只提示、不写进配置。 */
  const commitHistory = () => {
    if (pending.current > 0) return
    const value = Number(draft)
    if (!Number.isInteger(value) || value < HISTORY_MIN || value > HISTORY_MAX) {
      setError(tr('settings.invalidNumber'))
      return
    }
    setError(null)
    if (value !== view.historyMessages) write('historyMessages', value)
    else setDraft(undefined)
  }

  const disabled = !view.writable || busy

  return { view, draft, setDraft, saved, setSaved, error, write, commitHistory, disabled }
}
