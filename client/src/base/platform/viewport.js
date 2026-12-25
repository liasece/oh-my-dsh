export function visibleFrame() {
  const area = window.visualViewport
  return {
    left: area?.offsetLeft ?? 0, top: area?.offsetTop ?? 0,
    width: area?.width ?? window.innerWidth, height: area?.height ?? window.innerHeight,
  }
}

export function followFrame(update) {
  const area = window.visualViewport
  window.addEventListener('scroll', update, true)
  window.addEventListener('resize', update)
  area?.addEventListener('resize', update)
  area?.addEventListener('scroll', update)
  return () => {
    window.removeEventListener('scroll', update, true)
    window.removeEventListener('resize', update)
    area?.removeEventListener('resize', update)
    area?.removeEventListener('scroll', update)
  }
}
export const hasVisualViewport = () => Boolean(window.visualViewport)
