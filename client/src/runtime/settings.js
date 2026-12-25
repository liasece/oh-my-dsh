import { React, h } from '../base/platform/host.js'
import { CapsuleSwitch } from '../base/ui/controls.js'
import { section } from '../base/ui/section.js'
import { format } from '../base/text.js'

export const PAGE_NS = 'oh-my-dsh.page'
export const pageZh = {
  title: 'OhMyDSH',
  intro: '各项功能可以单独开启或关闭，设置即时生效。',
  loading: '正在读取设置…',
  readOnly: '当前部署没有开放配置写入，这里只显示当前值。',
  sessionCreationTitle: '会话创建',
  sessionCreationDescription: '你可以让 agent 新开一个会话并交给它第一条任务。打开侧栏里的新会话即可继续对话。',
  sessionCreationOff: '已关闭会话创建。已有会话仍可继续使用。',
  sessionMessagingTitle: '会话消息',
  sessionMessagingDescription: '一个会话可以给另一个独立会话发消息，收件方也能回话。中继链最多 8 跳、单个回合最多 4 条，之后需要你在目标会话里接手。',
  sessionMessagingOff: '已关闭会话消息。已有会话不受影响。',
  workspaceStatusTitle: '工作区状态',
  workspaceStatusDescription: '侧栏的工作区行在标题后面显示一个聚合状态点，汇总这个工作区和它嵌套子工作区里的会话状态：等待用户处理、失败、运行中、未读完成。点状态点会打开其中最需要关注的会话；悬停可看各状态的会话数。',
  workspaceStatusOff: '已关闭工作区状态。侧栏工作区行不再显示聚合状态点，已有会话不受影响。',
  workspaceTreeTitle: '工作区文件夹迁移',
  workspaceTreeDescription: '把工作区拖到另一棵树，或在侧栏工作区菜单里选「移动到目标文件夹」，确认后移动磁盘上的项目文件夹，并同步 DSH、Codex、Claude Code 的路径设置与会话记录。第三方 Harness 正在使用这个工作区时，会先提示关闭再允许迁移。',
  workspaceTreeOff: '已关闭工作区文件夹迁移。侧栏菜单不再显示移动入口，工作区行仍可在同层重排，拖到别的树也不会提示迁移。',
  on: '已开启',
  off: '已关闭',
  saveFailed: '保存失败：{error}',
}
export const pageEn = {
  title: 'OhMyDSH',
  intro: 'Turn each feature on or off. Changes apply immediately.',
  loading: 'Loading settings…',
  readOnly: 'This deployment exposes no configuration writes; current values are read-only here.',
  sessionCreationTitle: 'Session creation',
  sessionCreationDescription: 'Ask your agent to start a separate conversation with a task. Open the new conversation in the sidebar to continue.',
  sessionCreationOff: 'Session creation is off. You can still use existing conversations.',
  sessionMessagingTitle: 'Session messages',
  sessionMessagingDescription: 'One conversation can message another independent conversation, and the receiver can answer. A relay chain stops after 8 hops (4 messages per turn) and asks you to continue it.',
  sessionMessagingOff: 'Session messages are off. Existing conversations are unaffected.',
  workspaceStatusTitle: 'Workspace status',
  workspaceStatusDescription: 'Sidebar workspace rows show an aggregate status dot after the title, combining sessions in the workspace and in its nested child workspaces: waiting for you, failed, running, and unread completions. Click the dot to open the session that needs attention most; hover to see counts for each state.',
  workspaceStatusOff: 'Workspace status is off. Sidebar workspace rows show no aggregate status dot; existing conversations are unaffected.',
  workspaceTreeTitle: 'Workspace folder moves',
  workspaceTreeDescription: 'Drag a workspace onto another tree, or choose “Move to target folder…” from its sidebar menu. After confirmation the project folder moves on disk, and DSH, Codex and Claude Code path settings and conversation records follow it. A third-party harness using the workspace is detected first and must be closed before migration.',
  workspaceTreeOff: 'Workspace folder moves are off. The sidebar menu hides the move entry, workspace rows can still be reordered among siblings, and dropping one onto another tree does nothing.',
  on: 'On',
  off: 'Off',
  saveFailed: 'Could not save ({error})',
}

/** 设置导航图标：一峰一谷加一点火花，沿用插件的品牌形状。 */
export function OhMyDshIcon(props) {
  const size = typeof props.size === 'number' ? props.size : 16
  return h('svg', { viewBox: '0 0 16 16', width: size, height: size, fill: 'none', 'aria-hidden': true },
    h('path', {
      d: 'M1.8 12 5.4 6.2 8.2 10 10.2 7 14.2 12',
      stroke: 'currentColor',
      strokeWidth: 1.4,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    }),
    h('circle', { cx: 12.2, cy: 4, r: 1.4, fill: 'currentColor' }))
}

/**
 * 每项功能在同一页设置里占一个板块。
 *
 * 板块头就是功能开关；功能关掉时正文折叠（开关仍留在头上，随时能再打开）。
 * 正文保持挂载、用 grid 行高做过渡，所以收起再展开不会丢草稿。
 */
