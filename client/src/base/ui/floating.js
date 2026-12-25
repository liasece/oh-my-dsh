import { React } from '../platform/host.js'
import { followFrame, visibleFrame, hasVisualViewport } from '../platform/viewport.js'

// 用可见视口统一分配弹层空间，包含软键盘或缩放带来的偏移。内容在内部滚动。
export function useDialogFrame(active) {
  const [frame, setFrame] = React.useState()
  React.useLayoutEffect(() => {
    if (!active || !hasVisualViewport()) return
    const update = () => setFrame(visibleFrame())
    update()
    return followFrame(update)
  }, [active])
  return frame
}

export function useAnchoredPanel(active, anchor, panel) {
  const [position, setPosition] = React.useState(null)
  React.useLayoutEffect(() => {
    if (!active) {
      setPosition(null)
      return
    }
    const place = () => {
      const rect = anchor.current?.getBoundingClientRect()
      if (!rect) return
      const area = visibleFrame()
      const width = panel.current?.offsetWidth ?? 0
      const height = panel.current?.offsetHeight ?? 0
      const margin = 12
      setPosition({
        left: Math.max(area.left + margin, Math.min(rect.right - width, area.left + area.width - width - margin)),
        top: Math.max(area.top + margin, Math.min(rect.top - 8 - height, area.top + area.height - height - margin)),
        maxWidth: Math.max(0, area.width - 2 * margin),
        maxHeight: Math.max(0, area.height - 2 * margin),
      })
    }
    place()
    panel.current?.querySelector('button')?.focus({ preventScroll: true })
    const stop = followFrame(place)
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(place) : null
    if (panel.current) observer?.observe(panel.current)
    return () => { observer?.disconnect(); stop() }
  }, [active, anchor, panel])
  return position
}
