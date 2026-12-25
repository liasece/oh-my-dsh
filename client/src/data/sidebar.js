// 宿主已持有侧栏快照。只投影当前界面需要的事实和动作，不另建会话列表。
export function createSidebar(ctx) {
  const get = name => {
    try { return ctx.get?.(name) }
    catch { return undefined }
  }
  const workspaces = () => get('workspaces')?.list
  const sessions = () => (get('sessions') ?? ctx.sessions)?.list
  const statuses = () => get('uiSession.sessionStatus')
  const locale = () => get('locale') ?? ctx.locale
  return {
    items: () => workspaces()?.getSnapshot?.()?.items ?? [],
    session: id => sessions()?.getSnapshot?.()?.byId?.[id],
    open: id => get('uiWorkspace')?.openSession?.(id),
    snapshot() {
      const lang = locale()?.getSnapshot?.()
      return {
        workspaceSnapshot: workspaces()?.getSnapshot?.(),
        sessionList: sessions()?.getSnapshot?.(),
        statusTable: statuses()?.getSnapshot?.(),
        revision: lang?.revision ?? lang?.active ?? '',
      }
    },
    subscribe(notify) {
      const stops = [workspaces(), sessions(), statuses(), locale()].map(source => source?.subscribe?.(notify))
      return () => { for (const stop of stops) stop?.() }
    },
    inputOf(id) {
      try {
        const scope = ctx.sessions?.scope?.(id)
        if (!scope) return
        const input = get('conversation')?.input?.for?.(scope)
        if (!input) return
        const actions = ['focus', 'notify', 'canInsertReferences', 'addReferences', 'insertReference']
        return Object.fromEntries(actions.filter(key => typeof input[key] === 'function')
          .map(key => [key, input[key].bind(input)]))
      } catch {
        return undefined
      }
    },
  }
}
