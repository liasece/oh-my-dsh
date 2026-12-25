/**
 * 峰谷动态：按 DeepSeek 官方峰谷时段，把请求路由到两条真实路由。
 *
 * 原 dsh-peak-valley-model 的宿主半边，并入 oh-my-dsh 后只换了两处接缝：
 *   - 配置从插件的整份 `config` 换成 `config.peakValley` 这一段（字段与语义不变）；
 *   - 增加 `enabled` 开关：关掉时所有回调都空转，但监听仍挂着，所以设置页
 *     打开后立刻生效，不需要重载插件。
 *
 * v0.6 的约定：**插件不再是模型**。模型列表里只有真实模型，
 * 「峰谷动态」不占一个条目。插件只做两件事：
 *
 *   1. 提供开关（配置里的 `sessions`，浏览器侧通过设置表单读写）；
 *   2. 某个会话打开开关时，把它的**模型选择**换成当前时段的真实路由。
 *
 * 开关按会话生效。新会话可以继承最近一次开关动作，手动改模型只关闭当前会话。
 *
 * 为什么改模型位而不是拦请求：dsh-agent 在 `preStep` 里就按 `model.current()`
 * 定死了这一步的 provider/model，之后 `agent/request` 只允许原样透传 —— 改了就报
 * 「agent/request proposed X after step preparation fixed Y」。
 *
 * 所以路由的唯一入口是**步前的模型位**（`agent.model.select`）。
 * 由此带来的约束：模型位只在轮次之间写。轮次中途换路由会把别的路由产出的
 * tool_use 消息重放过去，服务端的 thinking 签名不可移植，直接 400。
 */

import { importShipped } from '../shipped.js'
import { DEFAULT_TIME_ZONE } from './period.js'
import { periodInfo, routeAt } from './state.js'

export { periodInfo, routeAt }

const { default: Schema } = await importShipped('@deepseek-ai/schemastery')

/** 一个真实上游路由。 */
const routeField = Schema.object({
  provider: Schema.string().required(),
  model: Schema.string().required(),
})

/** 一个时段：`HH:MM` 区间 + 该区间使用的模型。 */
const windowField = Schema.object({
  /** 起始 `HH:MM`；等于 end 表示空区间，会被忽略。 */
  start: Schema.string().default('09:00'),
  /** 结束 `HH:MM`，左闭右开；早于 start 表示跨零点。 */
  end: Schema.string().default('12:00'),
  provider: Schema.string().required(),
  model: Schema.string().required(),
})

/** 一条可以直接用的默认路由：桌面端账号登录的官方 Flash。 */
const DEFAULT_ROUTE = { provider: 'deepseek-account', model: 'deepseek-flash' }

/**
 * 插件配置。
 *
 * 设置页字段都声明为 `volatile`：`settings.describe()` 只投影 volatile 字段，
 * 也只有 volatile 字段能被浏览器写入并且**不重载插件**即时生效。
 */
export const Config = Schema.object({
  /** 功能开关：关掉后不再改动任何会话的模型位。 */
  enabled: Schema.boolean().default(true).volatile()
    .description('是否启用峰谷动态；关掉后不再改动任何会话的模型位。'),
  /** 参考时区；峰谷价按官方北京时间定义，一般不需要改。 */
  timeZone: Schema.string().default(DEFAULT_TIME_ZONE).volatile(),
  /** 未命中任何时段时使用的真实路由（默认是谷时/半价那条）。 */
  offPeakRoute: routeField.default({ ...DEFAULT_ROUTE }).volatile(),
  /**
   * 时段表：每个区间带上它自己的模型。
   *
   * 默认沿用官方定义（工作日 09:00–12:00 与 14:00–18:00 走峰时路由），
   * 周末整天走 `offPeakRoute`。设置页可增删改。
   */
  peakWindows: Schema.array(windowField).default([
    { start: '09:00', end: '12:00', ...DEFAULT_ROUTE },
    { start: '14:00', end: '18:00', ...DEFAULT_ROUTE },
  ]).volatile(),
  /**
   * 各会话的显式状态。手动选模型的会话可能需要记 false，以免再次继承开启。
   */
  sessions: Schema.dict(Schema.boolean()).default({}).volatile(),
  /**
   * 最近一次切换开关的状态，用来给**之后新建的会话**定初始状态。
   *
   * 为什么要带时间戳：只记一个布尔值的话，就分不清「这次动作之前就存在、只是
   * 从没碰过开关的会话」和「动作之后新建的会话」，于是改一次就把所有已有会话
   * 一起翻掉 —— 这正是 v0.9 的 bug。`at` 让判定有边界：只有创建时间不早于
   * `at` 的会话才继承这个状态。
   */
  lastToggle: Schema.object({
    on: Schema.boolean().default(false),
    at: Schema.number().default(0),
  }).default({ on: false, at: 0 }).volatile(),
})

