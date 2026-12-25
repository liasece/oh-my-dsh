import { React, h } from '../../../base/platform/host.js'
import { format } from '../../../base/text.js'
import { useSectionEnabled } from '../../../base/ui/settings.js'
import { createDragResolver, sessionIdOfReference, MAX_SESSION_REFERENCES, verdict } from '../logic/references.js'

//#region 拖动引用
/**
 * 拖动引用：把侧栏的一行拖进输入框，落成一条引用。
 *
 * 会话行与工作区行本来就要支持拖动排序，所以行上已经带着 `data-row-key` 和
 * `draggable`。这里不去改宿主的行，只在文档层旁听 `dragstart`，把「拖的是
 * 哪一行」换算成一条引用载荷；落点只认输入框那一带（卡片本身与它的 dock），
 * 因为拖动期间宿主已经在文档层接住了所有落点，不自己划出范围就会把整页都当
 * 成落点。
 *
 * 载荷在 `dragstart` 时一次算完，落点时不再查任何异步数据，于是插入用的 span
 * 与载荷来自同一版草稿。会话引用写成宿主认识的 `dsh-session:` 语法；工作区在
 * 宿主里没有可解析的引用语法，写成「目录引用 + 名字与 ID 的注记」，让模型既
 * 知道去哪个目录读，也知道这是哪个工作区。
 */
const DRAG_REFERENCE_NS = 'oh-my-dsh.drag-reference'
/** 输入框卡片：只在这个盒子（以及它所在的座位）里接受落点。 */
const COMPOSER_CARD = '[data-composer-card]'
/** 输入框座位：卡片周围的 dock 也算输入框的地盘，松手落在提示条上同样有效。 */
const COMPOSER_SEAT = '[data-composer-seat]'
/** 会话正文根节点：靠它判断落点属于哪个会话，避免插到别的会话里。 */
const CONVERSATION_ROOT = '[data-conversation-session]'
/**
 * 提示条里的小图标：与输入框里芯片同一套形状（会话是对话气泡，工作区是文件夹）。
 *
 * 不用宿主的图标组件：精简 profile 里可能没有 primitives 包，这里只是装饰，
 * 自己画一条路径最稳。
 */
function DragHintIcon(props) {
  const session = props.kind === 'session'
  return h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': true, className: 'omd-dropIcon' },
    session
      ? h('path', {
        d: 'M2.6 4.3h10.8v6.4H7.4L4.6 13v-2.3H2.6z',
        stroke: 'currentColor',
        strokeWidth: 1.3,
        strokeLinejoin: 'round',
        fill: 'none',
      })
      : h('path', {
        d: 'M2.2 4.4h4l1.3 1.7h6.3v6.5a1 1 0 0 1-1 1H3.2a1 1 0 0 1-1-1z',
        stroke: 'currentColor',
        strokeWidth: 1.3,
        strokeLinejoin: 'round',
        fill: 'none',
      }))
}

const dragReferenceZh = {
  'settings.title': '拖动引用',
  'settings.description': '把侧栏里的会话或工作区拖到输入框，落下来就是一条引用。会话引用会让 agent 读到那个会话最近的对话；工作区引用带上它的名字、目录和 ID。',
  'settings.enabledHint': '已关闭拖动引用。侧栏的行仍然可以拖动排序。',
  'hint.session': '松开即可引用会话「{label}」',
  'hint.workspace': '松开即可引用工作区「{label}」',
  'hint.drop': '把「{label}」放到输入框里就能引用',
  'hint.dropRow': '松开即可把这一行插成引用',
  'hint.self': '不能把当前会话引用给它自己',
  'hint.limit': '一条消息最多引用 {max} 个会话',
  'hint.busy': '输入框正在发送，等这一条发完再拖',
  'hint.capability': '这一版没有引用服务，插进去的引用发不出去',
  'hint.unresolved': '这一行现在取不到内容，可能刚归档',
  'notice.self': '当前会话不能引用自己：模型读不到自己的对话。',
  'notice.limit': '一条消息最多引用 {max} 个会话，先删掉一条再拖进来。',
  'notice.stale': '这次拖放没落到草稿上，请再拖一次。',
  'notice.capability': '宿主没有注册引用源，插进去的引用会让整条消息发不出去，所以这次没有插入。',
  'notice.unresolved': '这一行对应的记录已经不在列表里，可能刚被归档或删除，所以这次没有插入。',
}
const dragReferenceEn = {
  'settings.title': 'Drag to reference',
  'settings.description': 'Drag a session or workspace row from the sidebar onto the composer and it lands as a reference. A session reference lets the agent read that conversation\'s recent turns; a workspace reference carries its name, directory, and id.',
  'settings.enabledHint': 'Drag to reference is off. Sidebar rows stay draggable for reordering.',
  'hint.session': 'Release to reference session "{label}"',
  'hint.workspace': 'Release to reference workspace "{label}"',
  'hint.drop': 'Drop "{label}" into the composer to reference it',
  'hint.dropRow': 'Release to insert this row as a reference',
  'hint.self': 'You cannot reference the current session',
  'hint.limit': 'A message can reference at most {max} sessions',
  'hint.busy': 'The composer is sending; wait for it to finish',
  'hint.capability': 'This build has no reference source, so an inserted reference could not be sent',
  'hint.unresolved': 'This row has no content right now; it may have just been archived',
  'notice.self': 'The current session cannot reference itself: the model cannot read its own conversation.',
  'notice.limit': 'A message can reference at most {max} sessions. Remove one before dragging another in.',
  'notice.stale': 'The drop did not land in the draft; please try again.',
  'notice.capability': 'The Host registers no reference source, so an inserted reference would block the message; nothing was inserted.',
  'notice.unresolved': 'The record behind this row is gone from the list, so it may have just been archived or deleted; nothing was inserted.',
}

