/**
 * 按 Agent 的工具准入（DSH 0.3.0 起）。
 *
 * 0.2.x 的 `ctx.tools.register(tool, { when })` 在 0.3.0 被删掉了：`ctx.tools`
 * 只接受一个参数，第二个参数被忽略，工具会出现在所有 Agent 的工具表里（见升级
 * 指南 `docs/upgrade-guide/v0.2.3-alpha.2/tool-registry-roots`）。替代做法是
 * 「根注册表 + `AgentToolRegistry`」：工具先注册进自己的注册表，再对每个 Agent
 * 调 `set(agent, names)` 决定它看不看得到。
 *
 * 因此准入条件不再在每一步现算，而必须在每个会影响条件的事件上重新 `set`：
 * 插件加载（补上加载前就存在的 Agent）、`agent/created`、plan mode 落盘
 * （`plan/mode`）、功能开关写设置（`settings/document-updated`），以及
 * `agent/disposed` 时清空。漏掉任何一个，工具的状态就会停在旧值上。
 */

/**
 * 同一步重放同一个调用只能发生一次副作用。每个工具单独持有一个表，
 * 先按本次准入检查授权再去重，Agent 释放或换步骤即丢弃旧结果。
 */
export function createStepCalls() {
  const batches = new WeakMap()
  return (exec, { lastTurn, lastStepStartSeq }, perform) => {
    const { agent, callId } = exec
    let batch = batches.get(agent)
    if (!batch || batch.turn !== lastTurn || batch.step !== lastStepStartSeq) {
      batch = { turn: lastTurn, step: lastStepStartSeq, results: new Map() }
      batches.set(agent, batch)
    }
    if (!batch.results.has(callId)) batch.results.set(callId, perform())
    return batch.results.get(callId)
  }
}

/** 普通顶层会话的判定：不是子代理会话、不是被 subagent 树托管的运行、plan mode 未生效。 */
export function topLevelAgentGate(ctx) {
  // 卸载会摘掉注册表，但等审批或冷恢复的调用还持有旧工具。重新挂载不能使它们恢复准入。
  let active = true
  ctx.effect(() => () => { active = false }, 'oh-my-dsh: agent tool lifetime')

  /**
   * plan mode 是否已生效（含等待下一步落盘的选中状态）。
   *
   * 0.3.0 的公开读法是 `planMode.get(agent)`，它返回 `{ active, pending? }`。
   * 投影还没就绪时会抛错；此时按「生效」处理，宁可少给工具，也不让计划模式里
   * 出现会写用户数据的工具。
   * @param agent 要判定的 Agent。
   */
  const planActive = agent => {
    const plan = ctx.get('planMode')
    if (typeof plan?.get !== 'function') return false
    try {
      const state = plan.get(agent)
      return state?.active === true || state?.pending === true
    } catch {
      return true
    }
  }

  /**
   * Agent 是否被 subagent 树托管。
   *
   * 0.3.0 删掉了 `ctx.agents.isOwnedBy`（见升级指南
   * `v0.2.1-rc.3/subagent-runtime-ownership`），运行归属改由 subagent
   * Activation 表达：普通存活 Agent 的 `rootOf` 返回自己，树成员返回树根，
   * 没有活跃归属的委派实例抛 `UNAUTHORIZED`。旧判定「运行实例被父会话的
   * Agent 拥有时不提供工具」等价于「不是自己这棵树的根」，所以这里比较
   * `rootOf` 的返回值；抛错时按托管处理，与旧判定的方向一致，且不会把
   * 异常漏给调用方。
   * @param agent 要判定的 Agent。
   */
  const delegated = agent => {
    const subagents = ctx.get('subagents')
    if (typeof subagents?.rootOf !== 'function') return false
    try {
      return subagents.rootOf(agent) !== agent
    } catch {
      return true
    }
  }

  return agent => {
    if (!active || agent === undefined || agent === null) return false
    if (agent.session?.header?.origin === 'subagent') return false
    if (delegated(agent)) return false
    return !planActive(agent)
  }
}

/**
 * 把工具挂进根注册表，并按 Agent 的准入条件同步。
 *
 * @param ctx 宿主上下文（需要 `tools`、`agents`）。
 * @param AgentToolRegistry `@deepseek-ai/dsh-tools/pipeline` 导出的类；由调用方
 *   传入，测试才能注入替身，也保证运行时只加载宿主那一份实现。
 * @param tool `defineTool` 的结果。
 * @param available 该 Agent 此刻是否应看到这个工具；允许抛错，抛错按不可见处理。
 * @returns 这个工具的注册表，供调用方在 `execute` 里读取或测试断言。
 */
export function mountAgentTool(ctx, AgentToolRegistry, tool, available) {
  const registry = new AgentToolRegistry()
  const sync = agent => {
    let visible = false
    try {
      visible = available(agent) === true
    } catch {
      visible = false
    }
    registry.set(agent, visible ? [tool.name] : [])
  }
  const syncAll = () => {
    for (const agent of ctx.agents.list()) sync(agent)
  }

  // 先注册再 include：顺序与宿主自己的工具插件一致，重名才能在插件加载时报出来。
  ctx.effect(() => registry.register(tool), `oh-my-dsh: ${tool.name}`)
  ctx.tools.include(registry)

  ctx.on('agent/created', ({ agent }) => sync(agent))
  // Agent 结束后清空它的集合。注册表内部按 Agent 做 WeakMap，对象回收后条目会
  // 消失；这里显式清空是为了让结束与回收之间的读数也不再命中。
  ctx.on('agent/disposed', ({ agent }) => registry.set(agent, []))
  // plan mode 的生效状态落在会话日志的 `plan/mode` 事件上；退出后要立刻恢复工具。
  ctx.on('session/event', (session, event) => {
    if (event?.type !== 'plan/mode') return
    const agent = ctx.agents.get(session.id)
    if (agent !== undefined) sync(agent)
  })
  // 功能开关是 volatile 配置：写设置不重载插件，也没有单独的配置事件，宿主在
  // 设置文档变化后广播 `settings/document-updated`。不筛命名空间：多算几次只是
  // 几个集合赋值，漏掉一次却会让开关失效。
  ctx.on('settings/document-updated', syncAll)
  // 插件加载前就存在的 Agent 收不到 agent/created。
  syncAll()
  return registry
}