/** 默认值，供配置缺席时兜底。 */
const DEFAULTS = {
  enabled: true,
  sessions: {},
  lastToggle: { on: false, at: 0 },
  timeZone: DEFAULT_TIME_ZONE,
  offPeakRoute: { ...DEFAULT_ROUTE },
  peakWindows: [
    { start: '09:00', end: '12:00', ...DEFAULT_ROUTE },
    { start: '14:00', end: '18:00', ...DEFAULT_ROUTE },
  ],
}

/**
 * 从 `apply` 收到的配置里读一个字段。
 *
 * cordis 在调用 `apply` 之前已经用本文件的 `Config` 校验过一次，所以这里拿到
 * 的是**解析结果**：volatile 字段是引用对象（带 `get()`），普通字段是值。
 * 因此绝不能再次 `Config(config)` —— 那等于拿引用对象重做校验，会报
 * `$.enabled.… missing required value` 之类，插件直接加载失败。
 *
 * 每次调用都重新读引用对象，所以设置页写入后立刻生效，不需要重启。
 */
export function readConfig(section) {
  const read = (field) => {
    const value = section?.[field]
    if (value === undefined) return DEFAULTS[field]
    return typeof value?.get === 'function' ? value.get() : value
  }
  const sessions = read('sessions')
  const windows = read('peakWindows')
  const lastToggle = read('lastToggle')
  return {
    enabled: read('enabled') !== false,
    sessions: sessions !== null && typeof sessions === 'object' ? { ...sessions } : {},
    lastToggle: normalizeLastToggle(lastToggle),
    timeZone: read('timeZone') ?? DEFAULTS.timeZone,
    offPeakRoute: read('offPeakRoute') ?? DEFAULTS.offPeakRoute,
    peakWindows: Array.isArray(windows) ? windows : DEFAULTS.peakWindows,
  }
}

/**
 * 规范化「最近一次动作」。写坏的值按「关闭、无时间」处理，不让一份手改的配置
 * 把插件判成意外状态。
 * @param raw 配置里的原始值。
 */
export function normalizeLastToggle(raw) {
  if (raw === null || typeof raw !== 'object') return { on: false, at: 0 }
  const at = Number(raw.at)
  return {
    on: raw.on === true,
    at: Number.isFinite(at) && at > 0 ? at : 0,
  }
}

/**
 * 某个会话此刻是否启用峰谷动态。
 *
 * 判定顺序：
 *  1. 有显式状态（用户在这个会话上点过开关）→ 用它；
 *  2. 会话创建时间不早于最近一次动作 → 用那次动作的状态（新会话继承）；
 *  3. 其余一律关闭。
 *
 * 第 2 条的 `at` 边界是关键：少了它，一次切换就会把所有没记录过状态的已有会话
 * 一起翻掉。现在只有「动作之后新建的会话」会继承。
 *
 * @param cfg readConfig 的结果。
 * @param sessionId 会话 id。
 * @param createdAt 会话创建时间（毫秒）；拿不到时按「已有会话」处理。
 */
export function stateForSession(cfg, sessionId, createdAt) {
  if (sessionId === undefined) return false
  if (Object.hasOwn(cfg.sessions, sessionId)) return cfg.sessions[sessionId] === true
  const toggle = cfg.lastToggle ?? { on: false, at: 0 }
  if (toggle.at === 0 || typeof createdAt !== 'number' || !Number.isFinite(createdAt)) return false
  return createdAt >= toggle.at ? toggle.on : false
}

/**
 * 算出「把某个会话设为 on，并记下这是最近一次动作」之后的配置。
 *
 * 关掉即删键，保持 `sessions` 稀疏；`lastToggle` 同时更新状态与时间。
 *
 * @param cfg readConfig 的结果。
 * @param sessionId 要改的会话。
 * @param on 目标状态。
 * @param now 动作时间（毫秒），便于测试；客户端写配置时用本地时间。
 */
