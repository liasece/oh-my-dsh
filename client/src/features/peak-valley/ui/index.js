import { React, ReactDOM, h } from '../../../base/platform/host.js'
import { format } from '../../../base/text.js'
import { windowAt, formatClock } from '../../../../../lib/peak-valley/period.js'
import { CapsuleSwitch, IconSettingsOutlineRegular, IconCloseOutlineRegular, MenuSurface } from '../../../base/ui/controls.js'
import { useAnchoredPanel } from '../../../base/ui/floating.js'
import { TIME_ZONE, sessionOn, readState } from '../logic/routes.js'

const PEAK_VALLEY_NS = 'oh-my-dsh.peak-valley'
const peakValleyZh = {
  chipOn: '峰谷动态',
  chipOff: '峰谷已关闭',
  chipPeak: '峰时',
  chipOffPeak: '谷时',
  chipEnable: '开启峰谷动态：按当前时段选真实路由',
  chipDisable: '关闭峰谷动态：切到退出目标',
  chipBusy: '切换中…',
  chipFailed: '切换失败：{error}',
  chipFailedShort: '开关失败',
  openSettings: '打开峰谷动态设置',
  close: '关闭',
  stateLabel: '峰谷动态',
  featureLabel: '功能开关',
  featureHint: '关掉后不再改动任何会话的模型位；下面这些设置原样保留，重新打开即恢复。',
  featureOn: '已开启',
  featureOff: '已关闭',
  defaultState: '按会话开启',
  defaultStateHint: '开关只作用于单个会话；新建会话沿用你上一次切换的结果，已有会话不受影响。',
  statesCount: '已开启 {count} 个会话',
  nextSessionOn: '新会话：开',
  nextSessionOff: '新会话：关',
  routeHint: '填写 provider 与 model，保存后立即生效。',
  timeZoneLabel: '参考时区',
  timeZoneHint: '峰谷时段按这个时区判定，默认 Asia/Shanghai。',
  overridesLabel: '按会话覆盖',
  overridesNone: '没有会话与默认值不同。',
  overridesCount: '有 {count} 个会话与默认值不同。',
  overridesClear: '全部恢复默认',
  saved: '已保存',
  invalid: '时区与窗口外路由的 provider/model 都不能为空。',
  invalidWindow: '每个时段的时间必须是合法 HH:MM，provider 与 model 也不能为空。',
  chipOutside: '时段外',
  windowsLabel: '时段表',
  windowsHint: '落在某个时段内就用该时段的模型；时段只在工作日生效，周末与时段外走下面的路由。',
  windowLabel: '时段 {index}',
  startLabel: '开始',
  endLabel: '结束',
  addWindow: '添加时段',
  remove: '删除',
  offPeakHint: '时段之外（含周末）使用的路由。',
  title: '峰谷动态',
  description: '按 DeepSeek 官方峰谷时段，用 DSH 原生模型选择在两条真实路由之间切换。选中「峰谷动态」的会话即由本插件托管，跨时段自动改写。',
  state: '本会话',
  stateOn: '托管中',
  stateOff: '已关闭',
  currentPeriod: '当前时段',
  periodPeak: '峰时（全价）',
  periodOffPeak: '谷时（半价）',
  peakRoute: '峰时路由',
  offPeakRoute: '谷时路由',
  notConfigurable: '本部署没有开放峰谷配置的写入，这里只显示当前值。',
  saveFailed: '保存失败：{error}',
  providerLabel: '提供方',
  modelLabel: '模型',
  catalogFailed: '暂时无法读取模型列表，已保留当前配置。',
  catalogRetry: '重新加载模型',
  noSession: '当前没有打开的会话。',
}

