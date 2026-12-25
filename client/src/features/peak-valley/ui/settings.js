import { React, h } from '../../../base/platform/host.js'
import { format } from '../../../base/text.js'
import { useQuery } from '../../../base/ui/query.js'
import { windowAt, formatClock } from '../../../../../lib/peak-valley/period.js'
import { CapsuleSwitch, useSavedTimeout } from '../../../base/ui/controls.js'
import { TIME_ZONE, TIME_ZONE_OPTIONS, clockOptions, useRouteEditor } from '../logic/routes.js'

/** 设置页：默认开关 + 时段表（时间 + 模型）+ 窗口外路由 + 时区 + 覆盖清理。 */
export function PeakValleySettings({ readState, setFeatureEnabled, saveRoutes, clearSessions, catalog, t, compact = false, embedded = false }) {
  const state = readState()
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState(null)
  const [saved, setSaved] = React.useState(false)

  const models = useQuery(catalog, state.enabled ? 'models' : null)
  const groups = models?.value ?? []
  const { draft, setWindow, addWindow, removeWindow, setTimeZone, setOffRoute } =
    useRouteEditor(state, saveRoutes, t, setError, setSaved)

  const writable = state.writable
  const hit = windowAt(state.peakWindows, new Date(), state.timeZone ?? TIME_ZONE)
  const overrides = Object.keys(state.sessions ?? {}).length
  const routeText = (route) => (route === undefined ? '—' : `${route.provider} / ${route.model}`)
  /** 当前开启了峰谷动态的会话数。 */
  const enabledCount = Object.values(state.sessions ?? {}).filter((value) => value === true).length

  /** 保存提示只闪一下，不打断编辑。 */
  useSavedTimeout(saved, setSaved)

  const run = (operation, label) => {
    if (busy || !writable) return
    setBusy(true)
    setError(null)
    setSaved(false)
    Promise.resolve().then(operation)
      .then((accepted) => {
        if (accepted === false) throw new Error(label)
        setSaved(true)
      })
      .catch((failure) => {
        setError(format(t('saveFailed'), { error: failure?.message ?? String(failure) }))
      })
      .finally(() => setBusy(false))
  }

  /**
   * 时间下拉：15 分钟一档。
   *
   * 当前值若不在这一档网格上（例如手写过 09:07），保留成一个选项，不擅自改配置。
   * @param value 当前 `HH:MM`。
   * @param onChange 变更回调。
   * @param label 无障碍标签。
   */
  const clockSelect = (value, onChange, label) => {
    const options = clockOptions()
    const normalized = typeof value === 'string' ? value : ''
    const list = options.includes(normalized) || normalized === '' ? options : [normalized, ...options]
    return h(
      'label',
      { className: 'pvm-selectWrap' },
      h('span', { className: 'pvm-srOnly' }, label),
      h(
        'select',
        {
          className: 'pvm-select',
          value: normalized,
          disabled: !writable || busy,
          onChange: (event) => onChange(event.target.value),
        },
        normalized === '' ? h('option', { value: '' }, label) : null,
        list.map((option) => h('option', { key: option, value: option }, option)),
      ),
    )
  }

  /**
   * 一组 provider / model 下拉。
   *
   * 选项来自宿主目录；当前值若不在目录里（刚被下线、或手工填过），
   * 仍然保留为一个选项，避免"打开设置就悄悄改掉配置"。
   * @param value 当前路由。
   * @param onChange 变更回调。
   * @param labelPrefix 无障碍标签前缀。
   */
  const routeSelects = (value, onChange, labelPrefix) => {
    const providerIds = groups.map((group) => group.id)
    const models = groups.find((group) => group.id === value.provider)?.models ?? []
    const providerOptions = providerIds.includes(value.provider) || value.provider === ''
      ? providerIds
      : [value.provider, ...providerIds]
    const modelIds = models.map((model) => model.id)
    const modelOptions = modelIds.includes(value.model) || value.model === ''
      ? modelIds
      : [value.model, ...modelIds]
    const modelName = (id) => models.find((model) => model.id === id)?.name ?? id

    return h(
      'div',
      { className: 'pvm-inputs pvm-route' },
      h(
        'label',
        { className: 'pvm-selectWrap' },
        h('span', { className: 'pvm-srOnly' }, `${labelPrefix} ${t('providerLabel')}`),
        h(
          'select',
          {
            className: 'pvm-select',
            value: value.provider,
            title: value.provider,
            disabled: !writable || busy,
            onChange: (event) => {
              const provider = event.target.value
              // 换 provider 时，模型跟着落到该 provider 的第一个模型。
              const nextModels = groups.find((group) => group.id === provider)?.models ?? []
              const keep = nextModels.some((model) => model.id === value.model)
              onChange({ provider, model: keep ? value.model : (nextModels[0]?.id ?? '') })
            },
          },
          value.provider === '' ? h('option', { value: '' }, t('providerLabel')) : null,
          providerOptions.map((id) => h('option', { key: id, value: id }, id)),
        ),
      ),
      h(
        'label',
        { className: 'pvm-selectWrap' },
        h('span', { className: 'pvm-srOnly' }, `${labelPrefix} ${t('modelLabel')}`),
        h(
          'select',
          {
            className: 'pvm-select',
            value: value.model,
            title: value.model,
            disabled: !writable || busy || modelOptions.length === 0,
            onChange: (event) => onChange({ provider: value.provider, model: event.target.value }),
          },
          value.model === '' ? h('option', { value: '' }, t('modelLabel')) : null,
          modelOptions.map((id) => h('option', { key: id, value: id }, modelName(id) === id ? id : `${modelName(id)} · ${id}`)),
        ),
      ),
    )
  }

  /** 一个时段行：时间区间 + 该区间的模型 + 删除。 */
  const windowRow = (row, index) => h(
    'div',
    { className: 'pvm-field', key: `window-${index}` },
    h(
      'div',
      { className: 'pvm-fieldHead' },
      h('span', null, t('windowLabel', { index: index + 1 })),
      h(
        'button',
        {
          type: 'button',
          className: 'pvm-linkButton',
          disabled: !writable || busy,
          onClick: () => removeWindow(index),
        },
        t('remove'),
      ),
    ),
    h(
      'div',
      { className: 'pvm-inputs' },
      clockSelect(row.start, (start) => setWindow(index, { start }), `${t('windowLabel', { index: index + 1 })} ${t('startLabel')}`),
      clockSelect(row.end, (end) => setWindow(index, { end }), `${t('windowLabel', { index: index + 1 })} ${t('endLabel')}`),
    ),
    routeSelects(
      { provider: row.provider, model: row.model },
      (next) => setWindow(index, next),
      t('windowLabel', { index: index + 1 }),
    ),
  )

  return h(
    'div',
    { className: 'pvm-section' },
    // 独立的设置页（齿轮浮层）自带标题与说明；并入合并页时标题和开关
    // 由板块头负责，这里从简介开始画。
    compact || embedded ? null : h('h2', { className: 'pvm-heading' }, t('title')),
    compact ? null : h('p', { className: 'pvm-intro' }, t('description')),

    // 功能开关：关掉后宿主空转，界面上的开关与会话覆盖都随之失效。
    // 合并页把开关放在板块头（收起时也够得着），这里就不重复画了。
    embedded ? null : h(
      'div',
      { className: 'pvm-row omd-responsiveRow' },
      h(
        'div',
        { className: 'pvm-rowText' },
        h('div', { className: 'pvm-rowTitle' }, t('featureLabel')),
        h('div', { className: 'pvm-rowHint' }, t('featureHint')),
      ),
      h(CapsuleSwitch, {
        on: state.enabled,
        disabled: !writable || busy,
        label: state.enabled ? t('featureOn') : t('featureOff'),
        ariaLabel: t('featureLabel'),
        onClick: () => run(() => setFeatureEnabled(!state.enabled), t('notConfigurable')),
      }),
    ),

    // 说明性行：开关是按会话的，这里没有「全局默认」。
    h(
      'div',
      { className: 'pvm-row omd-responsiveRow' },
      h(
        'div',
        { className: 'pvm-rowText' },
        h('div', { className: 'pvm-rowTitle' }, t('defaultState')),
        h('div', { className: 'pvm-rowHint' }, t('defaultStateHint')),
      ),
      h(
        'span',
        { className: 'pvm-badge' },
        `${t('statesCount', { count: enabledCount })} · ${state.lastToggle?.on ? t('nextSessionOn') : t('nextSessionOff')}`,
      ),
    ),

    // 此刻生效的路由。
    h(
      'div',
      { className: 'pvm-row omd-responsiveRow' },
      h(
        'div',
        { className: 'pvm-rowText' },
        h('div', { className: 'pvm-rowTitle' }, t('currentPeriod')),
        h('div', { className: 'pvm-value' }, routeText(hit === undefined ? state.offPeakRoute : hit.route)),
      ),
      h(
        'span',
        { className: 'pvm-badge' },
        hit === undefined ? t('chipOutside') : `${formatClock(hit.start)}-${formatClock(hit.end)}`,
      ),
    ),

    models?.status === 'error' ? h('div', { className: 'pvm-actions' },
      h('p', { role: 'alert', className: 'pvm-error' }, t('catalogFailed')),
      h('button', { type: 'button', className: 'pvm-button', onClick: () => catalog.refresh('models') }, t('catalogRetry')),
    ) : null,

    // 时段表。
    h('div', { className: 'pvm-fieldHead' }, t('windowsLabel')),
    h('div', { className: 'pvm-rowHint' }, t('windowsHint')),
    ...draft.windows.map(windowRow),
    h(
      'div',
      { className: 'pvm-actions' },
      h(
        'button',
        { type: 'button', className: 'pvm-button', disabled: !writable || busy, onClick: addWindow },
        t('addWindow'),
      ),
    ),

    // 窗口外路由。
    h(
      'div',
      { className: 'pvm-field' },
      h('div', { className: 'pvm-fieldHead' }, t('offPeakRoute')),
      h('div', { className: 'pvm-rowHint' }, t('offPeakHint')),
      routeSelects(draft.off, setOffRoute, t('offPeakRoute')),
    ),

    // 时区。
    h(
      'div',
      { className: 'pvm-field' },
      h('div', { className: 'pvm-fieldHead' }, t('timeZoneLabel')),
      h('div', { className: 'pvm-rowHint' }, t('timeZoneHint')),
      h(
        'label',
        { className: 'pvm-selectWrap' },
        h('span', { className: 'pvm-srOnly' }, t('timeZoneLabel')),
        h(
          'select',
          {
            className: 'pvm-select',
            value: draft.timeZone,
            disabled: !writable,
            onChange: (event) => setTimeZone(event.target.value),
          },
          (TIME_ZONE_OPTIONS.includes(draft.timeZone) ? TIME_ZONE_OPTIONS : [draft.timeZone, ...TIME_ZONE_OPTIONS])
            .filter((zone) => typeof zone === 'string' && zone !== '')
            .map((zone) => h('option', { key: zone, value: zone }, zone)),
        ),
      ),
    ),

    // 没有保存按钮：改动即写入，这里只留校验错误与一闪而过的「已保存」。
    error === null && !saved ? null : h(
      'div',
      { className: 'pvm-actions' },
      error === null ? null : h('p', { className: 'pvm-error', role: 'alert' }, error),
      saved && error === null ? h('p', { className: 'pvm-ok' }, t('saved')) : null,
    ),

    // 覆盖清理。
    h(
      'div',
      { className: 'pvm-row omd-responsiveRow' },
      h(
        'div',
        { className: 'pvm-rowText' },
        h('div', { className: 'pvm-rowTitle' }, t('overridesLabel')),
        h('div', { className: 'pvm-rowHint' }, overrides === 0 ? t('overridesNone') : t('overridesCount', { count: overrides })),
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'pvm-button',
          disabled: busy || !writable || overrides === 0,
          onClick: () => run(() => clearSessions(), t('notConfigurable')),
        },
        t('overridesClear'),
      ),
    ),
    writable ? null : h('p', { className: 'pvm-rowHint' }, t('notConfigurable')),
  )
}