export function nextState(cfg, sessionId, on, now = Date.now()) {
  const sessions = { ...cfg.sessions }
  if (sessionId !== undefined) {
    if (on) sessions[sessionId] = true
    else delete sessions[sessionId]
  }
  const lastToggle = sessionId === undefined
    ? (cfg.lastToggle ?? { on: false, at: 0 })
    : { on, at: now }
  return { sessions, lastToggle }
}

/**
 * 读取会话的创建时间（毫秒）。
 * @param session 会话对象。
 */
export function createdAtOf(session) {
  const value = session?.header?.createdAt
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** 子代理会话不参与：它们跟随父代理。 */
function isSubagent(agent) {
  return agent?.session?.header?.origin === 'subagent'
}

/** 两份选择是否同一条路由。 */
function sameRoute(a, b) {
  return a !== undefined && a !== null && b !== undefined && b !== null && a.provider === b.provider && a.model === b.model
}

/** 两份选择是否完全相同，包括用户显式选的推理强度。 */
function sameSelection(a, b) {
  return sameRoute(a, b) && (a.reasoningEffort ?? null) === (b.reasoningEffort ?? null)
}

/**
 * 0.3.0 的 current() 已包含待生效选择、上次请求和初始选择。
 * 读不到权威选择时不再凭旧日志猜测，避免覆盖手动选择。
 */
export function intendedSelection(agent) {
  const current = agent?.model?.current?.()
  return current == null ? undefined : { ...current }
}

const ALIGN_INTERVAL_MS = 15000

export function apply(ctx, section) {
  const entryId = ctx.fiber?.entry?.options?.id ?? 'oh-my-dsh'
  const aligned = new Map()
  const pending = new Map()
  const runningTurns = new Set()
  const materializing = new Set()
  const closing = new Set()
  let disposed = false
  let settingsQueue = Promise.resolve()

  // 自动关闭和继承都会替换整张 sessions 表，必须共用队列并在写前取最新值。
  const persistState = (session, on) => {
    const id = session.id
    const queued = on ? materializing : closing
    if (queued.has(id)) return
    const settings = ctx.get('settings')
    if (typeof settings?.update !== 'function') return
    queued.add(id)
    settingsQueue = settingsQueue.then(async () => {
      if (disposed || !queued.has(id)) return
      const cfg = readConfig(section)
      const createdAt = createdAtOf(session)
      if (!cfg.enabled || !stateForSession(cfg, id, createdAt)) return
      const sessions = cfg.sessions
      if (on) {
        if (closing.has(id) || Object.hasOwn(sessions, id)) return
        sessions[id] = true
      } else {
        // 手动改模型仅对当前会话生效，不改变后续新会话的继承规则。
        delete sessions[id]
        if (stateForSession(cfg, id, createdAt)) sessions[id] = false
      }
      await settings.update(entryId, { peakValley: { sessions } })
    }).catch(error => {
      ctx.logger?.warn?.('peak-valley: 保存会话状态失败: ' + String(error))
    }).finally(() => queued.delete(id))
  }

  const switchOffSession = session => {
    pending.delete(session.id)
    persistState(session, false)
  }

  // 插件可能在轮次中途加载，此时没有收到 turn/start，要优先用宿主投影。
  const turnOpen = (session) => {
    const agents = ctx.get('agents')
    if (typeof agents?.turnBoundaryOf === 'function') {
      try {
        const boundary = agents.turnBoundaryOf(session)
        if (boundary != null) return boundary.openTurnStartSeq !== null
      } catch {
        // 旧宿主可能还没有轮次投影。
      }
    }
    return runningTurns.has(session.id)
  }

  const align = async (agent, target) => {
    const { session } = agent
    const id = session.id
    if (typeof agent.model?.select !== 'function') return
    const intent = intendedSelection(agent)
    if (!intent) return
    const expected = aligned.get(id)
    if (expected && !sameRoute(intent, expected) && !sameRoute(intent, target)) {
      switchOffSession(session)
      return
    }
    if (sameRoute(intent, target)) {
      pending.delete(id)
      aligned.set(id, target)
      return
    }
    if (sameRoute(pending.get(id)?.target, target)) return

    // 同一模型的校验可能跨过关开关、卸载、轮次开始或另一次校验。
    // 每次校验都有自己的身份，过期任务既不能写模型，也不能清掉新任务。
    const operation = { target }
    pending.set(id, operation)
    const current = () => !disposed && pending.get(id) === operation
    try {
      const llm = ctx.get('llm') ?? ctx.llm
      if (typeof llm?.isModelInCatalog === 'function') {
        const known = await llm.isModelInCatalog(target.provider, target.model)
        if (!known) throw new Error(`模型 ${target.provider}/${target.model} 不在当前模型目录里`)
        if (!current()) return
      }
      if (typeof llm?.resolveCallConfig === 'function') {
        await llm.resolveCallConfig({ provider: target.provider, model: target.model })
      }
      if (!current()) return
      const cfg = readConfig(section)
      if (!cfg.enabled || !stateForSession(cfg, id, createdAtOf(session)) || turnOpen(session)) return
      if (!sameRoute(routeAt(cfg), target)) return
      const latest = intendedSelection(agent)
      if (!sameSelection(latest, intent)) {
        if (latest && !sameSelection(latest, target)) switchOffSession(session)
        return
      }
      // sessionController.selectModel 还会改全局默认模型，不能作为回退。
      await agent.model.select({ provider: target.provider, model: target.model })
      if (current()) aligned.set(id, target)
    } finally {
      if (current()) pending.delete(id)
    }
  }

  const alignAll = () => {
    if (disposed) return
    const cfg = readConfig(section)
    if (!cfg.enabled) {
      aligned.clear()
      pending.clear()
      return
    }
    const agents = ctx.get('agents')
    if (!agents) return
    const target = routeAt(cfg)
    for (const agent of agents.list()) {
      const session = agent?.session
      const id = session?.id
      if (id === undefined || isSubagent(agent)) continue
      if (!stateForSession(cfg, id, createdAtOf(session))) {
        aligned.delete(id)
        pending.delete(id)
        continue
      }
      if (closing.has(id)) continue
      // 浏览器没有会话创建时间，只能按显式记录显示继承状态。
      if (!Object.hasOwn(cfg.sessions, id)) persistState(session, true)
      if (turnOpen(session)) continue
      align(agent, target).catch(error => {
        ctx.logger?.debug?.('peak-valley: 对齐模型位失败: ' + String(error))
      })
    }
  }

  // 合并同一轮的配置通知，避免在设置事件的派发过程中重入写配置。
  let alignScheduled = false
  const alignSoon = () => {
    if (alignScheduled || disposed) return
    alignScheduled = true
    Promise.resolve().then(() => {
      alignScheduled = false
      alignAll()
    })
  }

  ctx.on('settings/document-updated', ns => {
    if (ns === entryId) alignSoon()
  })
  ctx.on('agent/created', alignSoon)
  ctx.on('agent/disposed', ({ agent }) => {
    const id = agent.session.id
    aligned.delete(id)
    pending.delete(id)
    runningTurns.delete(id)
    materializing.delete(id)
  })

  ctx.on('session/event', (session, event) => {
    const id = session?.id
    if (id === undefined || session.header?.origin === 'subagent') return
    // 关闭期间也要维护轮次边界，否则重新启用后可能在轮次中途写入。
    if (event?.type === 'turn/start') {
      runningTurns.add(id)
      pending.delete(id)
      return
    }
    if (event?.type === 'turn/end') {
      runningTurns.delete(id)
      alignSoon()
      return
    }
    if (event?.type !== 'model/selection' || !event.data) return
    const cfg = readConfig(section)
    if (!cfg.enabled || !stateForSession(cfg, id, createdAtOf(session))) return
    const next = event.data
    const writing = pending.get(id)?.target
    const ours = aligned.get(id)
    if (!writing && !ours) return
    // 插件写入模型位也会产生选择事件。只有提供方、模型和推理强度都相同才忽略。
    if (sameSelection(next, writing) || sameSelection(next, ours) || sameSelection(next, routeAt(cfg))) return
    switchOffSession(session)
  })

  alignAll()
  ctx.effect(() => {
    const timer = setInterval(alignAll, ALIGN_INTERVAL_MS)
    return () => {
      disposed = true
      clearInterval(timer)
      pending.clear()
    }
  }, 'peak-valley-model: model seat alignment')
}