const peakValleyEn = {
  chipOn: 'Peak/Valley',
  chipOff: 'Peak/Valley off',
  chipPeak: 'Peak',
  chipOffPeak: 'Off-peak',
  chipEnable: 'Enable Peak/Valley: route by the current period',
  chipDisable: 'Disable Peak/Valley: switch to the exit target',
  chipBusy: 'Switching…',
  chipFailed: 'Switch failed: {error}',
  chipFailedShort: 'Toggle failed',
  openSettings: 'Open Peak/Valley settings',
  close: 'Close',
  stateLabel: 'Peak/Valley',
  featureLabel: 'Feature switch',
  featureHint: 'When off, no session model is touched; the settings below stay as they are and take effect again when you turn it back on.',
  featureOn: 'On',
  featureOff: 'Off',
  defaultState: 'Per-session',
  defaultStateHint: 'The switch applies to one session. New sessions start at your last toggle; existing sessions are untouched.',
  statesCount: '{count} session(s) on',
  nextSessionOn: 'New sessions: on',
  nextSessionOff: 'New sessions: off',
  routeHint: 'Provider and model; saved values take effect immediately.',
  timeZoneLabel: 'Reference time zone',
  timeZoneHint: 'Peak windows are evaluated in this zone; defaults to Asia/Shanghai.',
  overridesLabel: 'Per-session overrides',
  overridesNone: 'No session differs from the default.',
  overridesCount: '{count} session(s) differ from the default.',
  overridesClear: 'Reset all to default',
  saved: 'Saved',
  invalid: 'Time zone and the outside-window route both need a provider and a model.',
  invalidWindow: 'Every window needs a valid HH:MM range and a provider plus model.',
  chipOutside: 'Outside windows',
  windowsLabel: 'Time windows',
  windowsHint: 'A window uses its own model while active. Windows apply on weekdays; weekends and gaps use the route below.',
  windowLabel: 'Window {index}',
  startLabel: 'Start',
  endLabel: 'End',
  addWindow: 'Add window',
  remove: 'Remove',
  offPeakHint: 'Route used outside every window, including weekends.',
  title: 'Peak/Valley',
  description: 'Switch between two real routes on DeepSeek official peak and off-peak hours through the native model selection. A session that selects Peak/Valley is managed and rewritten when the period changes.',
  state: 'This session',
  stateOn: 'Managed',
  stateOff: 'Off',
  currentPeriod: 'Current period',
  periodPeak: 'Peak (full price)',
  periodOffPeak: 'Off-peak (half price)',
  peakRoute: 'Peak route',
  offPeakRoute: 'Off-peak route',
  notConfigurable: 'This deployment does not expose Peak/Valley config writes; the current values are read-only here.',
  saveFailed: 'Save failed: {error}',
  providerLabel: 'Provider',
  modelLabel: 'Model',
  catalogFailed: 'Could not load models. Your current configuration is still available.',
  catalogRetry: 'Reload models',
  noSession: 'No session is open.',
}

export function registerPeakValley(ctx, form, catalog, PeakValleySettings) {
  ctx.effect(() => ctx.locale.register(PEAK_VALLEY_NS, { zh: peakValleyZh, en: peakValleyEn }), 'oh-my-dsh: peak-valley dictionaries')
  const t = ctx.locale.bind(PEAK_VALLEY_NS)

  const settingsActions = () => ({
    catalog,
    readState: () => readState(form),
    setFeatureEnabled: on => form.toggle('peakValley', on),
    saveRoutes: form.route,
    clearSessions: form.clearSessions,
  })
  // -----------------------------------------------------------------
  // 输入框右侧的开关胶囊（齿轮弹出同一份设置）
  // -----------------------------------------------------------------
  ctx.slots.inject('conversation.input.right', () =>
    ctx.slots.register(
      {
        name: 'conversation.input.right',
        id: 'oh-my-dsh.peak-valley-toggle',
        order: 10,
        locale: PEAK_VALLEY_NS,
        inject: (sessionId) => {
          return {
            sessionId, PeakValleySettings,
            settingsActions,
            readState: () => readState(form),
            setEnabled: (next) => form.session(sessionId, next),
            subscribe: form.subscribe,
          }
        },
      },
      props => h(PeakValleyChip, { ...props, key: props.sessionId }),
    ),
  )

  // 设置页只有一个（见 registerUi）：这里只交出本功能那一段的渲染入口，
  // 由合并页按板块摆放。
  return { t, Settings: PeakValleySettings, actions: settingsActions }
}

/**
 * 输入框右侧的开关胶囊。
 *
 * 状态来自配置里 `sessions[sessionId]`：这个会话打开过就是开，否则就是关，
 * 与会话选了哪个模型无关。点一下写回配置，宿主下一次请求就按新值走。
 */
