import { workspaceParentMap, workspaceFolderPath } from '../../../base/paths.js'
import { oneLine } from '../../../base/text.js'

/** 计数键与词典键的固定顺序，也是悬停说明里的排列顺序。 */
const WORKSPACE_STATUS_COUNTS = [
  ['approval', 'summary.approval'],
  ['planReview', 'summary.planReview'],
  ['question', 'summary.question'],
  ['running', 'summary.running'],
  ['failed', 'summary.failed'],
  ['done', 'summary.done'],
]
/**
 * 聚合时的显示优先级：待用户处理 > 失败 > 运行中 > 未读完成。
 *
 * 一屏状态点只能画一个，这样排序是因为前两档需要用户动手，后两档只是告知。
 * 兄弟会话之间同档时取最近更新的那个作为点击目标（再以会话 id 定序）。
 */
const WORKSPACE_STATUS_STATE_BY_RANK = ['warning', 'error', 'ongoing', 'done']
/** 待处理交互的 kind → 计数器键；只认宿主 sessionStatuses 认的那三种。 */
const PENDING_STATUS_COUNT_KEY = { approval: 'approval', 'plan-review': 'planReview', question: 'question' }
/** 状态表在宿主是 Map；测试里也可以直接给普通对象。 */
function workspaceSessionStatus(statusTable, sessionId) {
  if (statusTable === undefined || statusTable === null) return undefined
  if (typeof statusTable.get === 'function') return statusTable.get(sessionId)
  return statusTable[sessionId]
}

/** 待处理交互的 kind 是会话行会显示的那三种时，返回它的计数器键。 */
function workspacePendingCountKey(pendingInteraction) {
  const kind = pendingInteraction?.kind
  return typeof kind === 'string' && Object.hasOwn(PENDING_STATUS_COUNT_KEY, kind)
    ? PENDING_STATUS_COUNT_KEY[kind]
    : undefined
}

/** 已加载的 subagent 目录里还在跑的直属子会话数（与会话行的 runningSubagentCount 同口径）。 */
function workspaceRunningSubagentCount(sessionList, parentId, statusTable) {
  const catalog = sessionList?.projectionsBySession?.[parentId]?.values?.subagentCatalog
  if (!Array.isArray(catalog)) return 0
  let count = 0
  for (const child of catalog) {
    const running = workspaceSessionStatus(statusTable, child.id)?.running
      ?? sessionList?.byId?.[child.id]?.running
    if (running === true) count += 1
  }
  return count
}

/**
 * 一个会话在聚合里贡献的那一格。取会话行的**主状态**（不是全部隐藏标签）：
 * 待处理交互是 warning，运行中或子代理运行中是 ongoing，未读完成失败是 error，
 * 其余未读完成是 done；idle 不贡献（否则每个工作区都会常亮一个点）。
 */
function workspaceSessionRecord(session, sessionList, statusTable) {
  if (session === undefined || session === null || session.blank === true) return undefined
  if (session.origin === 'subagent' || session.origin === 'side') return undefined
  const status = workspaceSessionStatus(statusTable, session.id)
  const pendingKey = workspacePendingCountKey(status?.pendingInteraction)
  const title = oneLine(session.title) || oneLine(session.displayTitle) || ''
  const updatedAt = Number.isFinite(session.updatedAt) ? session.updatedAt : 0
  const base = { sessionId: session.id, title, updatedAt }
  if (pendingKey !== undefined) return { ...base, rank: 0, count: pendingKey }
  const running = status?.running ?? session.running === true
  if (running === true || workspaceRunningSubagentCount(sessionList, session.id, statusTable) > 0) {
    return { ...base, rank: 2, count: 'running' }
  }
  if (status?.completionUnread === true) {
    return status.completionFailed === true
      ? { ...base, rank: 1, count: 'failed' }
      : { ...base, rank: 3, count: 'done' }
  }
  return undefined
}

/**
 * 汇总每个工作区（含子孙工作区）的会话状态。
 *
 * @param workspaceSnapshot `workspaces.list.getSnapshot()`。
 * @param sessionList `sessions.list.getSnapshot()`。
 * @param statusTable `uiSession.sessionStatus.getSnapshot()`。
 * @returns 工作区 id → 聚合结果；没有需要显示的状态时不出现。
 */
export function workspaceStatusAggregates(workspaceSnapshot, sessionList, statusTable) {
  const items = Array.isArray(workspaceSnapshot?.items) ? workspaceSnapshot.items : []
  const archived = new Set(
    Array.isArray(workspaceSnapshot?.archivedSessionIds) ? workspaceSnapshot.archivedSessionIds : [],
  )
  const children = new Map()
  for (const [workspaceId, parentId] of workspaceParentMap(items)) {
    if (parentId === undefined) continue
    const siblings = children.get(parentId)
    if (siblings === undefined) children.set(parentId, [workspaceId])
    else siblings.push(workspaceId)
  }
  const aggregates = new Map()
  // 子工作区的规范化路径一定比祖先长；按路径长度从长到短就是自底向上。
  const bottomUp = [...items].sort(
    (left, right) => workspaceFolderPath(right.path).length - workspaceFolderPath(left.path).length,
  )
  for (const item of bottomUp) {
    const counts = { approval: 0, planReview: 0, question: 0, running: 0, failed: 0, done: 0 }
    let best
    const consider = (record) => {
      if (
        best === undefined
        || record.rank < best.rank
        || (
          record.rank === best.rank
          && (
            record.updatedAt > best.updatedAt
            || (record.updatedAt === best.updatedAt && record.sessionId < best.sessionId)
          )
        )
      ) {
        best = record
      }
    }
    for (const sessionId of Array.isArray(item.sessionIds) ? item.sessionIds : []) {
      if (archived.has(sessionId)) continue
      const record = workspaceSessionRecord(sessionList?.byId?.[sessionId], sessionList, statusTable)
      if (record === undefined) continue
      counts[record.count] += 1
      consider(record)
    }
    let includesChildren = false
    for (const childId of children.get(item.workspaceId) ?? []) {
      const child = aggregates.get(childId)
      if (child === undefined) continue
      includesChildren = true
      for (const [key] of WORKSPACE_STATUS_COUNTS) counts[key] += child.counts[key]
      consider({
        rank: child.rank,
        updatedAt: child.targetUpdatedAt,
        sessionId: child.target,
        title: child.targetTitle,
      })
    }
    if (best === undefined) continue
    aggregates.set(item.workspaceId, {
      state: WORKSPACE_STATUS_STATE_BY_RANK[best.rank],
      counts,
      target: best.sessionId,
      targetTitle: best.title,
      targetUpdatedAt: best.updatedAt,
      rank: best.rank,
      includesChildren,
    })
  }
  return aggregates
}

/** 悬停与读屏共用的两行说明：各状态的会话数，以及点击会打开哪个会话。 */
export function workspaceStatusText(aggregate, translate) {
  const parts = []
  for (const [key, textKey] of WORKSPACE_STATUS_COUNTS) {
    const count = aggregate.counts?.[key] ?? 0
    if (count > 0) parts.push(translate(textKey, { n: count }))
  }
  if (aggregate.includesChildren === true) parts.push(translate('includesChildren'))
  const title = oneLine(aggregate.targetTitle) || translate('session.untitled')
  return `${parts.join(' · ')}\n${translate('click.open', { title })}`
}
