/**
 * `ohMyDsh/*` 的 Typert Remote 定义：宿主清单与浏览器模块各持一份同样的 spec
 * （浏览器侧不能引用这个文件）。
 *
 * 合并前是两个插件各有一个服务（`dshPromptCandidates`、`dshPromptHistory`），
 * 现在是同一个服务 `ohMyDsh` 下的三个方法：候选生成；工作区目录的「列出」与
 * 「迁移」同属设置页的目录操作，也挂在这里。输入历史已交给 DSH 内置的输入框
 * 召回（`recallHistory`），本插件不再暴露 `history` 方法。
 */

/** 插件包名，也是 profile 里的条目 id 与设置命名空间。 */
export const PACKAGE = 'oh-my-dsh'

/** 浏览器侧注入的服务名：`ctx.remote.ohMyDsh.*`。 */
export const SERVICE = 'ohMyDsh'

const CANDIDATES_REQUEST_JSON = {
  type: 'object',
  properties: {
    sessionId: { type: 'string', description: '刚刚结束一个回合的会话。' },
  },
  required: ['sessionId'],
}
const CANDIDATES_RESULT_JSON = {
  type: 'object',
  properties: {
    suggestions: {
      type: 'array',
      items: { type: 'string' },
      description: '按推荐顺序排列的下一条提示词候选；没有可推荐的时为空中数组。',
    },
    reason: { type: 'string', description: '为什么给出这些候选，或为什么没有候选。' },
  },
  required: ['suggestions', 'reason'],
}
const WORKSPACES_RESULT_JSON = {
  type: 'object',
  properties: {
    available: { type: 'boolean', description: '当前部署是否提供工作区注册表与可写的域表。' },
    enabled: { type: 'boolean', description: '设置页里这一项是否开启。' },
    code: { type: 'string', description: '不可用时的原因码。' },
    message: { type: 'string', description: '不可用时的说明。' },
    workspaces: {
      type: 'array',
      description: '已登记的工作区；最近创建的在前。',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          path: { type: 'string' },
          sessionCount: { type: 'number', description: '登记在这个工作区里的会话数。' },
          liveCount: { type: 'number', description: '其中有会话正在跑回合的数量；大于 0 时不能迁移。' },
          residentCount: { type: 'number', description: '其中有会话只被加载着、当前没跑回合的数量；不挡迁移，但迁完要重启 DSH 才能继续在这些会话里对话。' },
        },
        required: ['id', 'title', 'path', 'sessionCount'],
      },
    },
  },
  required: ['available', 'enabled', 'workspaces'],
}
const MOVE_REQUEST_JSON = {
  type: 'object',
  properties: {
    workspaceId: { type: 'string', description: '要迁移的工作区。' },
    targetPath: { type: 'string', description: '新的项目目录绝对路径，必须已经存在。' },
  },
  required: ['workspaceId', 'targetPath'],
}
const MOVE_RESULT_JSON = {
  type: 'object',
  properties: {
    ok: { type: 'boolean', description: '是否完成迁移。' },
    code: { type: 'string', description: '失败原因码：disabled、unavailable、unknown-workspace、target-missing、target-relative、target-not-directory、target-same、target-owned、live-sessions、io。' },
    message: { type: 'string', description: '失败说明，或成功时的补充信息。' },
    workspaceId: { type: 'string' },
    title: { type: 'string' },
    fromPath: { type: 'string', description: '迁移前的目录。' },
    toPath: { type: 'string', description: '迁移后的目录。' },
    moved: { type: 'array', items: { type: 'string' }, description: '已迁移的会话 id。' },
    skipped: {
      type: 'array',
      description: '没有迁移的会话；目前只有目标目录已有同 id 会话这一种情况。',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          reason: { type: 'string' },
        },
        required: ['id', 'reason'],
      },
    },
    bytes: { type: 'number', description: '迁移的日志字节数。' },
    backupDir: { type: 'string', description: '旧日志的备份目录。' },
    reindexed: { type: 'boolean', description: '宿主内存索引是否已对齐；false 表示需要重启 DSH 完成索引重建。' },
    resident: {
      type: 'array',
      items: { type: 'string' },
      description: '迁走时只被加载、没跑回合的会话 id。它们的写句柄还指着旧目录，重启 DSH 之前在这些会话里发消息会写不进日志。',
    },
  },
  required: ['ok'],
}
const TREE_MOVE_REQUEST_JSON = {
  type: 'object',
  properties: {
    workspaceId: { type: 'string', description: '被拖动的源工作区。' },
    targetWorkspaceId: { type: 'string', description: '被拖入的目标工作区。' },
  },
  required: ['workspaceId', 'targetWorkspaceId'],
}
const FOLDER_MOVE_REQUEST_JSON = {
  type: 'object',
  properties: {
    workspaceId: { type: 'string', description: '要移动的工作区。' },
    targetPath: { type: 'string', description: '目标文件夹的完整绝对路径，最后一段可以改名。' },
  },
  required: ['workspaceId', 'targetPath'],
}
const TREE_WORKSPACE_JSON = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    title: { type: 'string' },
    fromPath: { type: 'string' },
    toPath: { type: 'string' },
    sessionCount: { type: 'number' },
  },
  required: ['id', 'title', 'fromPath', 'toPath', 'sessionCount'],
}
const TREE_HARNESS_JSON = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    exists: { type: 'boolean' },
    running: { type: 'boolean' },
    sessions: { type: 'number' },
    settings: { type: 'number' },
    files: { type: 'number' },
    directories: { type: 'number' },
  },
  required: ['id', 'name', 'exists', 'running'],
}
const TREE_RUNNING_JSON = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    pid: { type: 'number' },
    cwd: { type: 'string' },
  },
  required: ['id', 'name', 'pid'],
}
const TREE_PREVIEW_JSON = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    code: { type: 'string' },
    message: { type: 'string' },
    workspaceId: { type: 'string' },
    title: { type: 'string' },
    targetWorkspaceId: { type: 'string' },
    targetTitle: { type: 'string' },
    mode: { type: 'string', description: 'tree 表示拖到另一棵树，path 表示指定目标文件夹。' },
    targetPath: { type: 'string', description: '指定目标文件夹时的完整新路径。' },
    fromPath: { type: 'string' },
    toPath: { type: 'string' },
    workspaces: { type: 'array', items: TREE_WORKSPACE_JSON },
    sessionCount: { type: 'number' },
    sessionIds: { type: 'array', items: { type: 'string' } },
    harnesses: { type: 'array', items: TREE_HARNESS_JSON },
    running: { type: 'array', items: TREE_RUNNING_JSON },
    runningChecked: { type: 'boolean' },
    runningReason: { type: 'string' },
  },
  required: ['ok'],
}
const TREE_MOVE_RESULT_JSON = {
  type: 'object',
  properties: {
    ...TREE_PREVIEW_JSON.properties,
    movedTotal: { type: 'number' },
    moved: { type: 'array', items: { type: 'string' } },
    skipped: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: { type: 'string' }, reason: { type: 'string' } },
        required: ['id', 'reason'],
      },
    },
    bytes: { type: 'number' },
    backupDir: { type: 'string' },
    reindexed: { type: 'boolean' },
    resident: {
      type: 'array',
      items: { type: 'string' },
      description: '迁走时只被加载、没跑回合的 DSH 会话 id；重启 DSH 之前在这些会话里发消息会写不进日志。',
    },
  },
  required: ['ok'],
}