function PeakValleyChip({ sessionId, PeakValleySettings, subscribe, readState, setEnabled, settingsActions, t }) {
  const [, refresh] = React.useReducer(n => n + 1, 0)
  React.useEffect(() => subscribe(() => refresh()), [subscribe])
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState(null)
  // 齿轮弹出一个「宿主同款」浮层：portal 到 body，避免被输入框裁切。
  const state = readState()
  const [showPanel, setShowPanel] = React.useState(false)
  React.useEffect(() => {
    if (!state.enabled) setShowPanel(false)
  }, [state.enabled])
  const rootRef = React.useRef(null)
  const panelRef = React.useRef(null)

  // 点浮层外面或按 Esc 关闭，与宿主菜单的手感一致。
  React.useEffect(() => {
    if (!showPanel) return undefined
    const onDown = (event) => {
      if (rootRef.current?.contains(event.target) === true) return
      if (panelRef.current?.contains(event.target) === true) return
      setShowPanel(false)
    }
    const onKey = (event) => {
      if (event.key === 'Escape' && !event.isComposing) {
        setShowPanel(false)
        rootRef.current?.querySelector('.pvm-gear')?.focus()
      }
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [showPanel])
  const [, setTick] = React.useState(0)

  // 跨时段后时段标签要跟着变：15 秒一跳，开销可忽略。
  React.useEffect(() => {
    if (!state.enabled) return undefined
    const timer = setInterval(() => setTick((value) => value + 1), 15000)
    return () => clearInterval(timer)
  }, [state.enabled])

  const on = sessionOn(state, sessionId)

  // 当前命中的时段（没有命中就走窗口外路由）。
  const now = new Date()
  const hit = windowAt(state.peakWindows, now, state.timeZone ?? TIME_ZONE)

  const onClick = () => {
    if (busy) return
    setError(null)
    setBusy(true)
    setEnabled(!on)
      .then((accepted) => {
        if (accepted === false) throw new Error(t('notConfigurable'))
        // 这里刻意不直接改模型位：轮次进行中换模型会让下一次请求在工具循环
        // 中途换路由，服务端会拒绝「thinking 没有原样传回」。模型位由宿主
        // 在轮次之间统一对齐（切完开关宿主会立刻对齐一次，不必等巡检）。
        return undefined
      })
      .catch((failure) => {
        setError(format(t('chipFailed'), { error: failure?.message ?? String(failure) }))
      })
      .finally(() => setBusy(false))
  }

  const route = hit === undefined ? state.offPeakRoute : hit.route
  const label = on ? t('chipOn') : t('chipOff')
  const title = error ?? (on
    ? `${t('chipDisable')}\n${route.provider} / ${route.model}`
    : t('chipEnable'))

  // 开关本体：与设置页的「功能开关」同一个胶囊控件。
  const toggle = h(CapsuleSwitch, {
    on,
    busy,
    disabled: busy || !state.writable || !sessionId,
    label: busy ? t('chipBusy') : error !== null ? t('chipFailedShort') : label,
    error: error !== null,
    title,
    ariaLabel: `${t('title')}：${on ? t('stateOn') : t('stateOff')}`,
    onClick,
    extra: on && !busy
      ? h(
        'span',
        { className: 'pvm-period' },
        hit === undefined ? t('chipOutside') : `${formatClock(hit.start)}-${formatClock(hit.end)}`,
      )
      : null,
  })

  // 设置入口：用宿主自己的设置图标，点开同一份设置面板。
  const gear = h(
    'button',
    {
      type: 'button',
      className: 'pvm-iconButton omd-iconButton pvm-gear',
      onClick: () => setShowPanel(!showPanel),
      'aria-expanded': showPanel,
      'aria-haspopup': 'dialog',
      title: t('openSettings'),
      'aria-label': t('openSettings'),
    },
    h(IconSettingsOutlineRegular, { size: 16 }),
  )

  const panelPos = useAnchoredPanel(showPanel, rootRef, panelRef)
  // 弹层里复用设置页组件：两处看到的是同一份配置、同一套动作。
  // 未定位前先隐藏但参与布局，好让 offsetWidth/Height 是真的（官方菜单同做法）。
  const canPortal = typeof document !== 'undefined' && document.body != null
  const panel = !showPanel || settingsActions === undefined || !canPortal ? null : ReactDOM.createPortal(
    h(
      MenuSurface,
      {
        ref: panelRef,
        className: 'pvm-panel omd-panel',
        style: panelPos ?? { visibility: 'hidden', left: 0, top: 0 },
        role: 'dialog',
        'aria-label': t('title'),
      },
      h(
        'div',
        { className: 'pvm-panelHead omd-panelHead' },
        h('span', { className: 'pvm-panelTitle omd-panelTitle' }, t('title')),
        h(
          'button',
          {
            type: 'button',
            className: 'pvm-iconButton omd-iconButton',
            title: t('close'),
            'aria-label': t('close'),
            onClick: () => setShowPanel(false),
          },
          h(IconCloseOutlineRegular, { size: 16 }),
        ),
      ),
      h('div', { className: 'pvm-panelBody omd-panelBody' }, h(PeakValleySettings, { ...settingsActions(), t, compact: true })),
    ),
    document.body,
  )

  // 功能整体关掉时开关不出现：此时宿主也不会改动任何会话的模型位。
  if (!state.enabled) return null

  return h(
    'span',
    { className: 'pvm-root', ref: rootRef },
    toggle,
    gear,
    panel,
    error !== null ? h('span', { className: 'pvm-errorDot', title: error, 'aria-hidden': true }) : null,
  )
}
