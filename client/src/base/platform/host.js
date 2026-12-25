// loadHost 由 DSH 的模块工厂提供，不打包第二份宿主依赖。
export const React = loadHost('react')
export const ReactDOM = loadHost('react-dom')
export const { z } = loadHost('zod')
export const h = React.createElement
export const PRIMITIVES = (() => {
  try {
    return loadHost('@deepseek-ai/dsh-client-ui-primitives') ?? {}
  } catch {
    return {}
  }
})()

function rootFactory() {
  try { return loadHost('react-dom/client').createRoot ?? ReactDOM.createRoot }
  catch { return ReactDOM.createRoot }
}
export const createRoot = rootFactory()
