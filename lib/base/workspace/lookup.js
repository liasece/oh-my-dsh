/**
 * 按工作区 ID、路径、唯一标题精确匹配。只有创建会话未指定项目时，
 * 可以用发起会话确定默认工作区；迁移必须给出明确目标。
 */
export function lookupWorkspace(registry, requested, currentSessionId) {
  const workspaces = registry.list()
  if (requested === undefined && currentSessionId !== undefined) {
    return workspaces.find(workspace => workspace.sessionIds.includes(currentSessionId))
  }
  const match = registry.get(requested) ?? workspaces.find(workspace => workspace.path === requested)
  if (match) return match
  const byTitle = workspaces.filter(workspace => workspace.title === requested)
  if (byTitle.length === 1) return byTitle[0]
  if (byTitle.length > 1) throw new Error('Several projects have that name. Use the exact project path or ID.')
  throw new Error('No registered DSH project matches that name, path or ID.')
}