/**
 * 用调用方的 Zod 运行时构造 Remote spec。
 * @param z - Zod 命名空间。
 * @returns 可交给 `createTypertRemoteInfo` 的 spec。
 */
export function remoteSpec(z) {
  let candidatesRequest, strictCandidatesRequest, candidatesResult
  let workspacesResult, moveRequest, strictMoveRequest, moveResult
  let treeMoveRequest, strictTreeMoveRequest, treePreviewResult, treeMoveResult
  let folderMoveRequest, strictFolderMoveRequest
  let folderPreviewResult, folderMoveResult
  const treeWorkspace = z.object({
    id: z.string(), title: z.string(), fromPath: z.string(), toPath: z.string(), sessionCount: z.number(),
  })
  const treeHarness = z.object({
    id: z.string(), name: z.string(), exists: z.boolean(), running: z.boolean(),
    sessions: z.number().optional(), settings: z.number().optional(), files: z.number().optional(), directories: z.number().optional(),
  })
  const treeRunning = z.object({ id: z.string(), name: z.string(), pid: z.number(), cwd: z.string().optional() })
  const treePreviewFields = {
    ok: z.boolean(),
    code: z.string().optional(),
    message: z.string().optional(),
    workspaceId: z.string().optional(),
    title: z.string().optional(),
    targetWorkspaceId: z.string().optional(),
    targetTitle: z.string().optional(),
    mode: z.string().optional(),
    targetPath: z.string().optional(),
    fromPath: z.string().optional(),
    toPath: z.string().optional(),
    workspaces: z.array(treeWorkspace).optional(),
    sessionCount: z.number().optional(),
    sessionIds: z.array(z.string()).optional(),
    harnesses: z.array(treeHarness).optional(),
    running: z.array(treeRunning).optional(),
    runningChecked: z.boolean().optional(),
    runningReason: z.string().optional(),
  }
  return {
    package: PACKAGE,
    methods: {
      'ohMyDsh/candidates': {
        service: SERVICE,
        description: '为刚结束一个回合的会话生成最多 N 条下一条提示词候选。',
        invocation: { kind: 'direct' },
        parameters: [{
          name: 'request',
          description: '会话身份。',
          source: 'json',
          codec: {
            mode: 'strict',
            typeSymbol: `${PACKAGE}/types#CandidatesRequest`,
            create: () => (candidatesRequest ??= z.object({ sessionId: z.string() })),
            jsonSchema: { ...CANDIDATES_REQUEST_JSON, additionalProperties: true },
          },
          strictCodec: {
            mode: 'strict',
            typeSymbol: `${PACKAGE}/types#CandidatesRequest`,
            create: () => (strictCandidatesRequest ??= z.strictObject({ sessionId: z.string() })),
            jsonSchema: { ...CANDIDATES_REQUEST_JSON, additionalProperties: false },
          },
        }],
        cancellation: { parameter: 'signal' },
        result: {
          mode: 'strict',
          typeSymbol: `${PACKAGE}#ohMyDsh/candidates:result`,
          create: () => (candidatesResult ??= z.object({ suggestions: z.array(z.string()), reason: z.string() })),
          description: '候选列表，空数组表示本轮不展示。',
          jsonSchema: CANDIDATES_RESULT_JSON,
        },
      },
      'ohMyDsh/workspaces': {
        service: SERVICE,
        description: '列出工作区及其目录、会话数，供设置页的目录操作使用。',
        invocation: { kind: 'direct' },
        parameters: [],
        result: {
          mode: 'strict',
          typeSymbol: `${PACKAGE}#ohMyDsh/workspaces:result`,
          create: () => (workspacesResult ??= z.object({
            available: z.boolean(),
            enabled: z.boolean(),
            code: z.string().optional(),
            message: z.string().optional(),
            workspaces: z.array(z.object({
              id: z.string(),
              title: z.string(),
              path: z.string(),
              sessionCount: z.number(),
              liveCount: z.number().optional(),
              residentCount: z.number().optional(),
            })),
          })),
          description: '工作区列表；有会话正在跑回合的工作区带上 liveCount，只被加载着的带上 residentCount。',
          jsonSchema: WORKSPACES_RESULT_JSON,
        },
      },
      'ohMyDsh/moveWorkspace': {
        service: SERVICE,
        description: '把一个工作区的项目目录改到新路径，并把它的全部会话迁移过去。',
        invocation: { kind: 'direct' },
        parameters: [{
          name: 'request',
          description: '工作区与目标目录。',
          source: 'json',
          codec: {
            mode: 'strict',
            typeSymbol: `${PACKAGE}/types#MoveWorkspaceRequest`,
            create: () => (moveRequest ??= z.object({ workspaceId: z.string(), targetPath: z.string() })),
            jsonSchema: { ...MOVE_REQUEST_JSON, additionalProperties: true },
          },
          strictCodec: {
            mode: 'strict',
            typeSymbol: `${PACKAGE}/types#MoveWorkspaceRequest`,
            create: () => (strictMoveRequest ??= z.strictObject({ workspaceId: z.string(), targetPath: z.string() })),
            jsonSchema: { ...MOVE_REQUEST_JSON, additionalProperties: false },
          },
        }],
        result: {
          mode: 'strict',
          typeSymbol: `${PACKAGE}#ohMyDsh/moveWorkspace:result`,
          create: () => (moveResult ??= z.object({
            ok: z.boolean(),
            code: z.string().optional(),
            message: z.string().optional(),
            workspaceId: z.string().optional(),
            title: z.string().optional(),
            fromPath: z.string().optional(),
            toPath: z.string().optional(),
            moved: z.array(z.string()).optional(),
            skipped: z.array(z.object({ id: z.string(), reason: z.string() })).optional(),
            bytes: z.number().optional(),
            backupDir: z.string().optional(),
            reindexed: z.boolean().optional(),
            resident: z.array(z.string()).optional(),
          })),
          description: '迁移报告；ok 为 false 时带原因码，工作区保持原样。',
          jsonSchema: MOVE_RESULT_JSON,
        },
      },
      'ohMyDsh/previewWorkspaceTreeMove': {
        service: SERVICE,
        description: '预览把一个工作区拖入另一个工作区树后的目录、Harness 与 DSH 会话迁移计划。',
        invocation: { kind: 'direct' },
        parameters: [{
          name: 'request',
          description: '源工作区与目标工作区。',
          source: 'json',
          codec: {
            mode: 'strict',
            typeSymbol: `${PACKAGE}/types#WorkspaceTreeMoveRequest`,
            create: () => (treeMoveRequest ??= z.object({ workspaceId: z.string(), targetWorkspaceId: z.string() })),
            jsonSchema: { ...TREE_MOVE_REQUEST_JSON, additionalProperties: true },
          },
          strictCodec: {
            mode: 'strict',
            typeSymbol: `${PACKAGE}/types#WorkspaceTreeMoveRequest`,
            create: () => (strictTreeMoveRequest ??= z.strictObject({ workspaceId: z.string(), targetWorkspaceId: z.string() })),
            jsonSchema: { ...TREE_MOVE_REQUEST_JSON, additionalProperties: false },
          },
        }],
        result: {
          mode: 'strict',
          typeSymbol: `${PACKAGE}#ohMyDsh/previewWorkspaceTreeMove:result`,
          create: () => (treePreviewResult ??= z.object(treePreviewFields)),
          description: '迁移预览；ok 为 false 时带原因码、受影响记录与正在运行的 Harness。',
          jsonSchema: TREE_PREVIEW_JSON,
        },
      },
      'ohMyDsh/moveWorkspaceTree': {
        service: SERVICE,
        description: '把工作区子树迁移到目标工作区目录下，并更新 DSH、Codex 与 Claude Code 的路径记录。',
        invocation: { kind: 'direct' },
        parameters: [{
          name: 'request',
          description: '源工作区与目标工作区。',
          source: 'json',
          codec: {
            mode: 'strict',
            typeSymbol: `${PACKAGE}/types#WorkspaceTreeMoveRequest`,
            create: () => (treeMoveRequest ??= z.object({ workspaceId: z.string(), targetWorkspaceId: z.string() })),
            jsonSchema: { ...TREE_MOVE_REQUEST_JSON, additionalProperties: true },
          },
          strictCodec: {
            mode: 'strict',
            typeSymbol: `${PACKAGE}/types#WorkspaceTreeMoveRequest`,
            create: () => (strictTreeMoveRequest ??= z.strictObject({ workspaceId: z.string(), targetWorkspaceId: z.string() })),
            jsonSchema: { ...TREE_MOVE_REQUEST_JSON, additionalProperties: false },
          },
        }],
        result: {
          mode: 'strict',
          typeSymbol: `${PACKAGE}#ohMyDsh/moveWorkspaceTree:result`,
          create: () => (treeMoveResult ??= z.object({
            ...treePreviewFields,
            movedTotal: z.number().optional(),
            moved: z.array(z.string()).optional(),
            skipped: z.array(z.object({ id: z.string(), reason: z.string() })).optional(),
            bytes: z.number().optional(),
            backupDir: z.string().optional(),
            reindexed: z.boolean().optional(),
            resident: z.array(z.string()).optional(),
          })),
          description: '迁移报告；ok 为 false 时带原因码，已做的写入会回滚。',
          jsonSchema: TREE_MOVE_RESULT_JSON,
        },
      },
      'ohMyDsh/previewWorkspaceFolderMove': {
        service: SERVICE,
        description: '预览把一个工作区移动到指定目标文件夹后的目录、Harness 与 DSH 会话迁移计划。',
        invocation: { kind: 'direct' },
        parameters: [{
          name: 'request',
          description: '源工作区与完整目标路径。',
          source: 'json',
          codec: {
            mode: 'strict',
            typeSymbol: `${PACKAGE}/types#WorkspaceFolderMoveRequest`,
            create: () => (folderMoveRequest ??= z.object({ workspaceId: z.string(), targetPath: z.string() })),
            jsonSchema: { ...FOLDER_MOVE_REQUEST_JSON, additionalProperties: true },
          },
          strictCodec: {
            mode: 'strict',
            typeSymbol: `${PACKAGE}/types#WorkspaceFolderMoveRequest`,
            create: () => (strictFolderMoveRequest ??= z.strictObject({ workspaceId: z.string(), targetPath: z.string() })),
            jsonSchema: { ...FOLDER_MOVE_REQUEST_JSON, additionalProperties: false },
          },
        }],
        result: {
          mode: 'strict',
          typeSymbol: `${PACKAGE}#ohMyDsh/previewWorkspaceFolderMove:result`,
          create: () => (folderPreviewResult ??= z.object(treePreviewFields)),
          description: '迁移预览；ok 为 false 时带原因码、受影响记录与正在运行的 Harness。',
          jsonSchema: TREE_PREVIEW_JSON,
        },
      },
      'ohMyDsh/moveWorkspaceFolder': {
        service: SERVICE,
        description: '把工作区子树移动到指定目标文件夹，并更新 DSH、Codex 与 Claude Code 的路径记录。',
        invocation: { kind: 'direct' },
        parameters: [{
          name: 'request',
          description: '源工作区与完整目标路径。',
          source: 'json',
          codec: {
            mode: 'strict',
            typeSymbol: `${PACKAGE}/types#WorkspaceFolderMoveRequest`,
            create: () => (folderMoveRequest ??= z.object({ workspaceId: z.string(), targetPath: z.string() })),
            jsonSchema: { ...FOLDER_MOVE_REQUEST_JSON, additionalProperties: true },
          },
          strictCodec: {
            mode: 'strict',
            typeSymbol: `${PACKAGE}/types#WorkspaceFolderMoveRequest`,
            create: () => (strictFolderMoveRequest ??= z.strictObject({ workspaceId: z.string(), targetPath: z.string() })),
            jsonSchema: { ...FOLDER_MOVE_REQUEST_JSON, additionalProperties: false },
          },
        }],
        result: {
          mode: 'strict',
          typeSymbol: `${PACKAGE}#ohMyDsh/moveWorkspaceFolder:result`,
          create: () => (folderMoveResult ??= z.object({
            ...treePreviewFields,
            movedTotal: z.number().optional(),
            moved: z.array(z.string()).optional(),
            skipped: z.array(z.object({ id: z.string(), reason: z.string() })).optional(),
            bytes: z.number().optional(),
            backupDir: z.string().optional(),
            reindexed: z.boolean().optional(),
            resident: z.array(z.string()).optional(),
          })),
          description: '迁移报告；ok 为 false 时带原因码，已做的写入会回滚。',
          jsonSchema: TREE_MOVE_RESULT_JSON,
        },
      },
    },
  }
}
