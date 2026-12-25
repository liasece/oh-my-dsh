import { React } from '../platform/host.js'

// React 只绑定当前选中的键，不将远程快照复制到组件 state。
export function useQuery(query, key) {
  const subscribe = React.useCallback(notify => key == null
    ? () => {}
    : query.subscribe(key, notify), [query, key])
  const read = () => key == null ? undefined : query.current(key)
  return React.useSyncExternalStore(subscribe, read, read)
}
