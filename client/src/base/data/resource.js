// 一个查询只在有消费者时保留一份状态。请求身份同时保护成功、失败和释放路径。
// 以记录对象而非自增序号辨别同键的卸载重挂，避免旧请求在 A → B → A 后重新生效。
const idle = Object.freeze({ status: 'idle' })
const loading = Object.freeze({ status: 'loading' })

export function createResource(read, accept = value => value) {
  const entries = new Map()
  let disposed = false

  function commitSnapshot(entry, state) {
    entry.state = state
    for (const refresh of [...entry.consumers]) refresh()
  }

  function start(entry) {
    entry.request?.abort()
    const request = new AbortController()
    entry.request = request
    const previous = entry.state.value
    commitSnapshot(entry, previous === undefined ? loading : { status: 'loading', value: previous })
    const current = () => !disposed && !request.signal.aborted && entry.request === request
    const finish = state => {
      if (!current()) return
      entry.request = undefined
      commitSnapshot(entry, state)
    }
    Promise.resolve().then(() => current() ? read(entry.key, request.signal) : undefined).then(
      value => {
        if (current()) finish({ status: 'ready', value: accept(value) })
      },
    ).catch(error => finish({ status: 'error', message: String(error?.message ?? error) }))
  }

  const query = {
    current: key => entries.get(key)?.state ?? idle,
    subscribe(key, refresh) {
      if (disposed) return () => {}
      let entry = entries.get(key)
      if (!entry) {
        entry = { key, state: idle, consumers: new Set() }
        entries.set(key, entry)
      }
      const notify = () => refresh()
      entry.consumers.add(notify)
      if (entry.state === idle) start(entry)
      return () => {
        if (!entry.consumers.delete(notify) || entry.consumers.size) return
        entry.request?.abort()
        entries.delete(key)
      }
    },
    refresh(key) {
      const entry = entries.get(key)
      if (entry) start(entry)
    },
  }
  return {
    query,
    replace(key, transform) {
      const entry = entries.get(key)
      if (!entry) return
      if (entry.state.value === undefined) return start(entry)
      entry.request?.abort()
      commitSnapshot(entry, { status: 'ready', value: transform(entry.state.value) })
    },
    refreshActive() {
      for (const entry of [...entries.values()]) start(entry)
    },
    dispose() {
      disposed = true
      for (const entry of entries.values()) {
        entry.request?.abort()
        entry.consumers.clear()
      }
      entries.clear()
    },
  }
}
