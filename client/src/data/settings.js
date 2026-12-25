const features = new Set([
  'peakValley', 'candidates', 'dragReference', 'workspaceStatus',
  'sessionCreation', 'sessionMessaging', 'workspaceMove', 'workspaceTreeMove',
])
const routes = new Set(['peakWindows', 'offPeakRoute', 'timeZone'])

/** 拆开 volatile 引用对象：它是 `{ get(), [write]() }`，界面只想要值。 */
function plain(value) {
  if (value !== null && typeof value === 'object' && typeof value.get === 'function' && value.get.length === 0) {
    return value.get()
  }
  return value
}

// 唯一副本由宿主 configForms 管理，插件不复制整张可写表，也不把 mutate 传给槽位。
export function createSettings(ctx, active) {
  const form = () => ctx.get?.('configForms')?.get?.('oh-my-dsh')
  const read = () => active() ? form()?.getSnapshot?.() : undefined
  const enabled = key => {
    const snapshot = read()
    return active() && snapshot?.status !== 'loading' && plain(snapshot?.value?.[key]?.enabled) !== false
  }
  const subscribe = notify => (active() && form()?.subscribe?.(notify)) || (() => {})
  const section = key => Object.fromEntries(Object.entries(read()?.value?.[key] ?? {})
    .map(([field, value]) => [field, plain(value)]))
  const snapshot = () => {
    const value = read()
    return { status: value?.status, writable: value?.status === 'ready' && value.writable === true && typeof form()?.mutate === 'function' }
  }

  // 同一段内的写入串行化，尤其是多个开关共用的会话表，必须在真正写入前取最新值。
  const pending = new Map()
  function write(key, makePatch, toggle = false) {
    const request = (pending.get(key) ?? Promise.resolve()).then(async () => {
      if (!active() || !snapshot().writable || (!toggle && !enabled(key))) return false
      const patch = makePatch(section(key))
      const ops = Object.entries(patch).map(([field, value]) => ({ op: 'set', path: [key, field], value }))
      const result = await form().mutate(ops)
      return active() && result !== false
    })
    const tail = request.catch(() => {}).finally(() => {
      if (pending.get(key) === tail) pending.delete(key)
    })
    pending.set(key, tail)
    return request
  }
  return {
    snapshot, section, enabled, subscribe,
    toggle: async (key, next) => features.has(key) && typeof next === 'boolean'
      && write(key, () => ({ enabled: next }), true),
    route: async patch => {
      const fields = Object.keys(patch)
      return fields.length > 0 && fields.every(key => routes.has(key)) && write('peakValley', () => patch)
    },
    candidates: async (field, value) => ['historyMessages', 'maxSuggestions'].includes(field)
      && write('candidates', () => ({ [field]: value })),
    session: (sessionId, on) => write('peakValley', state => {
      if (!sessionId) throw new Error('Missing session')
      const sessions = { ...state.sessions }
      if (on) sessions[sessionId] = true
      else delete sessions[sessionId]
      return { sessions, lastToggle: { on, at: Date.now() } }
    }),
    clearSessions: () => write('peakValley', state => ({
      sessions: {},
      // 将继承起点推到清空时，避免旧会话在巡检时再次继承开启。
      ...(state.lastToggle?.on ? { lastToggle: { on: true, at: Date.now() } } : {}),
    })),
  }
}
