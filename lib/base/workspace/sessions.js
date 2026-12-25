import { MoveRefusal } from './failure.js'

/**
 * 迁移前「哪些会话还活着」的唯一口径。
 *
 * 两个迁移入口（设置页的工作区目录、侧栏的工作区文件夹）都要回答同一个问题，
 * 但答案不是二值的：「会话被加载」与「会话正在跑回合」是两件事。
 *
 * `ctx.get('sessions').list()` 返回的是**已 attach 的会话**：只要宿主进程里还
 * 有一个 Agent 持有它的写句柄，它就一直在列表里，哪怕那个回合早就结束了。
 * 典型例子是被定时任务唤醒过一次的空闲会话——任务跑完、回合结束、状态回到
 * `idle`，但 Agent 不会自动卸载，于是它永远留在 `list()` 里。按 `list()`
 * 判定「正在运行」会让这类工作区再也迁不走。
 *
 * 真正的运行状态在 Agent 上：宿主的会话列表接口（`dsh-api-session-controller`
 * 的 `summaryFor`）就是 `ctx.agents.get(session.id)?.status === 'running'`，
 * 本模块跟随同一口径。
 *
 * 但「空闲」不等于「可以随便搬」：写句柄在打开时就把日志路径钉死在当时的
 * `header.cwd` 上（`dsh-session-persistence-jsonl` 的 `appendLines` 每次都按
 * 句柄持有的 header 重算 `logPath`），旧目录被搬走后，这个句柄的下一次 append
 * 会以 ENOENT 失败。所以空闲会话不阻止迁移，但迁移结果必须要求立即重启 DSH
 * 把它们连同句柄一起换掉，否则用户在那个会话里继续对话会写不进日志。
 */

/**
 * 读一个会话当前的 Agent 运行状态。
 *
 * `agents` 缺席时退回「已加载就算在跑」：宁可误拒一次迁移，也不能让一个正在
 * 写日志的会话被搬走。0.3.x 的 `agents` 是核心服务，只有在裁剪过的 profile 里
 * 才可能缺，那种部署本来也跑不了完整的迁移。
 * @param agents - `ctx.get('agents')` 的结果，可能是 undefined。
 * @param session - 已 attach 的会话。
 * @returns 是否正在跑回合。
 */
function isRunning(agents, session) {
  if (agents === undefined || typeof agents.get !== 'function') return true
  const agent = agents.get(session.id)
  if (agent === undefined || agent === null) return false
  if (agent.status === 'running') return true
  if (agent.status === 'idle') return false
  // 认不出的状态同样保守处理：只有明确读到 idle 才认为它没在写。
  return true
}

/**
 * 宿主内存里已 attach 的会话，带运行状态与未规范化 cwd。
 *
 * records 统一 `realpath` cwd（工作区记录里存的是建区时的 realpath 结果，
 * 会话 header 里可能是用户当初写的软链路径），所以这里只交出原始值。
 * @param ctx - 插件宿主上下文。
 * @returns `{ id, cwd, running }[]`；没有会话服务时是空数组。
 */
export function attachedSessions(ctx) {
  const sessions = ctx.get('sessions')
  if (sessions === undefined || typeof sessions.list !== 'function') return []
  const agents = ctx.get('agents')
  const out = []
  for (const session of sessions.list()) {
    const cwd = session.header?.cwd
    out.push({
      id: session.id,
      cwd: typeof cwd === 'string' && cwd.length > 0 ? cwd : undefined,
      running: isRunning(agents, session),
    })
  }
  return out
}

/**
 * 写新日志可能耗时较长，搬走原件前再按会话身份确认状态。空闲写句柄也要
 * 点名提醒重启，包括同名跳过项和没有独立工作区的深层项目。
 */
export function checkAttached(ctx, plan) {
  const ids = new Set(plan.sessions.map(session => session.id))
  const attached = attachedSessions(ctx).filter(session => ids.has(session.id))
  const running = attached.filter(session => session.running)
  if (running.length) {
    throw new MoveRefusal('live-sessions', '迁移期间有会话开始运行，请等回合结束再重试', {
      sessionIds: running.map(session => session.id),
    })
  }
  return attached.map(session => session.id)
}
