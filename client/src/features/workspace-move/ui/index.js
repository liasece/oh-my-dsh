import { useDirectoryEditor } from '../logic/editor.js'
import { h } from '../../../base/platform/host.js'
import { format } from '../../../base/text.js'
import { useQuery } from '../../../base/ui/query.js'
const WORKSPACE_NS = 'oh-my-dsh.workspace'
const workspaceZh = {
  'title': '工作区目录',
  'intro': '项目文件夹可以换位置。这里把工作区改到新目录，并把它的全部会话记录一起迁过去；原来那份留在备份里，随时能找回。',
  'offHint': '关掉后这一项不显示。已有工作区与会话不受影响。',
  'loading': '正在读取工作区…',
  'empty': '还没有登记过工作区。在侧栏新建或打开一个项目后，这里就会出现。',
  'loadFailed': '读取工作区失败：{error}',
  'unavailable': '当前部署没有提供工作区注册表，无法修改工作区目录。',
  'sessionCount': '{n} 个会话',
  'liveCount': '有 {n} 个会话正在跑',
  'residentCount': '{n} 个会话已加载但空闲',
  'idle': '没有会话在跑',
  'change': '修改目标目录',
  'newPath': '新目录',
  'pathPlaceholder': '/Users/you/src/your-project',
  'browse': '选择目录…',
  'formHint': '只改 DSH 记录的目录和会话归属，不会移动磁盘上的项目文件夹；目标目录必须已经存在。',
  'cancel': '取消',
  'confirm': '开始迁移',
  'moving': '迁移中…',
  'emptyPath': '先填写一个已经存在的绝对路径。',
  'pickFailed': '打不开目录选择器：{error}',
  'doneTitle': '已把 {n} 个会话迁到',
  'movedZero': '已更新工作区目录，本次未移动会话记录。新目录为',
  'backupAt': '原记录备份：{dir}',
  'restart': '重启 DSH 后，侧栏与历史索引会按新目录重建。',
  'residentRestart': '有 {n} 个会话已加载但当时空闲（例如被定时任务唤醒过）。它们的写句柄还指着旧目录，重启 DSH 之前在这些会话里发消息会写不进日志。',
  'skipped': '另有 {n} 个会话因为目标目录已有同 id 记录没有迁移，原记录还在备份里。',
  'again': '再改一个',
  'refresh': '重新读取',
  'code.disabled': '这项功能已在设置里关闭。',
  'code.unavailable': '当前部署不支持修改工作区目录。',
  'code.unknown-workspace': '找不到这个工作区，可能已经被删除。',
  'code.target-missing': '目标目录不存在，先创建它再迁移。',
  'code.target-relative': '请填写绝对路径。',
  'code.target-not-directory': '目标路径不是目录。',
  'code.target-same': '目标目录就是这个工作区当前的目录。',
  'code.target-owned': '这个目录已经属于另一个工作区。',
  'code.live-sessions': '这个工作区里还有会话正在跑（或刚被唤醒还没结束），等它们结束再迁移。',
  'code.io': '迁移失败：{message}',
}
const workspaceEn = {
  'title': 'Project directory',
  'intro': 'A project can live somewhere else. Point its workspace at a new directory here and every conversation moves with it; the old copy stays in a backup you can restore.',
  'offHint': 'When off, this section is hidden. Existing projects and conversations are unaffected.',
  'loading': 'Reading projects…',
  'empty': 'No projects registered yet. Open or create one in the sidebar and it shows up here.',
  'loadFailed': 'Could not read projects: {error}',
  'unavailable': 'This deployment serves no project registry, so project directories cannot be changed here.',
  'sessionCount': '{n} conversations',
  'liveCount': '{n} running now',
  'residentCount': '{n} loaded but idle',
  'idle': 'nothing running',
  'change': 'Change directory',
  'newPath': 'New directory',
  'pathPlaceholder': '/Users/you/src/your-project',
  'browse': 'Choose…',
  'formHint': 'Only the directory DSH records and the conversations move; the project folder itself is not moved. The new directory must already exist.',
  'cancel': 'Cancel',
  'confirm': 'Move conversations',
  'moving': 'Moving…',
  'emptyPath': 'Enter an absolute path that already exists.',
  'pickFailed': 'Could not open the directory picker: {error}',
  'doneTitle': 'Moved {n} conversations to',
  'movedZero': 'No logs moved. New project directory:',
  'backupAt': 'Old logs kept at {dir}',
  'restart': 'Restart DSH so the sidebar and history index rebuild on the new path.',
  'residentRestart': '{n} conversations were loaded but idle (for example, woken up by a scheduled task). Their write handles still point at the old directory, so sending a message there before restarting DSH cannot be written to the log.',
  'skipped': '{n} conversations stayed put because the new directory already holds a session with the same id; their old logs are in the backup.',
  'again': 'Change another',
  'refresh': 'Reload',
  'code.disabled': 'This feature is switched off in settings.',
  'code.unavailable': 'This deployment cannot change project directories.',
  'code.unknown-workspace': 'That project no longer exists.',
  'code.target-missing': 'The new directory does not exist. Create it first.',
  'code.target-relative': 'Enter an absolute path.',
  'code.target-not-directory': 'That path is not a directory.',
  'code.target-same': 'That is already this project\u2019s directory.',
  'code.target-owned': 'Another project already uses that directory.',
  'code.live-sessions': 'Conversations in this project are still running (or were just woken up and have not settled). Try again once they finish.',
  'code.io': 'Move failed: {message}',
}

