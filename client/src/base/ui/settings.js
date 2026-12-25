import { React } from '../platform/host.js'

export function useSectionEnabled(settings, key) {
  const read = () => settings.enabled(key)
  return React.useSyncExternalStore(settings.subscribe, read, read)
}
