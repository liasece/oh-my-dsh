import { HISTORY_MIN, HISTORY_MAX, SUGGESTION_CHOICES, useCandidateEditor } from '../logic/editor.js'
import { React, h } from '../../../base/platform/host.js'
import { format } from '../../../base/text.js'
import { useQuery } from '../../../base/ui/query.js'
import { useSectionEnabled } from '../../../base/ui/settings.js'
import { useSavedTimeout, CloseIcon } from '../../../base/ui/controls.js'

const CANDIDATES_NS = 'oh-my-dsh.candidates'
const candidatesZh = {
  'hint.acceptFirst': '采纳这条候选',
  'hint.dismiss': '关闭本次候选',
  'hint.group': '提示词候选',
  'hint.failed': '请求失败：{error}',
  'hint.empty': '本轮未生成：{reason}',
  'settings.title': '输入框候选',
  'settings.enabled': '功能开关',
  'settings.enabledHint': '关掉后不再生成候选，输入框上方的这一行也不会出现。',
  'settings.on': '已开启',
  'settings.off': '已关闭',
  'settings.intro': '每回合结束后，用这个会话自己的模型读最近几条消息，生成几条下一条提示词候选，停在输入框上方；按 Tab 采纳第一条。',
  'settings.maxSuggestions': '最多生成几条建议',
  'settings.maxSuggestionsHint': '模型可以少给，但不会超过这个数。',
  'settings.maxSuggestionsUnit': '{count} 条',
  'settings.historyMessages': '送给模型的最近消息条数',
  'settings.historyMessagesHint': '用户消息与助手消息各算一条；最近的用户消息总会带上。',
  'settings.saved': '已保存',
  'settings.saveFailed': '保存失败：{error}',
  'settings.invalidNumber': '请输入 1 到 40 之间的整数。',
  'settings.notWritable': '当前配置不可写：宿主没有提供可编辑的配置层。',
  'settings.unavailable': '宿主还没有提供这份配置，稍后再打开这一页。',
}
const candidatesEn = {
  'hint.acceptFirst': 'Accept this candidate',
  'hint.dismiss': 'Dismiss these candidates',
  'hint.group': 'Prompt candidates',
  'hint.failed': 'Request failed: {error}',
  'hint.empty': 'No suggestions this turn: {reason}',
  'settings.title': 'Prompt candidates',
  'settings.enabled': 'Feature switch',
  'settings.enabledHint': 'When off, no candidates are generated and the row above the composer stays hidden.',
  'settings.on': 'On',
  'settings.off': 'Off',
  'settings.intro': 'After each turn, the conversation model reads the latest messages and proposes a few next prompts above the composer. Press Tab to accept the first one.',
  'settings.maxSuggestions': 'Maximum suggestions',
  'settings.maxSuggestionsHint': 'The model may return fewer, never more.',
  'settings.maxSuggestionsUnit': '{count}',
  'settings.historyMessages': 'Recent messages read by the model',
  'settings.historyMessagesHint': 'User and assistant messages each count; the newest user message is always included.',
  'settings.saved': 'Saved',
  'settings.saveFailed': 'Could not save: {error}',
  'settings.invalidNumber': 'Enter a whole number from 1 to 40.',
  'settings.notWritable': 'Configuration is read-only: the host exposes no editable layer.',
  'settings.unavailable': 'The host does not serve this configuration yet; reopen this page later.',
}
/**
 * 这些原因都是正常情况（回合没结束、模型这轮没给东西等），不打扰用户；
 * 其余原因属于真出问题，值得在输入框上方说一句。
 */
const QUIET_REASONS = new Set([
  'disabled',
  'session-inactive',
  'aborted',
  'not-at-turn-end',
  'no-assistant-text',
  'no-request-header',
  'no-user-message',
  'no-candidates',
])

/** 只有裸 Tab 才算采纳手势：带修饰键、输入法组合中或长按重复都放行。 */
function isPlainTab(gesture) {
  return gesture.code === 'Tab' && !gesture.shift && !gesture.control && !gesture.alt && !gesture.meta
    && !gesture.composing && !gesture.repeat
}