/**
 * 工作区列表 + 改目录。
 *
 * 迁移不是「改一个字段」：它同时搬会话目录、改每条日志头部的 cwd、改工作区
 * 记录，并在宿主里重建索引。界面因此把动作拆成「选中 → 填新目录 → 确认 →
 * 结果」，确认前不写任何东西；失败只报原因，工作区保持原样。
 *
 * 有会话正在跑回合的工作区直接禁掉入口：此刻搬走会打断正在写的日志。只被
 * 加载、当前空闲的会话（定时任务唤醒过一次就是这种）不禁用，否则这类工作区
 * 永远迁不走；但它们的写句柄同样还指着旧路径，所以迁移成功后要明确要求先
 * 重启 DSH 再继续用那些会话。
 */
export function registerWorkspace(ctx, settings, workspace) {
  ctx.effect(() => ctx.locale.register(WORKSPACE_NS, { zh: workspaceZh, en: workspaceEn }), 'oh-my-dsh: workspace dictionaries')
  const fallback = ctx.locale.bind(WORKSPACE_NS)
  function WorkspaceSettings(props) {
    const tr = typeof props.t === 'function' ? props.t : fallback

    const query = useQuery(workspace.list, props.enabled ? 'list' : null)
    const view = query?.value ? { ...query.value, status: 'ready' }
      : query?.status === 'error' ? query : { status: 'loading' }
    const { refresh, editing, draft, result, problem, busy, start, cancel, editPath, pick, submit } =
      useDirectoryEditor(workspace, settings, props.enabled, tr)
    const canPick = workspace.canPickDirectory()
    const rows = view.status === 'ready' && Array.isArray(view.workspaces) ? view.workspaces : []

    return h('div', { className: 'omd-ws' },
      h('p', { className: 'omd-setIntro' }, tr('intro')),
      view.status === 'loading' ? h('p', { className: 'omd-setMsg omd-setNote' }, tr('loading')) : null,
      view.status === 'error'
        ? h('div', { className: 'omd-wsError' },
          h('p', { className: 'omd-setMsg omd-setError', role: 'alert' }, format(tr('loadFailed'), { error: view.message })),
          h('button', { className: 'omd-btn', type: 'button', onClick: refresh }, tr('refresh')))
        : null,
      view.status === 'ready' && view.available === false
        ? h('p', { className: 'omd-setMsg omd-setNote' }, view.message ?? tr('unavailable'))
        : null,
      result === null ? null : h('div', { className: 'omd-wsResult', role: 'status' },
        h('div', { className: 'omd-wsResultTitle' },
          result.moved?.length > 0
            ? `${format(tr('doneTitle'), { n: result.moved.length })} `
            : `${tr('movedZero')} `,
          h('code', null, result.toPath)),
        result.backupDir ? h('div', { className: 'omd-wsResultLine' }, format(tr('backupAt'), { dir: result.backupDir })) : null,
        result.skipped?.length > 0 ? h('div', { className: 'omd-wsResultLine' }, format(tr('skipped'), { n: result.skipped.length })) : null,
        result.reindexed === false ? h('div', { className: 'omd-wsResultLine omd-wsWarn' }, tr('restart')) : null,
        // 已加载的空闲会话不挡迁移，但它们的写句柄还指着旧目录；重启前不能
        // 继续在这些会话里对话，所以要单独、明确地讲一次。
        result.resident?.length > 0
          ? h('div', { className: 'omd-wsResultLine omd-wsWarn' }, format(tr('residentRestart'), { n: result.resident.length }))
          : null,
        h('div', { className: 'omd-wsResultActions' },
          h('button', { className: 'omd-btn', type: 'button', onClick: refresh }, tr('refresh')))),
      h('ul', { className: 'omd-wsList' },
        rows.map(workspace => {
          // 只有正在跑回合的会话挡迁移；已加载但空闲的照常能迁，只是迁完要重启。
          const live = typeof workspace.liveCount === 'number' ? workspace.liveCount : 0
          const resident = typeof workspace.residentCount === 'number' ? workspace.residentCount : 0
          const status = live > 0
            ? format(tr('liveCount'), { n: live })
            : resident > 0 ? `${tr('idle')} · ${format(tr('residentCount'), { n: resident })}` : tr('idle')
          const open = editing === workspace.id
          return h('li', { key: workspace.id, className: 'omd-wsRow', 'data-open': open ? 'true' : 'false' },
            h('div', { className: 'omd-wsHead omd-responsiveRow' },
              h('div', { className: 'omd-wsText' },
                h('div', { className: 'omd-wsTitle' }, workspace.title),
                h('code', { className: 'omd-wsPath', title: workspace.path }, workspace.path),
                h('div', { className: 'omd-wsMeta' },
                  `${format(tr('sessionCount'), { n: workspace.sessionCount })} · ${status}`)),
              h('button', {
                className: 'omd-btn',
                type: 'button',
                disabled: live > 0 || busy,
                title: live > 0 ? tr('code.live-sessions') : undefined,
                onClick: () => (open ? cancel() : start(workspace)),
              }, tr('change'))),
            open ? h('div', { className: 'omd-wsForm' },
              h('label', { className: 'omd-wsLabel', htmlFor: `omd-ws-path-${workspace.id}` }, tr('newPath')),
              h('div', { className: 'omd-wsField' },
                h('input', {
                  id: `omd-ws-path-${workspace.id}`,
                  className: 'omd-number omd-wsInput',
                  type: 'text',
                  spellCheck: false,
                  autoComplete: 'off',
                  placeholder: tr('pathPlaceholder'),
                  value: draft,
                  disabled: busy,
                  onChange: event => editPath(event.target.value),
                  onKeyDown: event => {
                    if (event.nativeEvent?.isComposing) return
                    if (event.key === 'Enter') { event.preventDefault(); submit() }
                    if (event.key === 'Escape') cancel()
                  },
                }),
                canPick
                  ? h('button', { className: 'omd-btn', type: 'button', disabled: busy, onClick: pick }, tr('browse'))
                  : null),
              h('p', { className: 'omd-setHint' }, tr('formHint')),
              problem === null ? null : h('p', { className: 'omd-setMsg omd-setError', role: 'alert' }, problem),
              h('div', { className: 'omd-wsFormActions' },
                h('button', { className: 'omd-btn', type: 'button', disabled: busy, onClick: cancel }, tr('cancel')),
                h('button', { className: 'omd-btn omd-btnPrimary', type: 'button', disabled: busy || draft.trim() === '', onClick: submit },
                  busy ? tr('moving') : tr('confirm')))
            ) : null,
          )
        })),
      view.status === 'ready' && view.available !== false && rows.length === 0 ? h('p', { className: 'omd-setMsg omd-setNote' }, tr('empty')) : null,
    )
  }
  // 设置页由 registerUi 统一注册；这里只交出本功能的设置内容。
  return { t: fallback, Settings: WorkspaceSettings }
}
