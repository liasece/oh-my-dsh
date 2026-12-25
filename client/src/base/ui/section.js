import { h } from '../platform/host.js'

// 页面决定显示哪些板块，容器负责标题、操作区、内容以及折叠后的键盘边界。
export function section({ key, title, on, offHint, error, action, body }) {
  return h('div', {
    key, className: 'omd-block', 'data-feature': key, 'data-open': on ? 'true' : 'false',
  },
  h('div', { className: 'omd-blockHead' },
    h('div', { className: 'omd-blockText' },
      h('div', { className: 'omd-blockTitle' }, title),
      on ? null : h('div', { className: 'omd-blockHint' }, offHint),
      error ? h('div', { className: 'omd-blockError', role: 'alert' }, error) : null),
    action),
  h('div', {
    className: 'omd-blockBody',
    // React 18、19 对布尔属性的处理不同，字符串 true 都会保留 inert。
    ...(on ? {} : { inert: 'true', 'aria-hidden': 'true' }),
  }, h('div', { className: 'omd-blockClip' },
    h('div', { className: 'omd-blockContent' }, body))))
}