export function registerCandidates(ctx, settings, suggestions, inputOf) {
  ctx.effect(() => ctx.locale.register(CANDIDATES_NS, { zh: candidatesZh, en: candidatesEn }), 'oh-my-dsh: candidates dictionaries')
  // 槽位一般会注入 `t`；万一没有，退回自己绑定的同一个命名空间。
  const fallback = ctx.locale.bind(CANDIDATES_NS)

  // 槽位可能原地切换会话，不能把上个会话的候选、错误或 Tab 操作交给新的输入框。
  function CandidateRow(props) {
    return h(SessionCandidates, { ...props, key: props.sessionId })
  }

  function SessionCandidates(props) {
    const { sessionId, useSession, useInput, inputActions, t } = props
    const enabled = useSectionEnabled(settings, 'candidates')
    const running = useSession(session => session?.running === true)
    const draftEmpty = useInput(input => (input?.draft ?? '') === '' && (input?.attachmentIds?.length ?? 0) === 0)
    const editable = useInput(input => input?.phase !== 'submitting' && input?.phase !== 'adjudicating')
    const tr = typeof t === 'function' ? t : fallback

    const reply = useQuery(suggestions, enabled && !running && sessionId ? sessionId : null)
    const [dismissed, dismissReply] = React.useState(false)
    React.useEffect(() => {
      if (running || !enabled) dismissReply(false)
    }, [running, enabled])
    const value = reply?.value
    const shown = !dismissed && reply?.status !== 'loading'
    const items = shown ? value?.suggestions ?? null : null
    const problem = !shown ? null : reply?.status === 'error'
      ? format(tr('hint.failed'), { error: reply.message })
      : value && !items?.length && !QUIET_REASONS.has(value.reason)
        ? format(tr('hint.empty'), { reason: value.reason }) : null
    const root = React.useRef(null)
    const scroller = React.useRef(null)

    const visible = enabled && items !== null && items.length > 0 && draftEmpty && editable && !running
    const noteVisible = enabled && !visible && problem !== null && draftEmpty && editable && !running

    /**
     * 把键盘交回输入框。
     *
     * 0.3.0 起 dock 的 `inputActions` 只剩文本与插入点，焦点动作搬到了
     * `conversation.input.for(actx)` 的输入门面上；点过候选按钮后不还焦点，
     * 再按 Tab 就落不在输入框里，键盘采纳会失效。旧宿主的 `inputActions.focus`
     * 仍然保留作兜底。
     */
    const focusComposer = React.useCallback(() => {
      const input = inputOf(sessionId)
      if (input?.focus) input.focus()
      else inputActions.focus?.()
    }, [sessionId, inputActions])

    const accept = React.useCallback(index => {
      const text = items?.[index]
      if (text === undefined) return false
      const span = inputActions.captureInsertion?.()
      const inserted = inputActions.insertText(text, span)
      // 宿主会拒绝过期的插入点，不能用 setDraft 覆盖刚输入的新内容。
      if (!inserted) return false
      dismissReply(true)
      return true
    }, [items, inputActions])

    const dismiss = React.useCallback(() => {
      dismissReply(true)
      focusComposer()
    }, [focusComposer])

    // 只有候选可见时才占用输入框里的 Tab；其余 Tab 用法保持原生。
    React.useEffect(() => {
      if (!visible) return
      return ctx.shortcuts.observeFixedInput(input => {
        if (input.type !== 'keydown' || input.gesture.defaultPrevented || !isPlainTab(input.gesture)) return
        if (input.context.region !== 'editable' || input.context.modal !== null) return
        // 只接管当前这个 composer 座位里的 Tab；别处的编辑区不受影响。
        const seat = root.current?.closest('[data-composer-seat]')
        if (!seat || !(input.context.target instanceof Node) || !seat.contains(input.context.target)) return
        if (accept(0)) input.consume()
      })
    }, [visible, accept])

    // 候选可能很长：滚轮停在条上时转成横向滚动（React 的 onWheel 是 passive 的，只能手动挂）。
    React.useEffect(() => {
      const el = scroller.current
      if (!el) return
      const onWheel = event => {
        if (event.deltaY === 0 || el.scrollWidth <= el.clientWidth) return
        event.preventDefault()
        const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? el.clientWidth : 1
        const step = event.deltaX !== 0 ? event.deltaX * scale : Math.sign(event.deltaY) * Math.min(Math.abs(event.deltaY) * scale, 60)
        el.scrollLeft += step
      }
      el.addEventListener('wheel', onWheel, { passive: false })
      return () => el.removeEventListener('wheel', onWheel)
    }, [visible, items])

    if (!visible) {
      if (!noteVisible) return null
      return h('div', { className: 'dpc-dock', 'data-dsh-prompt-candidates': true },
        h('div', { className: 'dpc-bar' },
          h('div', { className: 'dpc-note', title: problem }, problem),
          h('button', {
            type: 'button',
            className: 'dpc-close',
            title: tr('hint.dismiss'),
            'aria-label': tr('hint.dismiss'),
            onClick: dismiss,
          }, h(CloseIcon))))
    }
    // 按钮按下时保持编辑器焦点；它们是 Tab 与关闭的指针替身。
    const keepFocus = event => event.preventDefault()
    return h('div', { ref: root, className: 'dpc-dock', 'data-dsh-prompt-candidates': true },
      h('div', { className: 'dpc-bar', role: 'group', 'aria-label': tr('hint.group') },
        h('span', { className: 'dpc-key', title: tr('hint.acceptFirst') }, 'Tab'),
        h('div', { className: 'dpc-scroll', ref: scroller },
          items.map((text, index) => h('button', {
            key: `${index}:${text}`,
            type: 'button',
            className: 'dpc-chip',
            ...(index === 0 ? { 'data-first': '' } : {}),
            title: text,
            'aria-label': index === 0 ? `${tr('hint.acceptFirst')}: ${text}` : text,
            onMouseDown: keepFocus,
            onClick: () => {
              accept(index)
              focusComposer()
            },
          }, text))),
        h('button', {
          type: 'button',
          className: 'dpc-close',
          title: tr('hint.dismiss'),
          'aria-label': tr('hint.dismiss'),
          onMouseDown: keepFocus,
          onClick: dismiss,
        }, h(CloseIcon))))
  }

  /** 一行设置：标题、说明、右侧控件。 */
  function settingsRow(title, hint, control) {
    return h('div', { className: 'omd-setRow omd-responsiveRow' },
      h('div', { className: 'omd-setText' },
        h('div', { className: 'omd-setTitle' }, title),
        h('div', { className: 'omd-setHint' }, hint)),
      control)
  }

  /**
   * 设置页：改一下就写，没有保存按钮。
   *
   * 写入成功后宿主的表单快照会回来，页面跟着刷新；失败时按错误码提示。
   */
  function CandidateSettings(props) {
    const tr = typeof props.t === 'function' ? props.t : fallback
    const { view, draft, setDraft, saved, setSaved, error, write, commitHistory, disabled } = useCandidateEditor(settings, tr)
    useSavedTimeout(saved, setSaved)
    // 标题与功能开关由合并页的板块头负责，这里只画这一段的设置内容。
    return h('section', { className: 'omd-set', 'data-dsh-prompt-candidates-settings': true },
      h('p', { className: 'omd-setIntro' }, tr('settings.intro')),
      settingsRow(
        tr('settings.maxSuggestions'),
        tr('settings.maxSuggestionsHint'),
        h('label', { className: 'omd-selectWrap' },
          h('span', { className: 'omd-srOnly' }, tr('settings.maxSuggestions')),
          h('select', {
            className: 'omd-select',
            value: view.maxSuggestions,
            disabled,
            onChange: event => write('maxSuggestions', Number(event.target.value)),
          }, SUGGESTION_CHOICES.map(count => h(
            'option',
            { key: count, value: count },
            format(tr('settings.maxSuggestionsUnit'), { count }),
          )))),
      ),
      settingsRow(
        tr('settings.historyMessages'),
        tr('settings.historyMessagesHint'),
        h('input', {
          className: 'omd-number',
          type: 'number',
          min: HISTORY_MIN,
          max: HISTORY_MAX,
          step: 1,
          value: draft,
          disabled,
          'aria-label': tr('settings.historyMessages'),
          onChange: event => setDraft(event.target.value),
          onBlur: commitHistory,
          onKeyDown: event => {
            if (event.key !== 'Enter' || event.nativeEvent?.isComposing) return
            event.preventDefault()
            commitHistory()
          },
        }),
      ),
      view.status === 'unavailable'
        ? h('p', { className: 'omd-setMsg omd-setNote' }, tr('settings.unavailable'))
        : view.writable ? null : h('p', { className: 'omd-setMsg omd-setNote' }, tr('settings.notWritable')),
      error === null ? null : h('p', { className: 'omd-setMsg omd-setError', role: 'alert' }, error),
      saved && error === null ? h('p', { className: 'omd-setMsg omd-setSaved' }, tr('settings.saved')) : null,
    )
  }
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock',
    id: 'oh-my-dsh.candidates',
    order: 30,
    locale: CANDIDATES_NS,
    inject: () => ({}),
  }, CandidateRow))
  // 设置页由 registerUi 统一注册；这里只交出本功能的设置内容。
  return { t: fallback, Settings: CandidateSettings }
}