/**
 * 注册拖动引用。
 *
 * 挂一个 dock 组件在输入框下方：它平时不渲染任何东西，只在拖动期间显示一行
 * 提示，告诉用户松手会得到什么，或者为什么这里不能松手。
 * @param ctx 浏览器侧上下文。
 */
export function registerDragReference(ctx, settings, sidebar, referenceReady) {
  ctx.effect(() => ctx.locale.register(DRAG_REFERENCE_NS, { zh: dragReferenceZh, en: dragReferenceEn }), 'oh-my-dsh: drag reference dictionaries')
  // 槽位一般会注入 `t`；万一没有，退回自己绑定的同一个命名空间。
  const fallback = ctx.locale.bind(DRAG_REFERENCE_NS)

  const inputOf = sidebar.inputOf
  const { dragOfKey, rowKeyOfTransfer, looksLikeRowDrag } = createDragResolver(sidebar, referenceReady)

  /**
   * 落点属于谁。
   *
   * 只看卡片与座位还不够：并排打开两个会话时，谁都可能收到同一个 drop 事件。
   * 会话根节点上的 `data-conversation-session` 是宿主给出的归属，缺了它（旧
   * 宿主）就退回只看落点范围。
   *
   * 返回值分三档：`card` 是真正的落点，松手就插入；`column` 是同一条会话的
   * 正文，不是落点，只借提示条说明该把行拖到哪儿；`out` 是别处，什么都不做。
   */
  const zoneOf = (target, sessionId) => {
    if (!(target instanceof Element)) return 'out'
    const owner = target.closest(CONVERSATION_ROOT)
    const ownerId = owner?.getAttribute('data-conversation-session')
    if (typeof ownerId === 'string' && ownerId !== '' && ownerId !== sessionId) return 'out'
    if (target.closest(COMPOSER_CARD) !== null) return 'card'
    if (target.closest(COMPOSER_SEAT) !== null) return 'card'
    return owner === null ? 'out' : 'column'
  }

  function DragReferenceDock(props) {
    const { sessionId, useInput, inputActions, t } = props
    const tr = typeof t === 'function' ? t : fallback
    const enabled = useSectionEnabled(settings, 'dragReference')
    // 提示条：拖动期间每次 dragover 都会重算，所以只在内容真的变了才写 state。
    const [hint, setHint] = React.useState(null)
    const shown = React.useRef('')
    // 事件在文档层跑，读的必须是最新一次渲染的输入状态。
    const live = React.useRef({ phase: 'plain', referenced: '' })
    // 松手时真正要插的那一次拖动：只有最后一次 dragover 落在卡片上才算数。
    const rowDrag = React.useRef(null)
    const armed = React.useRef(null)
    const phase = useInput(input => input?.phase ?? 'plain')
    /**
     * 草稿里已经引用了哪几个会话。
     *
     * 订阅成一行字符串而不是数组：这个值只在「引用了哪个会话」变化时才变，
     * 不会因为用户每敲一个字就重渲染这段组件。
     */
    const referenced = useInput(input => [...new Set((input?.occurrences ?? [])
      .map(occurrence => sessionIdOfReference(occurrence.ref))
      .filter(id => id !== undefined))]
      .sort()
      .join('\n'))

    React.useEffect(() => {
      live.current.phase = phase
      live.current.referenced = referenced
    }, [phase, referenced])

    const show = React.useCallback((next) => {
      const key = next === null ? '' : `${next.kind}|${next.level}|${next.text}`
      if (key === shown.current) return
      shown.current = key
      setHint(next)
    }, [])

    const verdictFor = payload => verdict(payload, sessionId, live.current)

    /**
     * 宿主的会话拖动落区盖住的是不是我们这个输入框。
     *
     * 0.3.0 的 `ui-reference` 自己也支持把会话行拖进输入框：它会在可接收的
     * 输入框卡片上盖一个 portal 到 body 的 `[data-drop-zone]` 浮层并插入引用。
     * 浮层在 DOM 上不属于任何会话，所以先按指针坐标穿透浮层、找最上面一个
     * 真正可见的元素，再反过来认它属于哪张可编辑的卡片。只看矩形会把被
     * 弹窗或窄窗口抽屉挡住的卡片也算进来。
     *
     * 旧宿主没有 `elementsFromPoint` 时退回只按矩形判断，保持紧凑 profile 可用。
     * @param event 拖动事件（`dragover` / `drop`）。
     * @returns 指针确实落在本会话卡片内时返回那张卡片。
     */
    const ownCardUnderPointer = (event) => {
      if (!(event.target instanceof Element)) return undefined
      if (event.target.closest('[data-drop-zone]') === null) return undefined
      const x = Number(event.clientX)
      const y = Number(event.clientY)
      if (Number.isFinite(x) && Number.isFinite(y) && typeof document.elementsFromPoint === 'function') {
        try {
          const stack = document.elementsFromPoint(x, y)
          if (Array.isArray(stack) && stack.length > 0) {
            const top = stack.find(candidate => candidate instanceof Element && candidate.closest('[data-drop-zone]') === null)
            if (top === undefined) return undefined
            const card = top.closest(COMPOSER_CARD)
            if (card === null) return undefined
            const owner = card.closest(CONVERSATION_ROOT)
            if (owner?.getAttribute('data-conversation-session') !== sessionId) return undefined
            if (card.querySelector('[data-composer-input][contenteditable="true"]') === null) return undefined
            return card
          }
        } catch {
          // 非浏览器 DOM 替身没有真正实现 elementsFromPoint，继续用矩形兜底。
        }
      }
      if (typeof document.querySelectorAll !== 'function') return undefined
      let owner
      for (const candidate of document.querySelectorAll(CONVERSATION_ROOT)) {
        if (candidate.getAttribute('data-conversation-session') === sessionId) {
          owner = candidate
          break
        }
      }
      const card = owner?.querySelector(COMPOSER_CARD)
      if (card === null || card === undefined) return undefined
      if (typeof card.getBoundingClientRect !== 'function') return undefined
      const rect = card.getBoundingClientRect()
      if (!(x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom)) return undefined
      return card
    }

    /**
     * 拒绝理由的两句话：提示条里一句短的，松手后留在输入框里一句完整的。
     * @param reason 判定给出的原因。
     * @param short 是否要拖动中的那句短话。
     */
    const refusalText = (reason, short) => {
      if (reason === 'self') return short ? tr('hint.self') : tr('notice.self')
      if (reason === 'limit') {
        return format(short ? tr('hint.limit') : tr('notice.limit'), { max: MAX_SESSION_REFERENCES })
      }
      return tr('hint.busy')
    }

    /**
     * 这一行取不到载荷时的那句话。
     *
     * 取不到有两种原因：宿主没有注册 `reference` 源（芯片没有序列化器），或者
     * 这一行对应的记录已经不在快照里。它们都必须说出来：一声不响地忽略拖动，
     * 用户只会以为功能没生效。
     * @param drag 拖动记录。
     * @param short 是否要拖动中的那句短话。
     */
    const missingText = (drag, short) => {
      const capability = drag.reason === 'capability'
      if (short) return tr(capability ? 'hint.capability' : 'hint.unresolved')
      return tr(capability ? 'notice.capability' : 'notice.unresolved')
    }

    /** 落点在卡片上时该显示哪一行提示。 */
    const hintFor = (drag) => {
      const kind = drag.kind
      if (drag.payload === null) return { kind, level: 'error', text: missingText(drag, true) }
      const verdict = verdictFor(drag.payload)
      if (!verdict.ok) return { kind, level: 'error', text: refusalText(verdict.reason, true) }
      return {
        kind,
        level: 'ok',
        text: format(tr(kind === 'session' ? 'hint.session' : 'hint.workspace'), { label: drag.payload.title }),
      }
    }

    /**
     * 指针在这条会话的正文上空时的提示。
     *
     * 正文不是落点，所以这里只说明下一步：把行落到输入框里就能引用。这一档也
     * 顺带回答了「拖动有没有被这个功能看见」：看不清状态时，用户至少能确认
     * 卡片里那条引用是可以插的，还是缺东西插不进去。
     */
    const columnHintFor = (drag) => ({
      kind: drag.kind,
      level: drag.payload === null ? 'error' : 'info',
      text: drag.payload === null
        ? missingText(drag, true)
        : format(tr('hint.drop'), { label: drag.payload.title }),
    })

    /**
     * 把载荷插进草稿。
     *
     * 0.3.0 的 `SessionInput` 提供不会替换文字的 `addReferences`；先把焦点交回
     * 输入框恢复草稿光标，再用 `canInsertReferences` + `addReferences` 插，
     * 与宿主自己的会话拖放流程一致。旧宿主仍走 `insertReference(reference,
     * caret)`：把选区末尾收成一点，不该替换用户先前选中的文字。
     */
    const commit = (payload) => {
      const input = inputOf(sessionId)
      const reference = {
        source: 'reference',
        ref: payload.ref,
        label: payload.label,
        appearance: payload.appearance,
        clipboardText: payload.clipboardText,
      }
      if (input !== undefined && typeof input.canInsertReferences === 'function' && typeof input.addReferences === 'function') {
        if (!input.canInsertReferences()) {
          input.notify?.('error', tr('notice.stale'))
          return
        }
        input.focus()
        if (!input.addReferences([reference])) input.notify?.('error', tr('notice.stale'))
        return
      }
      const span = inputActions.captureInsertion?.()
      if (span === undefined) return
      const caret = { start: span.end, end: span.end, draftRev: span.draftRev }
      if (input !== undefined && typeof input.insertReference === 'function') {
        if (input.insertReference(reference, caret)) {
          input.focus()
          return
        }
        // 门面在，但这一版草稿已经变了（用户正好在打字）：说一声，别静默吞掉。
        input.notify?.('error', tr('notice.stale'))
        return
      }
      // 没有输入门面（精简 profile）：至少把模型侧文本放进草稿。
      if (inputActions.insertText(payload.ref, caret)) return
      console.warn('[oh-my-dsh] drag reference: the composer rejected the insertion')
    }

    /**
     * 按判定结果插入，或者把拒绝原因留在输入框里。
     * @param drag 拖动记录。
     */
    const settle = (drag) => {
      if (drag.payload === null) {
        inputOf(sessionId)?.notify?.('error', missingText(drag, false))
        return
      }
      const verdict = verdictFor(drag.payload)
      if (verdict.ok) commit(drag.payload)
      else inputOf(sessionId)?.notify?.('error', refusalText(verdict.reason, false))
    }

    React.useEffect(() => {
      if (typeof sessionId !== 'string' || !enabled) return undefined
      if (typeof inputActions?.captureInsertion !== 'function') return undefined

      /**
       * 拖动的起点：认出这一行是哪条记录。
       *
       * 宿主自己的 dragstart 已经写过 `text/plain` 并设置了拖动意图，这里只
       * 旁听，不阻止也不改写宿主的拖动。载荷在这里一次算完，落点时不再查任何
       * 异步数据，插入用的 span 也就不会在等待期间失效。取不到载荷时把原因
       * 记下来，让提示条有话说。
       */
      const onDragStart = (event) => {
        rowDrag.current = null
        armed.current = null
        const target = event.target
        if (!(target instanceof Element)) return
        const row = target.closest('[data-row-key]')
        if (row === null) return
        rowDrag.current = dragOfKey(row.getAttribute('data-row-key') ?? '')
      }

      /**
       * 拖动中的每一次移动都重算提示。
       *
       * 不用 dragenter/dragleave 判断进出：它们在子元素之间也会成对触发，提示
       * 会闪一下。dragover 一直在重复，用它当唯一依据就够。
       */
      const onDragOver = (event) => {
        const drag = rowDrag.current
        // 0.3.0 的 ui-reference 也会给可接收的输入框盖一个会话拖动落区。插件
        // 开启时由我们接手（本插件的开关、条数上限与提示才说了算）；插件关掉
        // 时这个监听根本没挂，落区照常工作。这里在捕获阶段截住，别让宿主的
        // 落区再插一条。
        if (ownCardUnderPointer(event) !== undefined) {
          if (drag === null || drag.payload === null || drag.payload.kind !== 'session') {
            armed.current = null
            show(null)
            return
          }
          event.preventDefault()
          event.stopPropagation()
          armed.current = drag
          show(hintFor(drag))
          return
        }
        const zone = zoneOf(event.target, sessionId)
        if (zone === 'out') {
          armed.current = null
          show(null)
          return
        }
        if (drag !== null) {
          if (zone === 'card') {
            event.preventDefault()
            armed.current = drag
            show(hintFor(drag))
            return
          }
          // 正文上空不是落点：不抢宿主的拖动，只说明该往哪里放。
          armed.current = null
          show(columnHintFor(drag))
          return
        }
        // 没认出这一行，但看起来确实是从侧栏拖过来的：只给一句通用提示。
        if (zone !== 'card' || !looksLikeRowDrag(event.dataTransfer)) {
          armed.current = null
          show(null)
          return
        }
        event.preventDefault()
        armed.current = null
        show({ kind: 'session', level: 'info', text: tr('hint.dropRow') })
      }

      const onDrop = (event) => {
        const key = rowKeyOfTransfer(event.dataTransfer)
        const transferred = key === null || !looksLikeRowDrag(event.dataTransfer) ? null : dragOfKey(key)
        const current = rowDrag.current
        // 起点带类型，裸 id 可能与另一类记录重名。松手前重新核实源仍在列表且可序列化。
        const drag = current === null ? transferred : dragOfKey(current.rowKey)
        // 宿主的会话拖动落区上不落两次：这一格由我们插入（或说明拒绝原因），
        // 并且在捕获阶段截住，宿主的落区收不到这次 drop。
        if (ownCardUnderPointer(event) !== undefined) {
          armed.current = null
          rowDrag.current = null
          show(null)
          if (drag === null || drag.payload === null || drag.payload.kind !== 'session') return
          event.preventDefault()
          event.stopPropagation()
          settle(drag)
          return
        }
        const zone = zoneOf(event.target, sessionId)
        armed.current = null
        rowDrag.current = null
        show(null)
        if (zone !== 'card' || drag === null) return
        event.preventDefault()
        settle(drag)
      }

      /**
       * 兜底：`drop` 没送到时用 `dragend` 补一次。
       *
       * 宿主的排序逻辑同样在 `dragend` 里提交最后一个标记，因为松开的位置可能
       * 落在列表之外，而 `drop` 不保证送到。我们照同一条路走：只要松开前最后
       * 一次 `dragover` 确实停在卡片上，这一次就算数。用 `dropEffect` 区分
       * 「松手」和「按 Esc 取消」：取消时它是 `none`。
       */
      const onDragEnd = (event) => {
        const drag = armed.current
        armed.current = null
        rowDrag.current = null
        show(null)
        if (drag === null) return
        const effect = event?.dataTransfer?.dropEffect
        if (effect === 'none') return
        settle(dragOfKey(drag.rowKey) ?? drag)
      }

      /**
       * 一律用捕获阶段。
       *
       * React 把合成事件挂在根容器上，行为组件里只要有一处 `stopPropagation`，
       * 冒泡到 `document` 的拖动事件就没了。捕获阶段在目标之前跑，谁都拦不住，
       * 所以拖动这件事只看得到、不会漏。宿主的排序逻辑靠 `dragend` 收尾，我们用
       * 捕获同样是先手。
       */
      document.addEventListener('dragstart', onDragStart, true)
      document.addEventListener('dragover', onDragOver, true)
      document.addEventListener('drop', onDrop, true)
      window.addEventListener('dragend', onDragEnd, true)
      return () => {
        document.removeEventListener('dragstart', onDragStart, true)
        document.removeEventListener('dragover', onDragOver, true)
        document.removeEventListener('drop', onDrop, true)
        window.removeEventListener('dragend', onDragEnd, true)
        rowDrag.current = null
        armed.current = null
        show(null)
      }
    }, [sessionId, enabled, tr, inputActions, show])

    if (hint === null) return null
    return h('div', {
      className: 'omd-drop',
      'data-level': hint.level,
      role: 'status',
      'aria-live': 'polite',
    },
      h(DragHintIcon, { kind: hint.kind }),
      h('span', { className: 'omd-dropText' }, hint.text))
  }

  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock',
    id: 'oh-my-dsh.drag-reference',
    // 这一槽位的内存条目按 order 从小到大自上往下排，所以取一个比候选条大的
    // 值，让提示条贴在输入框卡片上沿。
    order: 50,
    locale: DRAG_REFERENCE_NS,
    inject: () => ({}),
  }, DragReferenceDock))

  // 设置页由 registerUi 统一注册；这里只交出本功能的文案。
  return { t: fallback }
}
