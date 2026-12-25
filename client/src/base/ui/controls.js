import { React, h, PRIMITIVES } from '../platform/host.js'
export function useSavedTimeout(saved, setSaved) {
  React.useEffect(() => {
    if (!saved) return
    const timer = setTimeout(() => setSaved(false), 1500)
    return () => clearTimeout(timer)
  }, [saved, setSaved])
}
/** 退化的弹层容器：只补宿主的表面视觉，其余照旧。 */
const FallbackSurface = React.forwardRef(function FallbackSurface({ children, className, ...rest }, ref) {
  return React.createElement(
    'div',
    { ...rest, ref, className: `${className ?? ''} omd-panelFallback` },
    children,
  )
})

export const MenuSurface = PRIMITIVES.MenuSurface ?? FallbackSurface

/** 退化的图标：画一个中性齿轮 / 叉，避免整块空白。 */
const FallbackIcon = (path) => function IconFallback(props) {
  return React.createElement(
    'svg',
    { viewBox: '0 0 16 16', width: props.size ?? 16, height: props.size ?? 16, 'aria-hidden': true },
    React.createElement('path', { fill: 'currentColor', d: path }),
  )
}

export const IconSettingsOutlineRegular = PRIMITIVES.IconSettingsOutlineRegular
  ?? FallbackIcon('M8 5.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6Zm0 1.6a1.2 1.2 0 1 1 0 2.4 1.2 1.2 0 0 1 0-2.4Zm6.4 1.2c0 .34-.03.66-.09.98l1.09.85-1.2 2.08-1.3-.52c-.5.42-1.07.75-1.7.96l-.2 1.38h-2.4l-.2-1.38a5.2 5.2 0 0 1-1.7-.96l-1.3.52-1.2-2.08 1.09-.85a5.4 5.4 0 0 1 0-1.96L2.6 6.37l1.2-2.08 1.3.52c.5-.42 1.07-.75 1.7-.96l.2-1.38h2.4l.2 1.38c.63.21 1.2.54 1.7.96l1.3-.52 1.2 2.08-1.09.85c.06.32.09.64.09.98Z')
export const IconCloseOutlineRegular = PRIMITIVES.IconCloseOutlineRegular
  ?? FallbackIcon('M4.2 3.4 8 7.2l3.8-3.8 1.4 1.4L9.4 8.6l3.8 3.8-1.4 1.4L8 10l-3.8 3.8-1.4-1.4 3.8-3.8-3.8-3.8 1.4-1.4Z')
/**
 * 胶囊开关：一条圆角轨道，里面一枚圆钮，右侧跟一句状态文案。
 *
 * 设置页板块的「功能开关」与输入框右侧的峰谷开关都用它，保证同一控件在
 * 两个位置看起来是同一个东西。文案由调用方给（设置页是「已开启／已关闭」，
 * 峰谷在文案后面再挂一段时段）。
 *
 * @param {object} props
 * @param {boolean} props.on 当前是否打开。
 * @param {string} props.label 文案。
 * @param {() => void} props.onClick 点击切换。
 * @param {string} [props.title] 悬停说明。
 * @param {string} [props.ariaLabel] 无障碍名称；有可见文案时可不传。
 * @param {boolean} [props.disabled] 不可点时置灰。
 * @param {boolean} [props.busy] 写入中：轨道转黄、文案换成「切换中」。
 * @param {boolean} [props.error] 出错：文案用错误色。
 * @param {import('react').ReactNode} [props.extra] 文案右侧的补充信息。
 */
export function CapsuleSwitch(props) {
  const { on, label, onClick, title, ariaLabel, disabled, busy, error, extra } = props
  return h(
    'button',
    {
      type: 'button',
      className: 'omd-switch',
      role: 'switch',
      'aria-checked': on ? 'true' : 'false',
      'data-on': on ? 'true' : 'false',
      ...(busy ? { 'data-busy': 'true' } : {}),
      disabled,
      onClick,
      ...(title === undefined ? {} : { title }),
      ...(ariaLabel === undefined ? {} : { 'aria-label': ariaLabel }),
    },
    h('span', { className: 'omd-switchTrack', 'aria-hidden': true }, h('span', { className: 'omd-switchThumb' })),
    h(
      'span',
      { className: 'omd-switchText' },
      h('span', { className: 'omd-switchLabel', ...(error ? { 'data-error': 'true' } : {}) }, label),
      extra ?? null,
    ),
  )
}
export function CloseIcon() {
  return h('svg', { viewBox: '0 0 16 16', width: 12, height: 12, 'aria-hidden': true },
    h('path', { d: 'M4 4l8 8M12 4l-8 8', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', fill: 'none' }))
}