export function OhMyDshSettings({ getForm, peak, candidates, workspace, dragReference, t }) {
  const form = typeof getForm === 'function' ? getForm() : undefined
  // 加载完成或权限变化时，各开关的布尔值可能都没变。订阅整页，避免一直停留在只读状态。
  const [, refresh] = React.useReducer(n => n + 1, 0)
  React.useEffect(() => {
    const off = form?.subscribe?.(() => refresh())
    refresh()
    return off
  }, [form])
  const snapshot = form.snapshot()
  const writable = snapshot.writable
  const isEnabled = form.enabled
  const peakOn = isEnabled('peakValley')
  const candidatesOn = isEnabled('candidates')
  const creationOn = isEnabled('sessionCreation')
  const messagingOn = isEnabled('sessionMessaging')
  const workspaceOn = isEnabled('workspaceMove')
  const dragOn = isEnabled('dragReference')
  const workspaceStatusOn = isEnabled('workspaceStatus')
  const workspaceTreeOn = isEnabled('workspaceTreeMove')
  const [pending, setPending] = React.useState(null)
  const [failure, setFailure] = React.useState(null)

  const blocks = [
    {
      key: 'peakValley',
      on: peakOn,
      title: peak.t('title'),
      offHint: peak.t('featureHint'),
      labelOn: peak.t('featureOn'),
      labelOff: peak.t('featureOff'),
      notWritable: peak.t('notConfigurable'),
      saveFailed: error => format(peak.t('saveFailed'), { error }),
      body: h(peak.Settings, { ...peak.actions(), t: peak.t, embedded: true }),
    },
    {
      key: 'candidates',
      on: candidatesOn,
      title: candidates.t('settings.title'),
      offHint: candidates.t('settings.enabledHint'),
      labelOn: candidates.t('settings.on'),
      labelOff: candidates.t('settings.off'),
      notWritable: candidates.t('settings.notWritable'),
      saveFailed: error => format(candidates.t('settings.saveFailed'), { error }),
      body: h(candidates.Settings, { t: candidates.t }),
    },
    {
      key: 'dragReference',
      on: dragOn,
      title: dragReference.t('settings.title'),
      offHint: dragReference.t('settings.enabledHint'),
      labelOn: t('on'),
      labelOff: t('off'),
      notWritable: t('readOnly'),
      saveFailed: error => format(t('saveFailed'), { error }),
      body: h('p', { className: 'omd-setIntro' }, dragReference.t('settings.description')),
    },
    {
      key: 'workspaceStatus',
      on: workspaceStatusOn,
      title: t('workspaceStatusTitle'),
      offHint: t('workspaceStatusOff'),
      labelOn: t('on'),
      labelOff: t('off'),
      notWritable: t('readOnly'),
      saveFailed: error => format(t('saveFailed'), { error }),
      body: h('p', { className: 'omd-setIntro' }, t('workspaceStatusDescription')),
    },
    {
      key: 'workspaceMove',
      on: workspaceOn,
      title: workspace.t('title'),
      offHint: workspace.t('offHint'),
      labelOn: t('on'),
      labelOff: t('off'),
      notWritable: t('readOnly'),
      saveFailed: error => format(t('saveFailed'), { error }),
      body: h(workspace.Settings, { t: workspace.t, enabled: workspaceOn }),
    },
    {
      key: 'workspaceTreeMove',
      on: workspaceTreeOn,
      title: t('workspaceTreeTitle'),
      offHint: t('workspaceTreeOff'),
      labelOn: t('on'),
      labelOff: t('off'),
      notWritable: t('readOnly'),
      saveFailed: error => format(t('saveFailed'), { error }),
      body: h('p', { className: 'omd-setIntro' }, t('workspaceTreeDescription')),
    },
    {
      key: 'sessionCreation',
      on: creationOn,
      title: t('sessionCreationTitle'),
      offHint: t('sessionCreationOff'),
      labelOn: t('on'),
      labelOff: t('off'),
      notWritable: t('readOnly'),
      saveFailed: error => format(t('saveFailed'), { error }),
      body: h('p', { className: 'omd-setIntro' }, t('sessionCreationDescription')),
    },
    {
      key: 'sessionMessaging',
      on: messagingOn,
      title: t('sessionMessagingTitle'),
      offHint: t('sessionMessagingOff'),
      labelOn: t('on'),
      labelOff: t('off'),
      notWritable: t('readOnly'),
      saveFailed: error => format(t('saveFailed'), { error }),
      body: h('p', { className: 'omd-setIntro' }, t('sessionMessagingDescription')),
    },
  ]

  /** 切换某个功能的全局开关；失败时只在它自己的板块头里报错。 */
  const toggle = (block) => {
    if (!writable || pending !== null) return
    setPending(block.key)
    setFailure(null)
    form.toggle(block.key, !block.on)
      .then((accepted) => {
        if (accepted === false) throw new Error(block.notWritable)
      })
      .catch((error) => setFailure({ key: block.key, message: block.saveFailed(error?.message ?? String(error)) }))
      .finally(() => setPending(null))
  }

  return h('section', { className: 'omd-page', 'data-oh-my-dsh-settings': true },
    h('h2', { className: 'omd-pageTitle' }, t('title')),
    h('p', { className: 'omd-pageIntro' }, t('intro')),
    writable ? null : h('p', { className: 'omd-setMsg omd-setNote', role: 'status' },
      t(snapshot?.status === 'loading' ? 'loading' : 'readOnly')),
    snapshot?.status === 'loading' ? null : blocks.map((block) => {
      const busy = pending === block.key
      return section({
        ...block, error: failure?.key === block.key ? failure.message : null,
        action: h(CapsuleSwitch, {
          on: block.on,
          disabled: !writable || pending !== null,
          busy,
          label: block.on ? block.labelOn : block.labelOff,
          ariaLabel: block.title,
          onClick: () => toggle(block),
        }),
      })
    }),
  )
}
