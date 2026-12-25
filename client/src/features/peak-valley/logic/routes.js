import { React } from '../../../base/platform/host.js'
import { format } from '../../../base/text.js'
import { formatClock, parseClock } from '../../../../../lib/peak-valley/period.js'

/** 峰谷参考时区。 */
export const TIME_ZONE = 'Asia/Shanghai'

/** 下拉里可选的参考时区（覆盖常用地区，另加配置里已有的值）。 */
export const TIME_ZONE_OPTIONS = [
  'Asia/Shanghai', 'Asia/Hong_Kong', 'Asia/Taipei', 'Asia/Tokyo', 'Asia/Seoul',
  'Asia/Singapore', 'Asia/Bangkok', 'Asia/Kolkata', 'Asia/Dubai',
  'Europe/London', 'Europe/Paris', 'Europe/Berlin', 'Europe/Moscow',
  'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles',
  'Australia/Sydney', 'Pacific/Auckland', 'UTC',
]

/** 时间下拉的粒度：15 分钟，一天 96 个选项。 */
const CLOCK_STEP_MINUTES = 15

/** 生成一天的时间选项。 */
export function clockOptions() {
  const options = []
  for (let minute = 0; minute < 24 * 60; minute += CLOCK_STEP_MINUTES) {
    options.push(formatClock(minute))
  }
  return options
}

/** 配置缺席时的兜底时段表：沿用官方工作日两段，路由与谷时相同（等于不切换）。 */
const FALLBACK_WINDOWS = [
  { start: '09:00', end: '12:00', provider: 'deepseek-account', model: 'deepseek-flash' },
  { start: '14:00', end: '18:00', provider: 'deepseek-account', model: 'deepseek-flash' },
]
export function sessionOn(state, sessionId) {
  if (sessionId === undefined) return false
  return state.sessions[sessionId] === true
}
/** 把一份配置快照转成表单草稿。 */
export function draftOf(state) {
  const route = (value) => ({ provider: value?.provider ?? '', model: value?.model ?? '' })
  return {
    timeZone: state.timeZone ?? TIME_ZONE,
    off: route(state.offPeakRoute),
    windows: (Array.isArray(state.peakWindows) ? state.peakWindows : []).map((raw) => ({
      start: raw?.start ?? '',
      end: raw?.end ?? '',
      provider: raw?.provider ?? '',
      model: raw?.model ?? '',
    })),
  }
}

export function readState(form) {
  const value = form.section('peakValley')
  return {
    enabled: form.enabled('peakValley'),
    writable: form.snapshot().writable,
    sessions: value.sessions ?? {},
    lastToggle: value.lastToggle ?? { on: false, at: 0 },
    timeZone: value.timeZone ?? TIME_ZONE,
    peakWindows: Array.isArray(value.peakWindows) ? value.peakWindows : FALLBACK_WINDOWS,
    offPeakRoute: value.offPeakRoute ?? { provider: 'deepseek-account', model: 'deepseek-flash' },
  }
}

// 草稿只覆盖正在编辑的字段。每次保存只认领当时的编辑，迟到的失败不能撤销后续选择。
export function useRouteEditor(state, saveRoutes, t, setError, setSaved) {
  const [edits, setEdits] = React.useState({})
  const revision = React.useRef(0)
  const draft = draftOf(state)
  for (const [key, edit] of Object.entries(edits)) draft[key] = edit.value

  function commit(field, value, patch, problem) {
    const version = ++revision.current
    setEdits(previous => ({ ...previous, [field]: { value, version } }))
    setError(problem ?? null)
    setSaved(false)
    if (problem || !state.writable) return
    saveRoutes(patch).then(accepted => {
      if (!accepted) throw new Error(t('notConfigurable'))
      if (version === revision.current) setSaved(true)
    }).catch(error => {
      if (version === revision.current) setError(format(t('saveFailed'), { error: error?.message ?? String(error) }))
    }).finally(() => {
      setEdits(previous => {
        if (previous[field]?.version !== version) return previous
        const next = { ...previous }
        delete next[field]
        return next
      })
    })
  }

  /** 一行时段是否可用：时间能解析 + 路由不缺项。 */
  const rowProblem = (row) => (
    parseClock(row.start.trim()) === undefined || parseClock(row.end.trim()) === undefined
    || row.provider.trim() === '' || row.model.trim() === ''
      ? t('invalidWindow')
      : undefined
  )

  /** 逐行校验整张时段表。 */
  const windowsProblem = (windows) => {
    for (const row of windows) {
      const problem = rowProblem(row)
      if (problem !== undefined) return problem
    }
    return undefined
  }

  /** 写进配置的形状：时间统一成 `HH:MM`。 */
  const storedWindows = (windows) => windows.map((row) => ({
    start: formatClock(parseClock(row.start.trim())),
    end: formatClock(parseClock(row.end.trim())),
    provider: row.provider.trim(),
    model: row.model.trim(),
  }))

  const changeWindows = windows => {
    const problem = windowsProblem(windows)
    commit('windows', windows, problem ? undefined : { peakWindows: storedWindows(windows) }, problem)
  }
  const setWindow = (index, patch) => changeWindows(
    draft.windows.map((row, at) => at === index ? { ...row, ...patch } : row),
  )
  const addWindow = () => {
    const last = draft.windows.at(-1)
    changeWindows([...draft.windows, {
      start: '00:00', end: '00:00', provider: last?.provider ?? '', model: last?.model ?? '',
    }])
  }
  const removeWindow = index => changeWindows(draft.windows.filter((_, at) => at !== index))

  /** 时区与窗口外路由也是改即写。 */
  const setTimeZone = (timeZone) => {
    commit(
      'timeZone', timeZone,
      timeZone.trim() === '' ? undefined : { timeZone: timeZone.trim() },
      timeZone.trim() === '' ? t('invalid') : undefined,
    )
  }

  const setOffRoute = (off) => {
    const route = { provider: off.provider.trim(), model: off.model.trim() }
    commit(
      'off', route,
      route.provider === '' || route.model === '' ? undefined : { offPeakRoute: route },
      route.provider === '' || route.model === '' ? t('invalid') : undefined,
    )
  }

  return { draft, setWindow, addWindow, removeWindow, setTimeZone, setOffRoute }
}
