import { h, PRIMITIVES, createRoot } from '../../../base/platform/host.js'
import { workspaceStatusAggregates, workspaceStatusText } from '../logic/aggregate.js'
const WORKSPACE_STATUS_NS = 'oh-my-dsh.workspace-status'
const workspaceStatusZh = {
  'summary.approval': '等待审批 {n}',
  'summary.planReview': '计划待审 {n}',
  'summary.question': '等待回答 {n}',
  'summary.running': '进行中 {n}',
  'summary.failed': '运行出错 {n}',
  'summary.done': '未读 {n}',
  'includesChildren': '含子工作区',
  'click.open': '点击打开「{title}」',
  'session.untitled': '未命名',
}
const workspaceStatusEn = {
  'summary.approval': 'Waiting for approval {n}',
  'summary.planReview': 'Plan awaiting review {n}',
  'summary.question': 'Waiting for answer {n}',
  'summary.running': 'Running {n}',
  'summary.failed': 'Run failed {n}',
  'summary.done': 'Unread {n}',
  'includesChildren': 'includes child workspaces',
  'click.open': 'Click to open “{title}”',
  'session.untitled': 'Untitled',
}
/** 宿主 StateDot 缺席（精简 profile）时的退路：同样的状态语义与令牌，动画从简。 */
function FallbackWorkspaceStatusDot(props) {
  return h('span', {
    className: props.state === 'ongoing' ? 'omd-wsSpinner' : 'omd-wsDot',
    'data-state': props.state,
    'aria-hidden': 'true',
  })
}

/**
 * 工作区行里的状态按钮。由自己的 React root 渲染进宿主的行 DOM（那里没有槽位
 * 可挂），所以它只吃聚合结果、翻译与打开会话的动作，不依赖槽位 props。
 */
function WorkspaceStatusButton(props) {
  const { aggregate, translate, open } = props
  const text = workspaceStatusText(aggregate, translate)
  const dot = typeof PRIMITIVES.StateDot === 'function'
    ? h(PRIMITIVES.StateDot, { state: aggregate.state })
    : h(FallbackWorkspaceStatusDot, { state: aggregate.state })
  const button = h('button', {
    type: 'button',
    className: 'omd-wsStatusButton',
    'data-workspace-state': aggregate.state,
    'aria-label': text.replace(/\n+/gu, ' '),
    ...(typeof PRIMITIVES.Tooltip === 'function' ? {} : { title: text }),
    onClick: (event) => {
      // 工作区行本身点一下会展开/折叠；状态点只负责打开那个会话。
      event.preventDefault()
      event.stopPropagation()
      open(aggregate.target)
    },
    onPointerDown: (event) => { event.stopPropagation() },
  }, dot)
  if (typeof PRIMITIVES.Tooltip !== 'function') return button
  return h(PRIMITIVES.Tooltip, { label: text, side: 'bottom', delayMs: 400, portal: true }, button)
}

/**
 * 在文档里盯着工作区行，把状态按钮插进去、跟着快照更新、卸载时清干净。
 *
 * 宿主的工作区行是 React 管理的，我们往里插的 `<span>` 并不在它的 fiber 树里；
 * React 只会改写它自己的子节点，所以这个 span 会在重渲染后留着（整行被重建时
 * 由 MutationObserver 再补）。行是否还有状态、是否被配置关掉，都以每次同步时的
 * 快照为准：没有状态就把节点和 root 一起拆掉，不留空壳。
 *
 * @param ctx 已注入工作区、会话、会话状态与会话打开的客户端子上下文。
 * @param translate 本功能词典的翻译函数（能代入 {n} 与 {title}）。
 * @returns 卸载时断开观察、退订并卸载所有 root 的清理函数。
 */
