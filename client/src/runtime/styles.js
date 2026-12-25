import layout from '../base/ui/layout.css'
import peak from '../features/peak-valley/ui/styles.css'
import candidates from '../features/candidates/ui/styles.css'
import drag from '../features/drag-reference/ui/styles.css'
import directory from '../features/workspace-move/ui/styles.css'
import folder from '../features/workspace-tree-move/ui/styles.css'
import status from '../features/workspace-status/ui/styles.css'

/**
 * 在模块加载时就把样式挂上 head。
 *
 * 宿主自带的客户端包（ui-conversation、ui-model-selection 等）都在模块
 * 顶层做这件事，而不是放进 apply：apply 的时机由插件的依赖激活顺序决定，
 * 一旦晚于首帧渲染，组件先以无样式状态出现。这里跟随宿主约定。
 */
function installStyles(styles) {
  if (typeof document === 'undefined') return
  const tagId = 'oh-my-dsh/client.css'
  const existing = document.querySelector(`style[data-plugin-css=${JSON.stringify(tagId)}]`)
  if (existing !== null) {
    // 浏览器半边会被 HMR 原地重载：样式标签还在，内容要跟上新模块。
    if (existing.textContent !== styles) existing.textContent = styles
    return
  }
  const tag = document.createElement('style')
  tag.dataset.plugin = 'oh-my-dsh'
  tag.dataset.pluginCss = tagId
  tag.textContent = styles
  document.head.appendChild(tag)
}

installStyles([peak, candidates, drag, directory, folder, status, layout].join('\n'))