function installWorkspaceStatusButtons(settings, sidebar, translate) {
  if (
    typeof document === 'undefined'
    || typeof document.createElement !== 'function'
    || typeof MutationObserver === 'undefined'
  ) {
    return () => {}
  }
  /** 行元素 → { container, root, signature, ... }。行被宿主重建时按新行重新挂。 */
  const entries = new Map()
  let scheduled = false
  let disposed = false
  let observer
  const disposeEntry = (entry) => {
    try {
      entry.root.unmount()
    } catch {
      // 行被宿主拆掉时 root 可能已经随之消失，卸载失败也不该挡住下一行。
    }
    entry.container.remove()
  }

  const removeAll = () => {
    for (const entry of entries.values()) disposeEntry(entry)
    entries.clear()
  }

  const sync = () => {
    if (disposed) return
    if (!settings.enabled('workspaceStatus')) {
      removeAll()
      return
    }
    const { workspaceSnapshot, sessionList, statusTable, revision } = sidebar.snapshot()
    if (workspaceSnapshot === undefined || sessionList === undefined || statusTable === undefined) {
      removeAll()
      return
    }
    const aggregates = workspaceStatusAggregates(workspaceSnapshot, sessionList, statusTable)
    const seen = new Set()
    for (const row of document.querySelectorAll('[data-row-key]')) {
      const key = row.getAttribute('data-row-key')
      if (typeof key !== 'string' || !key.startsWith('workspace:')) continue
      const workspaceId = key.slice('workspace:'.length)
      if (workspaceId === '') continue
      const aggregate = aggregates.get(workspaceId)
      if (aggregate === undefined) continue
      let entry = entries.get(row)
      if (entry !== undefined && entry.container.parentNode !== row) {
        disposeEntry(entry)
        entries.delete(row)
        entry = undefined
      }
      if (entry === undefined) {
        const container = document.createElement('span')
        container.className = 'omd-wsStatus'
        container.setAttribute('data-omd-workspace-status', '')
        // 宿主把工作区行最后一项留给 hover 才出现的操作区；插在它前面、标题之后。
        const last = row.lastElementChild
        if (last === null) row.appendChild(container)
        else row.insertBefore(container, last)
        entry = { container, root: createRoot(container), signature: undefined }
        entries.set(row, entry)
      }
      seen.add(row)
      const signature = JSON.stringify([
        workspaceId,
        aggregate.state,
        aggregate.counts,
        aggregate.target,
        aggregate.targetTitle,
        aggregate.includesChildren,
        revision,
      ])
      if (entry.signature === signature) continue
      entry.signature = signature
      entry.root.render(h(WorkspaceStatusButton, {
        aggregate,
        translate,
        open: sidebar.open,
      }))
    }
    for (const [row, entry] of [...entries]) {
      if (seen.has(row) && row.isConnected) continue
      disposeEntry(entry)
      entries.delete(row)
    }
  }

  const schedule = () => {
    if (scheduled || disposed) return
    scheduled = true
    Promise.resolve().then(() => {
      scheduled = false
      if (!disposed) sync()
    })
  }

  const unsubscribers = [settings.subscribe(schedule), sidebar.subscribe(schedule)]
  observer = new MutationObserver(() => { schedule() })
  const observed = document.documentElement ?? document.body
  if (observed !== null && observed !== undefined) {
    observer.observe(observed, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-row-key'],
    })
  }

  schedule()
  return () => {
    disposed = true
    observer.disconnect()
    for (const stop of unsubscribers) {
      try {
        stop()
      } catch {
        // 一个订阅已经随宿主拆掉时不该挡住其余订阅与 DOM 的清理。
      }
    }
    removeAll()
  }
}

/**
 * 注册工作区状态功能（独立子上下文，等会话状态与工作区服务就绪后才激活）。
 * 语言资源与 DOM 观察者都挂在这个子上下文里，卸载时随之回收。
 */
export function registerWorkspaceStatus(ctx, settings, sidebar) {
  ctx.effect(
    () => ctx.locale.register(WORKSPACE_STATUS_NS, { zh: workspaceStatusZh, en: workspaceStatusEn }),
    'oh-my-dsh: workspace status dictionaries',
  )
  const translate = ctx.locale.bind(WORKSPACE_STATUS_NS)
  ctx.effect(
    () => installWorkspaceStatusButtons(settings, sidebar, translate),
    'oh-my-dsh: workspace status buttons',
  )
}
