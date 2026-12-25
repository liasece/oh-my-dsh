/**
 * 浏览器入口提供输入框控件和统一设置页。候选与工作区目录方法共用一次 Typert 挂载。
 * 创建会话由宿主的 agent 工具执行，浏览器只负责它的设置开关。
 */
window.__ModuleLoader__.load({
  id: 'oh-my-dsh',
  factory(require) {
    const React = require('react')
    const ReactDOM = require('react-dom')
    const { z } = require('zod')
    const h = React.createElement

    /** 插件包名，也是 profile 里的条目 id 与设置命名空间。 */
    const PACKAGE = 'oh-my-dsh'
    /** 输入框上方那道提示词候选条。 */
    const DOCK_SLOT = 'conversation.input.dock'

    //#region Typert remote info（取自 @deepseek-ai/dsh-typert-protocol/remote-info，MIT）
    function createTypertRemoteInfo(spec, zod) { return new RemoteInfo(spec, zod) }
    class RemoteInfo {
      constructor(spec, zod) { this.spec = spec; this.zod = zod; this.index = undefined }
      get package() { return this.spec.package }
      get descriptors() { return this.resolve().descriptors }
      get methods() { return this.resolve().methods }
      resolve() {
        if (this.index !== undefined) return this.index
        const zod = this.zod
        const descriptors = []
        const methods = Object.create(null)
        for (const [endpoint, definition] of Object.entries(this.spec.methods)) {
          const separator = endpoint.indexOf('/')
          const namespace = endpoint.slice(0, separator)
          const method = endpoint.slice(separator + 1)
          const parameters = definition.parameters.map(parameter => ({ ...parameter, wire: parameter.wire ?? parameter.name }))
          const descriptor = {
            ...definition,
            id: `${this.spec.package}#${endpoint}`,
            namespace,
            method,
            parameters,
            result: definition.result.description === undefined ? definition.result : new ResultValue(definition.result),
          }
          if (definition.invocation.kind === 'direct') {
            const inputs = []
            methods[endpoint] = Object.assign(descriptor, {
              input(options) {
                const strict = options?.strict === true
                return inputs[strict ? 1 : 0] ??= new NamedInput(parameters, strict, zod)
              },
              invoke(remote, input, signal) {
                const values = parameters.map(parameter => input[parameter.wire])
                if (definition.cancellation !== undefined) values.push(signal)
                const receiver = Reflect.get(remote, namespace)
                const call = Reflect.get(receiver, method)
                return call.apply(receiver, values)
              },
            })
          }
          descriptors.push(descriptor)
        }
        return this.index = { descriptors, methods }
      }
    }
    const optional = parameter => parameter.source === 'json' && parameter.acceptsUndefined === true
    class NamedInput {
      constructor(parameters, strict, zod) { this.parameters = parameters; this.strict = strict; this.zod = zod }
      codec(parameter) { return this.strict ? parameter.strictCodec : parameter.codec }
      create = () => this.schema ??= this.zod.strictObject(Object.fromEntries(this.parameters.map(parameter => {
        const value = this.codec(parameter).create()
        return [parameter.wire, optional(parameter) ? value.optional() : value.nonoptional()]
      })))
      get jsonSchema() { return this.project().jsonSchema }
      get jsonSchemaError() { return this.project().jsonSchemaError }
      project() {
        if (this.projection !== undefined) return this.projection
        const unavailable = this.parameters.find(parameter => this.codec(parameter).jsonSchema === undefined)
        if (unavailable !== undefined) return this.projection = { jsonSchemaError: `No JSON Schema for parameter ${unavailable.wire}` }
        return this.projection = {
          jsonSchema: {
            type: 'object',
            properties: Object.fromEntries(this.parameters.map(parameter => [parameter.wire, {
              ...this.codec(parameter).jsonSchema,
              ...(parameter.description === undefined ? {} : { description: parameter.description }),
            }])),
            required: this.parameters.filter(parameter => !optional(parameter)).map(parameter => parameter.wire),
            additionalProperties: false,
          },
        }
      }
    }
    class ResultValue {
      constructor(spec) { this.spec = spec }
      get mode() { return this.spec.mode }
      get typeSymbol() { return this.spec.typeSymbol }
      get create() { return this.spec.create }
      get decode() { return this.spec.decode }
      get encode() { return this.spec.encode }
      get description() { return this.spec.description }
      get jsonSchemaError() { return this.spec.jsonSchemaError }
      get jsonSchema() {
        if (this.projection === undefined) {
          const schema = this.spec.jsonSchema
          this.projection = { value: schema === undefined ? undefined : { ...schema, description: this.spec.description } }
        }
        return this.projection.value
      }
    }
    //#endregion
    //#endregion

    //#region Remote spec（与 Host 的 lib/remote.js 一致）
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
          description: '按推荐顺序排列的下一条提示词候选；没有可推荐的时为空数组。',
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

    let candidatesRequest, strictCandidatesRequest, candidatesResult
    let workspacesResult, moveRequest, strictMoveRequest, moveResult
    let treeMoveRequest, strictTreeMoveRequest, treePreviewResult, treeMoveResult
    let folderMoveRequest, strictFolderMoveRequest, folderPreviewResult, folderMoveResult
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
    const TYPERT_REMOTE = createTypertRemoteInfo({
      package: PACKAGE,
      methods: {
        'ohMyDsh/candidates': {
          service: 'ohMyDsh',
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
          service: 'ohMyDsh',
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
          service: 'ohMyDsh',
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
          service: 'ohMyDsh',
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
          service: 'ohMyDsh',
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
          service: 'ohMyDsh',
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
          service: 'ohMyDsh',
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
    }, z)
    //#endregion

    //#region 配置：各段共用一张表单，读写都按 `config.<段名>` 走
    /**
     * 取本插件的配置表单；宿主没挂 configForms 时返回 undefined。
     * @param ctx 浏览器侧上下文。
     */
    function configFormOf(ctx) {
      const forms = ctx.get?.('configForms')
      if (forms === undefined || typeof forms.get !== 'function') return undefined
      return forms.get(PACKAGE)
    }

    /**
     * 读某个功能段的当前值。
     *
     * 段里的每个字段都是 volatile 引用，逐个拆开；段缺席时给空对象，让各功能退回
     * 自己的默认值。
     * @param form 配置表单（可能是 undefined）。
     * @param key 配置段名。
     */
    function readSection(form, key) {
      const raw = form?.getSnapshot?.()?.value?.[key]
      if (raw === null || typeof raw !== 'object') return {}
      return Object.fromEntries(Object.entries(raw).map(([field, value]) => [field, plain(value)]))
    }

    /**
     * 某个功能是否启用。
     *
     * 配置读不到时一律当作启用：功能在旧宿主上照样能用，只是没有开关。
     * @param form 配置表单（可能是 undefined）。
     * @param key 段名。
     */
    function sectionEnabled(form, key) {
      const snapshot = form?.getSnapshot?.()
      return snapshot?.status !== 'loading' && plain(snapshot?.value?.[key]?.enabled) !== false
    }

    /**
     * 写某个功能段里的字段。
     *
     * 路径必须落到 volatile 的叶子（`['peakValley', 'sessions']`）：宿主不接受
     * 对整段的写入，也不会在没有写入通道时静默成功。
     * @param form 配置表单。
     * @param key 段名。
     * @param patch 只带要改的字段。
     * @returns 宿主是否接受。
     */
    async function writeSection(form, key, patch) {
      if (typeof form?.mutate !== 'function') return false
      const ops = Object.entries(patch).map(([field, value]) => ({ op: 'set', path: [key, field], value }))
      if (ops.length === 0) return true
      return form.mutate(ops)
    }

    /**
     * 订阅某个功能段的启用状态，供「不渲染就不该请求」的组件使用。
     * @param form 配置表单。
     * @param key 段名。
     * @returns 当前是否启用；配置改动后自动刷新。
     */
    function useSectionEnabled(form, key) {
      const read = () => sectionEnabled(form, key)
      const [enabled, setEnabled] = React.useState(read)
      React.useEffect(() => {
        const sync = () => setEnabled(read())
        sync()
        if (form === undefined || typeof form.subscribe !== 'function') return undefined
        return form.subscribe(sync)
      }, [form, key])
      return enabled
    }
    //#endregion


    function useSavedTimeout(saved, setSaved) {
      React.useEffect(() => {
        if (!saved) return
        const timer = setTimeout(() => setSaved(false), 1500)
        return () => clearTimeout(timer)
      }, [saved, setSaved])
    }

    const PRIMITIVES = (() => {
      try {
        return require('@deepseek-ai/dsh-client-ui-primitives') ?? {}
      } catch {
        return {}
      }
    })()

    /** 退化的弹层容器：只补宿主的表面视觉，其余照旧。 */
    const FallbackSurface = React.forwardRef(function FallbackSurface({ children, className, ...rest }, ref) {
      return React.createElement(
        'div',
        { ...rest, ref, className: `${className ?? ''} pvm-panelFallback` },
        children,
      )
    })

    const MenuSurface = PRIMITIVES.MenuSurface ?? FallbackSurface

    /** 退化的图标：画一个中性齿轮 / 叉，避免整块空白。 */
    const FallbackIcon = (path) => function IconFallback(props) {
      return React.createElement(
        'svg',
        { viewBox: '0 0 16 16', width: props.size ?? 16, height: props.size ?? 16, 'aria-hidden': true },
        React.createElement('path', { fill: 'currentColor', d: path }),
      )
    }

    const IconSettingsOutlineRegular = PRIMITIVES.IconSettingsOutlineRegular
      ?? FallbackIcon('M8 5.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6Zm0 1.6a1.2 1.2 0 1 1 0 2.4 1.2 1.2 0 0 1 0-2.4Zm6.4 1.2c0 .34-.03.66-.09.98l1.09.85-1.2 2.08-1.3-.52c-.5.42-1.07.75-1.7.96l-.2 1.38h-2.4l-.2-1.38a5.2 5.2 0 0 1-1.7-.96l-1.3.52-1.2-2.08 1.09-.85a5.4 5.4 0 0 1 0-1.96L2.6 6.37l1.2-2.08 1.3.52c.5-.42 1.07-.75 1.7-.96l.2-1.38h2.4l.2 1.38c.63.21 1.2.54 1.7.96l1.3-.52 1.2 2.08-1.09.85c.06.32.09.64.09.98Z')
    const IconCloseOutlineRegular = PRIMITIVES.IconCloseOutlineRegular
      ?? FallbackIcon('M4.2 3.4 8 7.2l3.8-3.8 1.4 1.4L9.4 8.6l3.8 3.8-1.4 1.4L8 10l-3.8 3.8-1.4-1.4 3.8-3.8-3.8-3.8 1.4-1.4Z')

    const PEAK_VALLEY_NS = 'oh-my-dsh.peak-valley'

    /** 宿主条目 id，同时是设置命名空间。 */
    const CONFIG_NS = PACKAGE

    /** 峰谷参考时区。 */
    const TIME_ZONE = 'Asia/Shanghai'

    /** 下拉里可选的参考时区（覆盖常用地区，另加配置里已有的值）。 */
    const TIME_ZONE_OPTIONS = [
      'Asia/Shanghai', 'Asia/Hong_Kong', 'Asia/Taipei', 'Asia/Tokyo', 'Asia/Seoul',
      'Asia/Singapore', 'Asia/Bangkok', 'Asia/Kolkata', 'Asia/Dubai',
      'Europe/London', 'Europe/Paris', 'Europe/Berlin', 'Europe/Moscow',
      'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles',
      'Australia/Sydney', 'Pacific/Auckland', 'UTC',
    ]

    /** 时间下拉的粒度：15 分钟，一天 96 个选项。 */
    const CLOCK_STEP_MINUTES = 15

    /** 生成一天的时间选项。 */
    function clockOptions() {
      const options = []
      for (let minute = 0; minute < 24 * 60; minute += CLOCK_STEP_MINUTES) {
        options.push(formatClock(minute))
      }
      return options
    }

    /** 配置缺席时的兜底时段表：沿用官方工作日两段，路由与谷时相同（等于不切换）。 */
    const FALLBACK_WINDOWS = [
      { start: '09:00', end: '12:00', provider: 'deepseek-account', model: 'deepseek-flash' },
      { start: '14:00', end: '18:00', provider: 'deepseek-account', model: 'deepseek-flash' },
    ]

    /** 拆开 volatile 引用对象：它是 `{ get(), [write]() }`，界面只想要值。 */
    function plain(value) {
      if (value !== null && typeof value === 'object' && typeof value.get === 'function' && value.get.length === 0) {
        return value.get()
      }
      return value
    }

    /** 把瞬间换算到参考时区的星期与当日分钟；与 lib/period.js 同一算法。 */
    function zonedParts(instant, timeZone) {
      const fallback = () => {
        const shifted = new Date(instant.getTime() + 8 * 60 * 60 * 1000)
        return { day: shifted.getUTCDay(), minute: shifted.getUTCHours() * 60 + shifted.getUTCMinutes() }
      }
      try {
        const parts = new Intl.DateTimeFormat('en-US', {
          timeZone,
          weekday: 'short',
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23',
        }).formatToParts(instant)
        const pick = (type) => parts.find((part) => part.type === type)?.value
        const days = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }
        const day = days[pick('weekday')]
        const hour = Number(pick('hour'))
        const minute = Number(pick('minute'))
        if (day === undefined || !Number.isFinite(hour) || !Number.isFinite(minute)) return fallback()
        return { day, minute: hour * 60 + minute }
      } catch {
        return fallback()
      }
    }

    /** 解析 `HH:MM` 为当日分钟；与 lib/period.js 同一规则。 */
    function parseClock(text) {
      if (typeof text !== 'string') return undefined
      const match = /^\s*(\d{1,2}):(\d{2})\s*$/u.exec(text)
      if (match === null) return undefined
      const hour = Number(match[1])
      const minute = Number(match[2])
      if (!Number.isInteger(hour) || !Number.isInteger(minute)) return undefined
      if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return undefined
      return hour * 60 + minute
    }

    /** 把当日分钟格式化成 `HH:MM`。 */
    function formatClock(minutes) {
      return `${String(Math.floor(minutes / 60) % 24).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
    }

    /** 当日分钟是否落在区间内（左闭右开，支持跨零点）。 */
    function within(minute, start, end) {
      if (start === end) return false
      if (start < end) return minute >= start && minute < end
      return minute >= start || minute < end
    }

    /**
     * 找出某个瞬间命中的时段；与宿主侧 windowAt 同一口径。
     *
     * 周末整天不命中（走窗口外路由），所以界面与真实路由不会打架。
     * @param windows 配置里的 peakWindows。
     * @param instant 判定时刻。
     * @param timeZone 参考时区。
     */
    function windowAt(windows, instant, timeZone = TIME_ZONE) {
      if (!Array.isArray(windows)) return undefined
      const { day, minute } = zonedParts(instant, timeZone)
      if (day === 0 || day === 6) return undefined
      for (let index = 0; index < windows.length; index += 1) {
        const raw = windows[index]
        if (raw === null || typeof raw !== 'object') continue
        const start = parseClock(raw.start)
        const end = parseClock(raw.end)
        if (start === undefined || end === undefined) continue
        if (within(minute, start, end)) {
          return { index, start, end, route: { provider: raw.provider, model: raw.model } }
        }
      }
      return undefined
    }

    const peakValleyZh = {
      chipOn: '峰谷动态',
      chipOff: '峰谷已关闭',
      chipPeak: '峰时',
      chipOffPeak: '谷时',
      chipEnable: '开启峰谷动态：按当前时段选真实路由',
      chipDisable: '关闭峰谷动态：切到退出目标',
      chipBusy: '切换中…',
      chipFailed: '切换失败：{error}',
      chipFailedShort: '开关失败',
      openSettings: '打开峰谷动态设置',
      close: '关闭',
      stateLabel: '峰谷动态',
      featureLabel: '功能开关',
      featureHint: '关掉后不再改动任何会话的模型位；下面这些设置原样保留，重新打开即恢复。',
      featureOn: '已开启',
      featureOff: '已关闭',
      defaultState: '按会话开启',
      defaultStateHint: '开关只作用于单个会话；新建会话沿用你上一次切换的结果，已有会话不受影响。',
      statesCount: '已开启 {count} 个会话',
      nextSessionOn: '新会话：开',
      nextSessionOff: '新会话：关',
      routeHint: '填写 provider 与 model，保存后立即生效。',
      timeZoneLabel: '参考时区',
      timeZoneHint: '峰谷时段按这个时区判定，默认 Asia/Shanghai。',
      overridesLabel: '按会话覆盖',
      overridesNone: '没有会话与默认值不同。',
      overridesCount: '有 {count} 个会话与默认值不同。',
      overridesClear: '全部恢复默认',
      saved: '已保存',
      invalid: '时区与窗口外路由的 provider/model 都不能为空。',
      invalidWindow: '每个时段的时间必须是合法 HH:MM，provider 与 model 也不能为空。',
      chipOutside: '时段外',
      windowsLabel: '时段表',
      windowsHint: '落在某个时段内就用该时段的模型；时段只在工作日生效，周末与时段外走下面的路由。',
      windowLabel: '时段 {index}',
      startLabel: '开始',
      endLabel: '结束',
      addWindow: '添加时段',
      remove: '删除',
      offPeakHint: '时段之外（含周末）使用的路由。',
      title: '峰谷动态',
      description: '按 DeepSeek 官方峰谷时段，用 DSH 原生模型选择在两条真实路由之间切换。选中「峰谷动态」的会话即由本插件托管，跨时段自动改写。',
      state: '本会话',
      stateOn: '托管中',
      stateOff: '已关闭',
      currentPeriod: '当前时段',
      periodPeak: '峰时（全价）',
      periodOffPeak: '谷时（半价）',
      peakRoute: '峰时路由',
      offPeakRoute: '谷时路由',
      notConfigurable: '本部署没有开放峰谷配置的写入，这里只显示当前值。',
      saveFailed: '保存失败：{error}',
      providerLabel: '提供方',
      modelLabel: '模型',
      noSession: '当前没有打开的会话。',
    }

    const peakValleyEn = {
      chipOn: 'Peak/Valley',
      chipOff: 'Peak/Valley off',
      chipPeak: 'Peak',
      chipOffPeak: 'Off-peak',
      chipEnable: 'Enable Peak/Valley: route by the current period',
      chipDisable: 'Disable Peak/Valley: switch to the exit target',
      chipBusy: 'Switching…',
      chipFailed: 'Switch failed: {error}',
      chipFailedShort: 'Toggle failed',
      openSettings: 'Open Peak/Valley settings',
      close: 'Close',
      stateLabel: 'Peak/Valley',
      featureLabel: 'Feature switch',
      featureHint: 'When off, no session model is touched; the settings below stay as they are and take effect again when you turn it back on.',
      featureOn: 'On',
      featureOff: 'Off',
      defaultState: 'Per-session',
      defaultStateHint: 'The switch applies to one session. New sessions start at your last toggle; existing sessions are untouched.',
      statesCount: '{count} session(s) on',
      nextSessionOn: 'New sessions: on',
      nextSessionOff: 'New sessions: off',
      routeHint: 'Provider and model; saved values take effect immediately.',
      timeZoneLabel: 'Reference time zone',
      timeZoneHint: 'Peak windows are evaluated in this zone; defaults to Asia/Shanghai.',
      overridesLabel: 'Per-session overrides',
      overridesNone: 'No session differs from the default.',
      overridesCount: '{count} session(s) differ from the default.',
      overridesClear: 'Reset all to default',
      saved: 'Saved',
      invalid: 'Time zone and the outside-window route both need a provider and a model.',
      invalidWindow: 'Every window needs a valid HH:MM range and a provider plus model.',
      chipOutside: 'Outside windows',
      windowsLabel: 'Time windows',
      windowsHint: 'A window uses its own model while active. Windows apply on weekdays; weekends and gaps use the route below.',
      windowLabel: 'Window {index}',
      startLabel: 'Start',
      endLabel: 'End',
      addWindow: 'Add window',
      remove: 'Remove',
      offPeakHint: 'Route used outside every window, including weekends.',
      title: 'Peak/Valley',
      description: 'Switch between two real routes on DeepSeek official peak and off-peak hours through the native model selection. A session that selects Peak/Valley is managed and rewritten when the period changes.',
      state: 'This session',
      stateOn: 'Managed',
      stateOff: 'Off',
      currentPeriod: 'Current period',
      periodPeak: 'Peak (full price)',
      periodOffPeak: 'Off-peak (half price)',
      peakRoute: 'Peak route',
      offPeakRoute: 'Off-peak route',
      notConfigurable: 'This deployment does not expose Peak/Valley config writes; the current values are read-only here.',
      saveFailed: 'Save failed: {error}',
      providerLabel: 'Provider',
      modelLabel: 'Model',
      noSession: 'No session is open.',
    }

    /** 只用主题令牌；类名带本插件前缀，随宿主的明暗主题自动切换。 */
    const CSS = `
/* 整组：开关 + 齿轮，作为输入框右侧的一个紧凑控件。 */
.pvm-root{display:inline-flex;align-items:center;gap:2px;position:relative;flex:none}
/*
 * 功能开关：胶囊轨道 + 圆钮 + 文案。
 *
 * 设置页板块的「功能开关」与输入框右侧的峰谷开关共用这一套形状，所以类名
 * 用插件级前缀 omd-，不随某个功能走。轨道宽度与宿主自己的 switch 同构，
 * 只是缩小到 26×15 以适配 36px 的输入框工具条。
 */
.omd-switch{box-sizing:border-box;border:none;outline:none;background:0 0;font:inherit;cursor:pointer;display:inline-flex;align-items:center;gap:7px;height:28px;padding:0 8px 0 6px;border-radius:var(--dsw-radius-md);color:var(--dsw-alias-label-secondary);white-space:nowrap;flex:none}
.omd-switch:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.omd-switch:focus-visible{box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary))}
.omd-switch:disabled{opacity:.55;cursor:default}
.omd-switch[data-on="true"]{color:var(--dsw-alias-label-primary)}
.omd-switchTrack{position:relative;display:inline-block;flex:none;width:26px;height:15px;border-radius:999px;background:var(--dsw-alias-state-idle-primary,#8b909a);transition:background .15s ease}
.omd-switch[data-on="true"] .omd-switchTrack{background:var(--dsw-alias-state-success-primary)}
.omd-switch[data-busy="true"] .omd-switchTrack{background:var(--dsw-alias-state-warn-primary)}
.omd-switchThumb{position:absolute;top:2px;left:2px;width:11px;height:11px;border-radius:50%;background:var(--dsw-alias-bg-base,#fff);transition:transform .15s ease}
.omd-switch[data-on="true"] .omd-switchThumb{transform:translateX(11px)}
.omd-switchText{display:inline-flex;align-items:baseline;gap:5px;min-width:0}
.omd-switchLabel{font-size:13px;line-height:20px}
.omd-switchLabel[data-error="true"]{color:var(--dsw-alias-state-error-primary)}
.pvm-period{color:var(--dsw-alias-label-caption);font-size:12px}
/* 设置齿轮：与开关同高的图标按钮。 */
.pvm-gear{box-sizing:border-box;border:none;outline:none;background:0 0;cursor:pointer;flex:none;display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:var(--dsw-radius-sm);color:var(--dsw-alias-label-caption)}
.pvm-gear:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.pvm-gear:focus-visible{box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary))}
/* 降级提示：拿不到快捷键服务时告诉用户设置在哪一页。 */
/*
 * 浮层：外观全部由宿主的 MenuSurface 提供 —— 它的 material 子层已经画了
 * --dsw-menu-surface-fill 与毛玻璃，外层还带 --dsw-radius-lg。
 * 所以这里绝不能自己设 background / box-shadow / border-radius，否则会盖住它。
 *
 * 唯一必须由调用方提供的是 position:fixed：MenuSurface 自身是 relative
 * （官方模型菜单的样式里同样自己声明了 fixed）。
 */
.pvm-panel{box-sizing:border-box;position:fixed;width:min(420px,calc(100vw - 32px));max-height:calc(100dvh - 32px);padding:12px 14px;z-index:1100;color:var(--dsw-alias-label-primary);display:flex;flex-direction:column}
.pvm-panelFallback{background:var(--dsw-menu-surface-fill,var(--dsw-alias-bg-layer-2));box-shadow:var(--dsw-elevation-prominent,0 4px 16px rgba(0,0,0,.18));backdrop-filter:var(--dsw-menu-backdrop-filter,none);border-radius:var(--dsw-radius-lg)}
.pvm-panelBody{min-height:0;max-height:min(64vh,520px);overflow:auto;overscroll-behavior:contain;flex-direction:column;display:flex;gap:10px;margin-top:8px}
.pvm-panelHead{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:2px}
.pvm-panelTitle{color:var(--dsw-alias-label-primary);font-size:13px;font-weight:600;line-height:20px}
.pvm-iconButton{box-sizing:border-box;border:none;outline:none;background:0 0;cursor:pointer;flex:none;display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:var(--dsw-radius-sm);color:var(--dsw-alias-label-caption);padding:0}
.pvm-iconButton:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.pvm-iconButton:focus-visible{box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary))}
.pvm-errorDot{position:absolute;top:1px;right:1px;width:5px;height:5px;border-radius:50%;background:var(--dsw-alias-state-error-primary)}
.pvm-section{container-type:inline-size;flex:none;overflow-wrap:anywhere;max-width:720px;color:var(--dsw-alias-label-primary);flex-direction:column;gap:12px;display:flex}
.pvm-heading{margin:0;font-size:18px;font-weight:600;line-height:26px}
.pvm-intro{color:var(--dsw-alias-label-tertiary);margin:0;font-size:13px;line-height:20px}
.pvm-row{border-bottom:.5px solid var(--dsw-alias-border-l2);align-items:center;gap:16px;padding:14px 0;display:flex}
.pvm-rowText{flex-direction:column;flex:1;gap:3px;min-width:0;display:flex}
.pvm-rowTitle{color:var(--dsw-alias-label-primary);font-size:14px;line-height:22px}
.pvm-rowHint{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.pvm-value{color:var(--dsw-alias-label-secondary);font-family:var(--ds-font-family-code);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.pvm-error{color:var(--dsw-alias-state-error-primary);margin:0;font-size:12px;line-height:18px}
.pvm-ok{color:var(--dsw-alias-state-success-primary);margin:0;font-size:12px;line-height:18px}
.pvm-badge{box-sizing:border-box;max-width:100%;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-xs);color:var(--dsw-alias-label-secondary);flex:none;padding:1px 6px;font-size:11px;line-height:16px}
.pvm-field{border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-2);flex-direction:column;gap:8px;padding:10px 12px;display:flex}
.pvm-fieldHead{color:var(--dsw-alias-label-primary);font-size:13px;font-weight:500;line-height:20px;display:flex;align-items:center;gap:8px}
.pvm-inputs{grid-template-columns:minmax(0,1fr) minmax(0,1.6fr);gap:8px;display:grid}
/* 下拉：与输入框同一套度量，只把箭头换成宿主的中性样式。 */
.pvm-selectWrap{display:block;min-width:0;position:relative}
.pvm-select{box-sizing:border-box;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md);width:100%;height:32px;font:inherit;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);padding:0 26px 0 8px;font-size:13px;line-height:20px;appearance:none;cursor:pointer;text-overflow:ellipsis}
.pvm-select:focus{border-color:var(--dsw-alias-state-business-primary);outline:none}
.pvm-select:disabled{opacity:.6;cursor:default}
.pvm-selectWrap::after{content:"";pointer-events:none;position:absolute;right:9px;top:50%;width:6px;height:6px;margin-top:-4px;border-right:1.2px solid var(--dsw-alias-label-caption);border-bottom:1.2px solid var(--dsw-alias-label-caption);transform:rotate(45deg)}
.pvm-srOnly{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.pvm-actions{display:flex;align-items:center;gap:10px}
.pvm-button{box-sizing:border-box;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);height:32px;color:var(--dsw-alias-label-primary);font:inherit;cursor:pointer;background:0 0;align-items:center;padding:0 14px;font-size:13px;line-height:20px;display:inline-flex}
.pvm-button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.pvm-button:disabled{opacity:.4;cursor:default}
.pvm-linkButton{border:none;background:0 0;font:inherit;color:var(--dsw-alias-state-error-primary);cursor:pointer;margin-left:auto;padding:0 2px;font-size:12px;line-height:18px}
.pvm-linkButton:hover:not(:disabled){text-decoration:underline}
.pvm-linkButton:disabled{opacity:.4;cursor:default}
/*
 * 工作区行的聚合状态点。宿主没有给工作区行留槽位（见 registerWorkspaceStatus），
 * 这里补一个与会话行同尺寸的按钮：宽高按 16px 的图标格做成 20px 热区，内部
 * 复用宿主的 StateDot（拿不到它时才用下面的退化点）。
 */
.omd-wsStatus{display:inline-flex;align-items:center;flex:none}
.omd-wsStatusButton{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;flex:none;width:20px;height:20px;padding:0;margin:0;border:0;border-radius:var(--dsw-radius-sm);background:transparent;cursor:pointer;color:var(--dsw-alias-label-tertiary)}
.omd-wsStatusButton:hover{background:var(--dsw-alias-interactive-bg-hover)}
.omd-wsStatusButton:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
.omd-wsDot{position:relative;display:inline-block;flex:none;width:10px;height:10px}
.omd-wsDot::after{content:"";position:absolute;inset:20%;border-radius:50%;background:currentColor}
.omd-wsDot[data-state="done"]{color:var(--dsw-alias-state-success-primary)}
.omd-wsDot[data-state="warning"]{color:var(--dsw-alias-state-warn-primary)}
.omd-wsDot[data-state="error"]{color:var(--dsw-alias-state-error-primary)}
.omd-wsDot[data-state="idle"]{color:var(--dsw-alias-state-idle-primary)}
.omd-wsSpinner{box-sizing:border-box;display:inline-block;flex:none;width:14px;height:14px;border:2px solid var(--dsw-alias-label-tertiary);border-top-color:transparent;border-radius:50%;animation:omd-wsSpin 1.5s linear infinite}
@keyframes omd-wsSpin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion: reduce){.omd-wsSpinner{animation:none}}
/* 工作区文件夹迁移：拖动提示、菜单表单、确认/错误对话框。 */
.omd-wtHint{box-sizing:border-box;position:fixed;left:50%;bottom:max(28px,env(safe-area-inset-bottom));z-index:1200;transform:translateX(-50%);display:flex;align-items:center;gap:8px;max-width:min(720px,calc(100vw - 32px));padding:8px 14px;border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary);box-shadow:0 8px 24px rgba(0,0,0,.16);font-size:13px;line-height:20px;pointer-events:none;width:max-content;overflow-wrap:anywhere;border-radius:14px}
.omd-wtHint[data-tone="warn"]{color:var(--dsw-alias-state-warn-primary);border-color:var(--dsw-alias-state-warn-primary)}
.omd-wtHintText{overflow:hidden;text-overflow:ellipsis}
.omd-wtTarget{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:-2px;border-radius:var(--dsw-radius-sm)}
.omd-wtBackdrop{position:fixed;inset:0;z-index:1300;display:flex;align-items:center;justify-content:center;box-sizing:border-box;height:100dvh;background:rgba(0,0,0,.36);
  --edge:clamp(12px,4vw,24px);padding:max(var(--edge),env(safe-area-inset-top)) max(var(--edge),env(safe-area-inset-right)) max(var(--edge),env(safe-area-inset-bottom)) max(var(--edge),env(safe-area-inset-left))}
.omd-wtDialog{box-sizing:border-box;width:min(580px,100%);max-height:100%;overflow:auto;overscroll-behavior:contain;overflow-wrap:anywhere;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg,14px);background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary);box-shadow:0 18px 60px rgba(0,0,0,.24);padding:clamp(14px,4vw,22px)}
.omd-wtTitle{margin:0 0 8px;font-size:16px;line-height:24px;font-weight:600}
.omd-wtText{margin:0 0 8px;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px}
.omd-wtPath{display:block;margin:4px 0 8px;padding:8px 10px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-family:var(--ds-font-family-code,monospace);font-size:12px;line-height:18px;word-break:break-all}
.omd-wtArrow{margin:0 8px;color:var(--dsw-alias-label-tertiary)}
.omd-wtList{margin:8px 0;padding:0;list-style:none;display:flex;flex-direction:column;gap:6px}
.omd-wtItem{display:flex;gap:8px;align-items:flex-start;padding:8px 10px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-2);font-size:12px;line-height:18px}
.omd-wtItemName{font-weight:500;color:var(--dsw-alias-label-primary);flex:none}
.omd-wtItemText{color:var(--dsw-alias-label-secondary);min-width:0;word-break:break-word}
.omd-wtItem[data-running="true"]{outline:1px solid var(--dsw-alias-state-warn-primary)}
.omd-wtWarn{margin:8px 0;color:var(--dsw-alias-state-warn-primary);font-size:12px;line-height:18px}
.omd-wtError{margin:8px 0;color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px}
.omd-wtOk{margin:8px 0;color:var(--dsw-alias-state-success-primary);font-size:13px;line-height:20px}
.omd-wtField{display:flex;flex-direction:column;gap:4px;margin:10px 0}
.omd-wtLabel{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.omd-wtFieldLine{display:flex;gap:8px;align-items:center}
.omd-wtInput{box-sizing:border-box;flex:1 0 auto;width:0;min-width:0;height:32px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px}
.omd-wtField>.omd-wtInput{flex:none;width:100%}
.omd-wtInput:focus{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:-1px}
.omd-wtActions{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px;margin-top:16px}
.omd-wtMeta{margin:0 0 4px;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
`

    /** 模板替换：`{error}` 这类占位符。 */
    function format(text, values) {
      return String(text).replace(/\{(\w+)\}/g, (whole, key) => (values[key] === undefined ? whole : String(values[key])))
    }

    /**
     * 某个会话此刻是否启用峰谷动态。
     *
     * 有覆盖用覆盖，没有就用默认值 —— 与宿主侧 stateForSession 同一口径，
     * 所以新会话会继承「上一次操作」的结果。
     * @param state readState() 的结果。
     * @param sessionId 会话 id。
     */
    function sessionOn(state, sessionId) {
      if (sessionId === undefined) return false
      return state.sessions[sessionId] === true
    }

    /** 永远返回 undefined 的只读源：某个可观察值此刻不存在时用它占位。 */
    const ABSENT_SOURCE = { getSnapshot: () => undefined, subscribe: () => () => {} }

    /**
     * 在模块加载时就把样式挂上 head。
     *
     * 宿主自带的客户端包（ui-conversation、ui-model-selection 等）都在模块
     * 顶层做这件事，而不是放进 apply：apply 的时机由插件的依赖激活顺序决定，
     * 一旦晚于首帧渲染，组件先以无样式状态出现。这里跟随宿主约定。
     */
    function installStyles(styles) {
      if (typeof document === 'undefined') return
      const tagId = 'oh-my-dsh/client.css'
      const existing = document.querySelector(`style[data-plugin-css=${JSON.stringify(tagId)}]`)
      if (existing !== null) {
        // 浏览器半边会被 HMR 原地重载：样式标签还在，内容要跟上新模块。
        if (existing.textContent !== styles) existing.textContent = styles
        return
      }
      const tag = document.createElement('style')
      tag.dataset.plugin = PACKAGE
      tag.dataset.pluginCss = tagId
      tag.textContent = styles
      document.head.appendChild(tag)
    }


    /**
     * 胶囊开关：一条圆角轨道，里面一枚圆钮，右侧跟一句状态文案。
     *
     * 设置页板块的「功能开关」与输入框右侧的峰谷开关都用它，保证同一控件在
     * 两个位置看起来是同一个东西。文案由调用方给（设置页是「已开启／已关闭」，
     * 峰谷在文案后面再挂一段时段）。
     *
     * @param {object} props
     * @param {boolean} props.on 当前是否打开。
     * @param {string} props.label 文案。
     * @param {() => void} props.onClick 点击切换。
     * @param {string} [props.title] 悬停说明。
     * @param {string} [props.ariaLabel] 无障碍名称；有可见文案时可不传。
     * @param {boolean} [props.disabled] 不可点时置灰。
     * @param {boolean} [props.busy] 写入中：轨道转黄、文案换成「切换中」。
     * @param {boolean} [props.error] 出错：文案用错误色。
     * @param {import('react').ReactNode} [props.extra] 文案右侧的补充信息。
     */
    function CapsuleSwitch(props) {
      const { on, label, onClick, title, ariaLabel, disabled, busy, error, extra } = props
      return h(
        'button',
        {
          type: 'button',
          className: 'omd-switch',
          role: 'switch',
          'aria-checked': on ? 'true' : 'false',
          'data-on': on ? 'true' : 'false',
          ...(busy ? { 'data-busy': 'true' } : {}),
          disabled,
          onClick,
          ...(title === undefined ? {} : { title }),
          ...(ariaLabel === undefined ? {} : { 'aria-label': ariaLabel }),
        },
        h('span', { className: 'omd-switchTrack', 'aria-hidden': true }, h('span', { className: 'omd-switchThumb' })),
        h(
          'span',
          { className: 'omd-switchText' },
          h('span', { className: 'omd-switchLabel', ...(error ? { 'data-error': 'true' } : {}) }, label),
          extra ?? null,
        ),
      )
    }

    function registerPeakValley(ctx) {
      ctx.effect(() => ctx.locale.register(PEAK_VALLEY_NS, { zh: peakValleyZh, en: peakValleyEn }), 'oh-my-dsh: peak-valley dictionaries')
      const t = ctx.locale.bind(PEAK_VALLEY_NS)


      /** 取本插件的配置表单；宿主没挂 configForms 时返回 undefined。 */
      const configForm = () => {
        const forms = ctx.get('configForms')
        if (forms === undefined || typeof forms.get !== 'function') return undefined
        return forms.get(CONFIG_NS)
      }

      /**
       * 读一次宿主提供的模型目录（provider → models）。
       *
       * 用于把「provider / model」做成下拉：能选就不该让人手打。
       * 读取失败不抛给界面，只让下拉退化成「只有当前值」。
       *
       * 0.3.0 起目录挂在 `models` Remote 命名空间（`@deepseek-ai/dsh-api-settings-controller`），
       * 不再是 `session` 命名空间的方法；返回的 `groups` 形状没变，另外多了
       * `default`、`routableProviders` 与 `failures`，这份下拉只用到 `groups`。
       * @returns {Promise<{groups: Array<{id: string, models: Array<{id: string, name: string}>}>}>}
       */
      let catalogOnce
      const loadCatalog = () => {
        if (catalogOnce !== undefined) return catalogOnce
        catalogOnce = Promise.resolve()
          .then(() => ctx.remote.models.catalog())
          .then((response) => {
            if (!response.ok) throw new Error(`${response.error.code}: ${response.error.message}`)
            const groups = Array.isArray(response.value?.groups) ? response.value.groups : []
            return {
              groups: groups.map((group) => ({
                id: String(group.id),
                models: (Array.isArray(group.models) ? group.models : []).map((model) => ({
                  id: String(model.id),
                  name: typeof model.name === 'string' && model.name !== '' ? model.name : String(model.id),
                })),
              })),
            }
          })
          .catch((error) => {
            ctx.logger?.debug?.('peak-valley: 读取模型目录失败: ' + String(error))
            // 失败不缓存，下次打开还能重试。
            catalogOnce = undefined
            return { groups: [] }
          })
        return catalogOnce
      }

      /**
       * 读插件配置的当前值。
       *
       * 配置缺席时退回与宿主一致的默认值，让开关在插件刚装好时也能用。
       * `writable` 表示有没有写入通道（没有 configForms 就只能只读显示）。
       */
      const readState = (form) => {
        const snapshot = form?.getSnapshot?.()
        const value = readSection(form, 'peakValley')
        const sessions = value.sessions !== null && typeof value.sessions === 'object' ? value.sessions : {}
        return {
          enabled: snapshot?.status !== 'loading' && value.enabled !== false,
          sessions,
          lastToggle: value.lastToggle ?? { on: false, at: 0 },
          timeZone: value.timeZone ?? TIME_ZONE,
          peakWindows: Array.isArray(value.peakWindows) ? value.peakWindows : FALLBACK_WINDOWS,
          offPeakRoute: value.offPeakRoute ?? { provider: 'deepseek-account', model: 'deepseek-flash' },
          writable: snapshot?.status === 'ready' && snapshot.writable === true && typeof form?.mutate === 'function',
        }
      }

      /**
       * 切换某个会话的峰谷动态。
       *
       * 打开即记键，关闭即删键。两种操作都同时更新后续新会话的继承设置。
       */
      const setSessionEnabled = async (form, sessionId, next) => {
        const state = readState(form)
        if (!state.writable || !state.enabled || !sessionId) return false
        const sessions = { ...state.sessions }
        if (next) sessions[sessionId] = true
        else delete sessions[sessionId]
        // 同时记下「最近一次动作」：之后新建的会话用它做初始状态。
        // 已有会话不受影响 —— 那要靠会话创建时间与 at 比较，宿主才判断得了。
        return writeSection(form, 'peakValley', { sessions, lastToggle: { on: next, at: Date.now() } })
      }

      /**
       * 保存「时区 + 两条路由」。
       *
       * 一次原子写入多个路径；任意一项被宿主拒绝就整份失败，不会留下半套配置。
       * @param form 配置表单。
       * @param patch 只带需要改的字段。
       * @returns 宿主是否接受。
       */
      const saveRoutes = (form, patch) => writeSection(form, 'peakValley', patch)

      /**
       * 清掉所有「按会话覆盖」，让每个会话都回到默认值。
       * @param form 配置表单。
       * @returns 宿主是否接受。
       */
      const clearSessions = (form) => {
        if (form === undefined || typeof form.mutate !== 'function') return Promise.resolve(false)
        // 将继承起点推到清空时，防止旧会话在下次巡检时再次继承「开」。
        const { lastToggle } = readState(form)
        return writeSection(form, 'peakValley', {
          sessions: {},
          ...(lastToggle.on ? { lastToggle: { on: true, at: Date.now() } } : {}),
        })
      }

      /**
       * 设置页需要的动作。
       *
       * 设置页与齿轮弹层共用这一份，保证两处行为完全一致。
       */
      const settingsActions = () => {
        const form = configForm()
        return {
          form,
          readState: () => readState(form),
          // 整个功能的开关：关掉后宿主不再改动任何会话的模型位。
          setFeatureEnabled: (next) => writeSection(form, 'peakValley', { enabled: next }),
          saveRoutes: (patch) => saveRoutes(form, patch),
          clearSessions: () => clearSessions(form),
          loadCatalog,
        }
      }

      // -----------------------------------------------------------------
      // 输入框右侧的开关胶囊（齿轮弹出同一份设置）
      // -----------------------------------------------------------------
      ctx.slots.inject('conversation.input.right', () =>
        ctx.slots.register(
          {
            name: 'conversation.input.right',
            id: 'oh-my-dsh.peak-valley-toggle',
            order: 10,
            locale: PEAK_VALLEY_NS,
            inject: (sessionId) => {
              const form = configForm()
              return {
                sessionId,
                settingsActions,
                readState: () => readState(form),
                setEnabled: (next) => setSessionEnabled(form, sessionId, next),
                // 可观察源 → `useConfig`。session 作用域的标准源是严格的：
                // 缺键会在渲染期抛错，所以缺席时用只读空源占位。
                hooks: { config: form ?? ABSENT_SOURCE },
              }
            },
          },
          PeakValleyChip,
        ),
      )

      // 设置页只有一个（见 registerUi）：这里只交出本功能那一段的渲染入口，
      // 由合并页按板块摆放。
      return { t, Settings: PeakValleySettings, actions: settingsActions }
    }

    /**
     * 输入框右侧的开关胶囊。
     *
     * 状态来自配置里 `sessions[sessionId]`：这个会话打开过就是开，否则就是关，
     * 与会话选了哪个模型无关。点一下写回配置，宿主下一次请求就按新值走。
     */
    function PeakValleyChip({ sessionId, useConfig, readState, setEnabled, settingsActions, t }) {
      // hook 必须无条件、固定顺序调用（React 规则）。
      const configSnapshot = useConfig((value) => value)
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState(null)
      // 齿轮弹出一个「宿主同款」浮层：portal 到 body，避免被输入框裁切。
      const state = readState()
      const [panelSession, setPanelSession] = React.useState(null)
      const showPanel = state.enabled && panelSession !== null && panelSession === sessionId
      const setShowPanel = open => setPanelSession(open ? sessionId : null)
      React.useEffect(() => {
        if (!state.enabled || panelSession !== sessionId) setPanelSession(null)
      }, [state.enabled, sessionId, panelSession])
      const [panelPos, setPanelPos] = React.useState(null)
      const rootRef = React.useRef(null)
      const panelRef = React.useRef(null)

      // 点浮层外面或按 Esc 关闭，与宿主菜单的手感一致。
      React.useEffect(() => {
        if (!showPanel) return undefined
        const onDown = (event) => {
          if (rootRef.current?.contains(event.target) === true) return
          if (panelRef.current?.contains(event.target) === true) return
          setShowPanel(false)
        }
        const onKey = (event) => {
          if (event.key === 'Escape' && !event.isComposing) {
            setShowPanel(false)
            rootRef.current?.querySelector('.pvm-gear')?.focus()
          }
        }
        document.addEventListener('mousedown', onDown)
        document.addEventListener('keydown', onKey)
        return () => {
          document.removeEventListener('mousedown', onDown)
          document.removeEventListener('keydown', onKey)
        }
      }, [showPanel])
      const [, setTick] = React.useState(0)

      // 跨时段后时段标签要跟着变：15 秒一跳，开销可忽略。
      React.useEffect(() => {
        if (!state.enabled) return undefined
        const timer = setInterval(() => setTick((value) => value + 1), 15000)
        return () => clearInterval(timer)
      }, [state.enabled])

      // 配置快照只用于触发重渲染；真值从同一份表单读，避免两处口径不一致。
      void configSnapshot
      const on = sessionOn(state, sessionId)

      // 当前命中的时段（没有命中就走窗口外路由）。
      const now = new Date()
      const hit = windowAt(state.peakWindows, now, state.timeZone ?? TIME_ZONE)

      const onClick = () => {
        if (busy) return
        setError(null)
        setBusy(true)
        setEnabled(!on)
          .then((accepted) => {
            if (accepted === false) throw new Error(t('notConfigurable'))
            // 这里刻意不直接改模型位：轮次进行中换模型会让下一次请求在工具循环
            // 中途换路由，服务端会拒绝「thinking 没有原样传回」。模型位由宿主
            // 在轮次之间统一对齐（切完开关宿主会立刻对齐一次，不必等巡检）。
            return undefined
          })
          .catch((failure) => {
            setError(format(t('chipFailed'), { error: failure?.message ?? String(failure) }))
          })
          .finally(() => setBusy(false))
      }

      const route = hit === undefined ? state.offPeakRoute : hit.route
      const label = on ? t('chipOn') : t('chipOff')
      const title = error ?? (on
        ? `${t('chipDisable')}\n${route.provider} / ${route.model}`
        : t('chipEnable'))

      // 开关本体：与设置页的「功能开关」同一个胶囊控件。
      const toggle = h(CapsuleSwitch, {
        on,
        busy,
        disabled: busy || !state.writable || !sessionId,
        label: busy ? t('chipBusy') : error !== null ? t('chipFailedShort') : label,
        error: error !== null,
        title,
        ariaLabel: `${t('title')}：${on ? t('stateOn') : t('stateOff')}`,
        onClick,
        extra: on && !busy
          ? h(
            'span',
            { className: 'pvm-period' },
            hit === undefined ? t('chipOutside') : `${formatClock(hit.start)}-${formatClock(hit.end)}`,
          )
          : null,
      })

      // 设置入口：用宿主自己的设置图标，点开同一份设置面板。
      const gear = h(
        'button',
        {
          type: 'button',
          className: 'pvm-iconButton pvm-gear',
          onClick: () => setShowPanel(!showPanel),
          'aria-expanded': showPanel,
          'aria-haspopup': 'dialog',
          title: t('openSettings'),
          'aria-label': t('openSettings'),
        },
        h(IconSettingsOutlineRegular, { size: 16 }),
      )

      // 浮层定位：贴在齿轮上方，超出视口就夹回来；滚动或尺寸变化时跟随。
      React.useLayoutEffect(() => {
        if (!showPanel) {
          setPanelPos(null)
          return undefined
        }
        const place = () => {
          const rect = rootRef.current?.getBoundingClientRect()
          if (rect === undefined) return
          const MARGIN = 12
          const width = panelRef.current?.offsetWidth ?? 0
          const height = panelRef.current?.offsetHeight ?? 0
          let left = rect.right - width
          let top = rect.top - 8 - height
          if (width > 0) left = Math.max(MARGIN, Math.min(left, window.innerWidth - width - MARGIN))
          if (height > 0) top = Math.max(MARGIN, Math.min(top, window.innerHeight - height - MARGIN))
          setPanelPos({ left, top })
        }
        place()
        panelRef.current?.querySelector('button')?.focus({ preventScroll: true })
        window.addEventListener('scroll', place, true)
        window.addEventListener('resize', place)
        let observer
        if (typeof ResizeObserver !== 'undefined' && panelRef.current !== null) {
          observer = new ResizeObserver(place)
          observer.observe(panelRef.current)
        }
        return () => {
          observer?.disconnect()
          window.removeEventListener('scroll', place, true)
          window.removeEventListener('resize', place)
        }
      }, [showPanel])

      // 弹层里复用设置页组件：两处看到的是同一份配置、同一套动作。
      // 未定位前先隐藏但参与布局，好让 offsetWidth/Height 是真的（官方菜单同做法）。
      const canPortal = typeof document !== 'undefined' && document.body != null
      const panel = !showPanel || settingsActions === undefined || !canPortal ? null : ReactDOM.createPortal(
        h(
          MenuSurface,
          {
            ref: panelRef,
            className: 'pvm-panel',
            style: panelPos ?? { visibility: 'hidden', left: 0, top: 0 },
            role: 'dialog',
            'aria-label': t('title'),
          },
          h(
            'div',
            { className: 'pvm-panelHead' },
            h('span', { className: 'pvm-panelTitle' }, t('title')),
            h(
              'button',
              {
                type: 'button',
                className: 'pvm-iconButton',
                title: t('close'),
                'aria-label': t('close'),
                onClick: () => setShowPanel(false),
              },
              h(IconCloseOutlineRegular, { size: 16 }),
            ),
          ),
          h('div', { className: 'pvm-panelBody' }, h(PeakValleySettings, { ...settingsActions(), t, compact: true })),
        ),
        document.body,
      )

      // 功能整体关掉时开关不出现：此时宿主也不会改动任何会话的模型位。
      if (!state.enabled) return null

      return h(
        'span',
        { className: 'pvm-root', ref: rootRef },
        toggle,
        gear,
        panel,
        error !== null ? h('span', { className: 'pvm-errorDot', title: error, 'aria-hidden': true }) : null,
      )
    }

    /** 把一份配置快照转成表单草稿。 */
    function draftOf(state) {
      const route = (value) => ({ provider: value?.provider ?? '', model: value?.model ?? '' })
      return {
        timeZone: state.timeZone ?? TIME_ZONE,
        off: route(state.offPeakRoute),
        windows: (Array.isArray(state.peakWindows) ? state.peakWindows : []).map((raw) => ({
          start: raw?.start ?? '',
          end: raw?.end ?? '',
          provider: raw?.provider ?? '',
          model: raw?.model ?? '',
        })),
      }
    }

    /** 设置页：默认开关 + 时段表（时间 + 模型）+ 窗口外路由 + 时区 + 覆盖清理。 */
    function PeakValleySettings({ form, readState, setFeatureEnabled, saveRoutes, clearSessions, loadCatalog, t, compact = false, embedded = false }) {
      const [state, setState] = React.useState(() => readState())
      const [draft, setDraft] = React.useState(() => draftOf(readState()))
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState(null)
      const [saved, setSaved] = React.useState(false)
      // 模型目录：provider / model 下拉的选项来源。
      const [groups, setGroups] = React.useState([])

      // 载入宿主模型目录，供 provider / model 下拉使用。
      React.useEffect(() => {
        if (!state.enabled || typeof loadCatalog !== 'function') return undefined
        let live = true
        loadCatalog()
          .then((catalog) => {
            if (live) setGroups(catalog.groups)
          })
          .catch(() => {})
        return () => {
          live = false
        }
      }, [state.enabled, loadCatalog])

      // 配置在别处被改（含胶囊）时同步显示值与草稿。
      React.useEffect(() => {
        if (form === undefined || typeof form.subscribe !== 'function') return undefined
        return form.subscribe(() => {
          const next = readState()
          setState(next)
          // 写入还没落地时，快照里还是旧值；此时覆盖草稿会让用户刚改的选择跳回去。
          if (pendingWrites.current === 0) setDraft(draftOf(next))
        })
      }, [form])

      const writable = state.writable
      const hit = windowAt(state.peakWindows, new Date(), state.timeZone ?? TIME_ZONE)
      const overrides = Object.keys(state.sessions ?? {}).length
      const routeText = (route) => (route === undefined ? '—' : `${route.provider} / ${route.model}`)
      /** 当前开启了峰谷动态的会话数。 */
      const enabledCount = Object.values(state.sessions ?? {}).filter((value) => value === true).length

      /** 保存提示只闪一下，不打断编辑。 */
      useSavedTimeout(saved, setSaved)
      /** 写入串行化：保证连点两次时，后一次基于前一次的结果，不会互相覆盖。 */
      const queue = React.useRef(Promise.resolve())
      /** 正在写入的次数：>0 时不要用配置快照覆盖用户刚做的选择。 */
      const pendingWrites = React.useRef(0)

      /**
       * 改一下就写。
       *
       * 没有保存按钮：下拉一变就落库。界面先按用户的选择更新（乐观），
       * 写入失败再把错误显示出来；校验不过只提示、不把坏值写进配置。
       *
       * @param next 界面上的下一份草稿。
       * @param patch 要写的字段（只写变了的）。
       * @param problem 校验错误文案；有值就只提示不写。
       */
      const commit = (next, patch, problem) => {
        setDraft(next)
        if (problem !== undefined) {
          setError(problem)
          return
        }
        setError(null)
        setSaved(false)
        if (!writable) return
        pendingWrites.current += 1
        queue.current = queue.current
          .then(() => saveRoutes(patch))
          .then((accepted) => {
            if (accepted === false) throw new Error(t('notConfigurable'))
            setSaved(true)
            setState(readState())
          })
          .catch((failure) => {
            if (pendingWrites.current === 1) setDraft(draftOf(readState()))
            setError(format(t('saveFailed'), { error: failure?.message ?? String(failure) }))
          })
          .finally(() => {
            pendingWrites.current -= 1
          })
      }

      /** 一行时段是否可用：时间能解析 + 路由不缺项。 */
      const rowProblem = (row) => (
        parseClock(row.start.trim()) === undefined || parseClock(row.end.trim()) === undefined
        || row.provider.trim() === '' || row.model.trim() === ''
          ? t('invalidWindow')
          : undefined
      )

      /** 逐行校验整张时段表。 */
      const windowsProblem = (windows) => {
        for (const row of windows) {
          const problem = rowProblem(row)
          if (problem !== undefined) return problem
        }
        return undefined
      }

      /** 写进配置的形状：时间统一成 `HH:MM`。 */
      const storedWindows = (windows) => windows.map((row) => ({
        start: formatClock(parseClock(row.start.trim())),
        end: formatClock(parseClock(row.end.trim())),
        provider: row.provider.trim(),
        model: row.model.trim(),
      }))

      const setWindow = (index, patch) => {
        const windows = draft.windows.map((row, at) => (at === index ? { ...row, ...patch } : row))
        const problem = windowsProblem(windows)
        commit(
          { ...draft, windows },
          problem === undefined ? { peakWindows: storedWindows(windows) } : undefined,
          problem,
        )
      }

      const addWindow = () => {
        const last = draft.windows[draft.windows.length - 1]
        const windows = [
          ...draft.windows,
          { start: '00:00', end: '00:00', provider: last?.provider ?? '', model: last?.model ?? '' },
        ]
        const problem = windowsProblem(windows)
        commit(
          { ...draft, windows },
          problem === undefined ? { peakWindows: storedWindows(windows) } : undefined,
          problem,
        )
      }

      const removeWindow = (index) => {
        const windows = draft.windows.filter((_row, at) => at !== index)
        const problem = windowsProblem(windows)
        commit(
          { ...draft, windows },
          problem === undefined ? { peakWindows: storedWindows(windows) } : undefined,
          problem,
        )
      }

      /** 时区与窗口外路由也是改即写。 */
      const setTimeZone = (timeZone) => {
        commit(
          { ...draft, timeZone },
          timeZone.trim() === '' ? undefined : { timeZone: timeZone.trim() },
          timeZone.trim() === '' ? t('invalid') : undefined,
        )
      }

      const setOffRoute = (off) => {
        const route = { provider: off.provider.trim(), model: off.model.trim() }
        commit(
          { ...draft, off: route },
          route.provider === '' || route.model === '' ? undefined : { offPeakRoute: route },
          route.provider === '' || route.model === '' ? t('invalid') : undefined,
        )
      }

      const run = (operation, label) => {
        if (busy || !writable) return
        setBusy(true)
        setError(null)
        setSaved(false)
        Promise.resolve().then(operation)
          .then((accepted) => {
            if (accepted === false) throw new Error(label)
            setSaved(true)
            setState(readState())
          })
          .catch((failure) => {
            setError(format(t('saveFailed'), { error: failure?.message ?? String(failure) }))
          })
          .finally(() => setBusy(false))
      }

      /**
       * 时间下拉：15 分钟一档。
       *
       * 当前值若不在这一档网格上（例如手写过 09:07），保留成一个选项，不擅自改配置。
       * @param value 当前 `HH:MM`。
       * @param onChange 变更回调。
       * @param label 无障碍标签。
       */
      const clockSelect = (value, onChange, label) => {
        const options = clockOptions()
        const normalized = typeof value === 'string' ? value : ''
        const list = options.includes(normalized) || normalized === '' ? options : [normalized, ...options]
        return h(
          'label',
          { className: 'pvm-selectWrap' },
          h('span', { className: 'pvm-srOnly' }, label),
          h(
            'select',
            {
              className: 'pvm-select',
              value: normalized,
              disabled: !writable || busy,
              onChange: (event) => onChange(event.target.value),
            },
            normalized === '' ? h('option', { value: '' }, label) : null,
            list.map((option) => h('option', { key: option, value: option }, option)),
          ),
        )
      }

      /**
       * 一组 provider / model 下拉。
       *
       * 选项来自宿主目录；当前值若不在目录里（刚被下线、或手工填过），
       * 仍然保留为一个选项，避免"打开设置就悄悄改掉配置"。
       * @param value 当前路由。
       * @param onChange 变更回调。
       * @param labelPrefix 无障碍标签前缀。
       */
      const routeSelects = (value, onChange, labelPrefix) => {
        const providerIds = groups.map((group) => group.id)
        const models = groups.find((group) => group.id === value.provider)?.models ?? []
        const providerOptions = providerIds.includes(value.provider) || value.provider === ''
          ? providerIds
          : [value.provider, ...providerIds]
        const modelIds = models.map((model) => model.id)
        const modelOptions = modelIds.includes(value.model) || value.model === ''
          ? modelIds
          : [value.model, ...modelIds]
        const modelName = (id) => models.find((model) => model.id === id)?.name ?? id

        return h(
          'div',
          { className: 'pvm-inputs pvm-route' },
          h(
            'label',
            { className: 'pvm-selectWrap' },
            h('span', { className: 'pvm-srOnly' }, `${labelPrefix} ${t('providerLabel')}`),
            h(
              'select',
              {
                className: 'pvm-select',
                value: value.provider,
                title: value.provider,
                disabled: !writable || busy,
                onChange: (event) => {
                  const provider = event.target.value
                  // 换 provider 时，模型跟着落到该 provider 的第一个模型。
                  const nextModels = groups.find((group) => group.id === provider)?.models ?? []
                  const keep = nextModels.some((model) => model.id === value.model)
                  onChange({ provider, model: keep ? value.model : (nextModels[0]?.id ?? '') })
                },
              },
              value.provider === '' ? h('option', { value: '' }, t('providerLabel')) : null,
              providerOptions.map((id) => h('option', { key: id, value: id }, id)),
            ),
          ),
          h(
            'label',
            { className: 'pvm-selectWrap' },
            h('span', { className: 'pvm-srOnly' }, `${labelPrefix} ${t('modelLabel')}`),
            h(
              'select',
              {
                className: 'pvm-select',
                value: value.model,
                title: value.model,
                disabled: !writable || busy || modelOptions.length === 0,
                onChange: (event) => onChange({ provider: value.provider, model: event.target.value }),
              },
              value.model === '' ? h('option', { value: '' }, t('modelLabel')) : null,
              modelOptions.map((id) => h('option', { key: id, value: id }, modelName(id) === id ? id : `${modelName(id)} · ${id}`)),
            ),
          ),
        )
      }

      /** 一个时段行：时间区间 + 该区间的模型 + 删除。 */
      const windowRow = (row, index) => h(
        'div',
        { className: 'pvm-field', key: `window-${index}` },
        h(
          'div',
          { className: 'pvm-fieldHead' },
          h('span', null, t('windowLabel', { index: index + 1 })),
          h(
            'button',
            {
              type: 'button',
              className: 'pvm-linkButton',
              disabled: !writable || busy,
              onClick: () => removeWindow(index),
            },
            t('remove'),
          ),
        ),
        h(
          'div',
          { className: 'pvm-inputs' },
          clockSelect(row.start, (start) => setWindow(index, { start }), `${t('windowLabel', { index: index + 1 })} ${t('startLabel')}`),
          clockSelect(row.end, (end) => setWindow(index, { end }), `${t('windowLabel', { index: index + 1 })} ${t('endLabel')}`),
        ),
        routeSelects(
          { provider: row.provider, model: row.model },
          (next) => setWindow(index, next),
          t('windowLabel', { index: index + 1 }),
        ),
      )

      return h(
        'div',
        { className: 'pvm-section' },
        // 独立的设置页（齿轮浮层）自带标题与说明；并入合并页时标题和开关
        // 由板块头负责，这里从简介开始画。
        compact || embedded ? null : h('h2', { className: 'pvm-heading' }, t('title')),
        compact ? null : h('p', { className: 'pvm-intro' }, t('description')),

        // 功能开关：关掉后宿主空转，界面上的开关与会话覆盖都随之失效。
        // 合并页把开关放在板块头（收起时也够得着），这里就不重复画了。
        embedded ? null : h(
          'div',
          { className: 'pvm-row' },
          h(
            'div',
            { className: 'pvm-rowText' },
            h('div', { className: 'pvm-rowTitle' }, t('featureLabel')),
            h('div', { className: 'pvm-rowHint' }, t('featureHint')),
          ),
          h(CapsuleSwitch, {
            on: state.enabled,
            disabled: !writable || busy,
            label: state.enabled ? t('featureOn') : t('featureOff'),
            ariaLabel: t('featureLabel'),
            onClick: () => run(() => setFeatureEnabled(!state.enabled), t('notConfigurable')),
          }),
        ),

        // 说明性行：开关是按会话的，这里没有「全局默认」。
        h(
          'div',
          { className: 'pvm-row' },
          h(
            'div',
            { className: 'pvm-rowText' },
            h('div', { className: 'pvm-rowTitle' }, t('defaultState')),
            h('div', { className: 'pvm-rowHint' }, t('defaultStateHint')),
          ),
          h(
            'span',
            { className: 'pvm-badge' },
            `${t('statesCount', { count: enabledCount })} · ${state.lastToggle?.on ? t('nextSessionOn') : t('nextSessionOff')}`,
          ),
        ),

        // 此刻生效的路由。
        h(
          'div',
          { className: 'pvm-row' },
          h(
            'div',
            { className: 'pvm-rowText' },
            h('div', { className: 'pvm-rowTitle' }, t('currentPeriod')),
            h('div', { className: 'pvm-value' }, routeText(hit === undefined ? state.offPeakRoute : hit.route)),
          ),
          h(
            'span',
            { className: 'pvm-badge' },
            hit === undefined ? t('chipOutside') : `${formatClock(hit.start)}-${formatClock(hit.end)}`,
          ),
        ),

        // 时段表。
        h('div', { className: 'pvm-fieldHead' }, t('windowsLabel')),
        h('div', { className: 'pvm-rowHint' }, t('windowsHint')),
        ...draft.windows.map(windowRow),
        h(
          'div',
          { className: 'pvm-actions' },
          h(
            'button',
            { type: 'button', className: 'pvm-button', disabled: !writable || busy, onClick: addWindow },
            t('addWindow'),
          ),
        ),

        // 窗口外路由。
        h(
          'div',
          { className: 'pvm-field' },
          h('div', { className: 'pvm-fieldHead' }, t('offPeakRoute')),
          h('div', { className: 'pvm-rowHint' }, t('offPeakHint')),
          routeSelects(draft.off, setOffRoute, t('offPeakRoute')),
        ),

        // 时区。
        h(
          'div',
          { className: 'pvm-field' },
          h('div', { className: 'pvm-fieldHead' }, t('timeZoneLabel')),
          h('div', { className: 'pvm-rowHint' }, t('timeZoneHint')),
          h(
            'label',
            { className: 'pvm-selectWrap' },
            h('span', { className: 'pvm-srOnly' }, t('timeZoneLabel')),
            h(
              'select',
              {
                className: 'pvm-select',
                value: draft.timeZone,
                disabled: !writable,
                onChange: (event) => setTimeZone(event.target.value),
              },
              (TIME_ZONE_OPTIONS.includes(draft.timeZone) ? TIME_ZONE_OPTIONS : [draft.timeZone, ...TIME_ZONE_OPTIONS])
                .filter((zone) => typeof zone === 'string' && zone !== '')
                .map((zone) => h('option', { key: zone, value: zone }, zone)),
            ),
          ),
        ),

        // 没有保存按钮：改动即写入，这里只留校验错误与一闪而过的「已保存」。
        error === null && !saved ? null : h(
          'div',
          { className: 'pvm-actions' },
          error === null ? null : h('p', { className: 'pvm-error', role: 'alert' }, error),
          saved && error === null ? h('p', { className: 'pvm-ok' }, t('saved')) : null,
        ),

        // 覆盖清理。
        h(
          'div',
          { className: 'pvm-row' },
          h(
            'div',
            { className: 'pvm-rowText' },
            h('div', { className: 'pvm-rowTitle' }, t('overridesLabel')),
            h('div', { className: 'pvm-rowHint' }, overrides === 0 ? t('overridesNone') : t('overridesCount', { count: overrides })),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'pvm-button',
              disabled: busy || !writable || overrides === 0,
              onClick: () => run(() => clearSessions(), t('notConfigurable')),
            },
            t('overridesClear'),
          ),
        ),
        writable ? null : h('p', { className: 'pvm-rowHint' }, t('notConfigurable')),
      )
    }


    const CANDIDATES_NS = 'oh-my-dsh.candidates'
    const candidatesZh = {
      'hint.acceptFirst': '采纳这条候选',
      'hint.dismiss': '关闭本次候选',
      'hint.group': '提示词候选',
      'hint.failed': '请求失败：{error}',
      'hint.empty': '本轮未生成：{reason}',
      'settings.title': '输入框候选',
      'settings.enabled': '功能开关',
      'settings.enabledHint': '关掉后不再生成候选，输入框上方的这一行也不会出现。',
      'settings.on': '已开启',
      'settings.off': '已关闭',
      'settings.intro': '每回合结束后，用这个会话自己的模型读最近几条消息，生成几条下一条提示词候选，停在输入框上方；按 Tab 采纳第一条。',
      'settings.maxSuggestions': '最多生成几条建议',
      'settings.maxSuggestionsHint': '模型可以少给，但不会超过这个数。',
      'settings.maxSuggestionsUnit': '{count} 条',
      'settings.historyMessages': '送给模型的最近消息条数',
      'settings.historyMessagesHint': '用户消息与助手消息各算一条；最近的用户消息总会带上。',
      'settings.saved': '已保存',
      'settings.saveFailed': '保存失败：{error}',
      'settings.invalidNumber': '请输入 1 到 40 之间的整数。',
      'settings.notWritable': '当前配置不可写：宿主没有提供可编辑的配置层。',
      'settings.unavailable': '宿主还没有提供这份配置，稍后再打开这一页。',
    }
    const candidatesEn = {
      'hint.acceptFirst': 'Accept this candidate',
      'hint.dismiss': 'Dismiss these candidates',
      'hint.group': 'Prompt candidates',
      'hint.failed': 'Request failed: {error}',
      'hint.empty': 'No suggestions this turn: {reason}',
      'settings.title': 'Prompt candidates',
      'settings.enabled': 'Feature switch',
      'settings.enabledHint': 'When off, no candidates are generated and the row above the composer stays hidden.',
      'settings.on': 'On',
      'settings.off': 'Off',
      'settings.intro': 'After each turn, the conversation model reads the latest messages and proposes a few next prompts above the composer. Press Tab to accept the first one.',
      'settings.maxSuggestions': 'Maximum suggestions',
      'settings.maxSuggestionsHint': 'The model may return fewer, never more.',
      'settings.maxSuggestionsUnit': '{count}',
      'settings.historyMessages': 'Recent messages read by the model',
      'settings.historyMessagesHint': 'User and assistant messages each count; the newest user message is always included.',
      'settings.saved': 'Saved',
      'settings.saveFailed': 'Could not save: {error}',
      'settings.invalidNumber': 'Enter a whole number from 1 to 40.',
      'settings.notWritable': 'Configuration is read-only: the host exposes no editable layer.',
      'settings.unavailable': 'The host does not serve this configuration yet; reopen this page later.',
    }

    // 与「目标」横条同一套视觉：菜单底色 + 面板阴影 + 36px 圆角条，停靠在输入框上方。
    const SURFACE_CSS = `
.dpc-dock{box-sizing:border-box;width:calc(100% - var(--dsh-composer-side-clearance) * 2 - var(--dsh-composer-dock-inset) * 4);margin:0 auto}
.dpc-bar{isolation:isolate;box-sizing:border-box;width:100%;max-width:calc(var(--dsh-composer-card-max-width) - var(--dsh-composer-dock-inset) * 4);
  height:36px;border-radius:var(--dsw-radius-md);box-shadow:var(--dsw-elevation-panel);
  align-items:center;gap:8px;margin:0 auto;padding:4px 5px 4px 10px;display:flex;position:relative}
.dpc-bar:before{z-index:-1;border-radius:inherit;background:var(--dsw-specific-menu);
  backdrop-filter:var(--dsw-menu-backdrop-filter);content:"";pointer-events:none;position:absolute;inset:0}
.dpc-key{flex:none;display:inline-flex;align-items:center;height:20px;padding:0 6px;border-radius:6px;
  border:.5px solid var(--dsw-alias-border-l3);color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:18px}
.dpc-scroll{min-width:0;flex:1;display:flex;align-items:center;gap:2px;overflow-x:auto;overflow-y:hidden;
  white-space:nowrap;scrollbar-width:none;overscroll-behavior-x:contain}
.dpc-scroll::-webkit-scrollbar{display:none}
.dpc-chip{flex:none;white-space:nowrap;
  border:0;border-radius:6px;background:0 0;padding:3px 8px;
  color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;line-height:20px;cursor:pointer}
.dpc-chip:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dpc-chip:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
.dpc-chip[data-first]{color:var(--dsw-alias-label-primary);font-weight:500}
.dpc-close{flex:none;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;
  padding:0;border:0;border-radius:999px;background:0 0;color:var(--dsw-alias-label-tertiary);cursor:pointer}
.dpc-close:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}
.dpc-close:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
.dpc-note{min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
  color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:20px}
/* 设置页：与官方设置页同一套排版（标题、说明、分隔行、右侧控件）。 */
.omd-set{box-sizing:border-box;max-width:720px;display:flex;flex-direction:column;gap:12px;
  color:var(--dsw-alias-label-primary)}
.omd-setIntro{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-tertiary)}
/* 合并后的 OhMyDSH 设置页：一个标题 + 每个功能一个可折叠板块。 */
.omd-page{container-type:inline-size;overflow-wrap:anywhere;box-sizing:border-box;width:100%;min-width:0;max-width:720px;display:flex;flex-direction:column;gap:14px;
  color:var(--dsw-alias-label-primary)}
.omd-pageTitle{margin:0;font-size:18px;font-weight:600;line-height:26px}
.omd-pageIntro{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-tertiary)}
.omd-block{box-sizing:border-box;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg);
  background:var(--dsw-alias-bg-layer-1);overflow:hidden}
.omd-blockHead{display:flex;align-items:center;gap:16px;padding:12px 16px}
.omd-blockText{display:flex;flex-direction:column;flex:1;gap:3px;min-width:0}
.omd-blockTitle{font-size:14px;font-weight:600;line-height:22px}
.omd-blockHint{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.omd-blockError{font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary)}
/* 关掉的功能只留板块头（开关还在），正文用 grid 行高折叠，展开/收起都有过渡。 */
.omd-blockBody{display:grid;grid-template-columns:minmax(0,1fr);grid-template-rows:1fr;transition:grid-template-rows .2s ease}
.omd-block[data-open="false"] .omd-blockBody{grid-template-rows:0fr}
.omd-blockClip{min-height:0;overflow:hidden}
.omd-blockContent{padding:0 16px 14px}
.omd-blockContent .omd-setRow:last-child,.omd-blockContent .pvm-row:last-child{border-bottom:0}
@media (prefers-reduced-motion:reduce){.omd-blockBody{transition:none}}
.omd-setRow{display:flex;align-items:center;gap:16px;padding:14px 0;
  border-bottom:.5px solid var(--dsw-alias-border-l2)}
.omd-setText{display:flex;flex-direction:column;flex:1;gap:3px;min-width:0}
.omd-setTitle{font-size:14px;line-height:22px}
.omd-setHint{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.omd-selectWrap{position:relative;display:block;flex:none}
.omd-select{box-sizing:border-box;min-width:88px;height:32px;padding:0 26px 0 10px;font:inherit;font-size:13px;
  line-height:20px;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);
  border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md);appearance:none;cursor:pointer}
.omd-selectWrap:after{content:"";position:absolute;right:10px;top:50%;width:6px;height:6px;margin-top:-4px;
  border-right:1.2px solid var(--dsw-alias-label-caption);border-bottom:1.2px solid var(--dsw-alias-label-caption);
  transform:rotate(45deg);pointer-events:none}
.omd-number{box-sizing:border-box;flex:none;width:96px;height:32px;padding:0 10px;font:inherit;font-size:13px;
  line-height:20px;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);
  border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md)}
.omd-select:focus,.omd-number:focus{border-color:var(--dsw-alias-state-business-primary);outline:none}
.omd-select:disabled,.omd-number:disabled{opacity:.55;cursor:default}
.omd-setMsg{margin:0;font-size:12px;line-height:18px}
.omd-setSaved{color:var(--dsw-alias-state-success-primary)}
.omd-setError{color:var(--dsw-alias-state-error-primary)}
.omd-setNote{color:var(--dsw-alias-label-tertiary)}
/* 功能开关（.omd-switch）是插件级共用控件，样式在模块顶层的 CSS 里，板块开关与峰谷开关同一份。 */
.omd-srOnly{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
/* 工作区目录：每个工作区一行，展开后在行内填新目录，确认前不写任何东西。 */
.omd-ws{display:flex;flex-direction:column;gap:12px}
.omd-wsList{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:8px}
.omd-wsRow{border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1);overflow:hidden}
.omd-wsRow[data-open="true"]{border-color:var(--dsw-alias-border-l4)}
.omd-wsHead{display:flex;align-items:center;gap:12px;padding:10px 12px}
.omd-wsText{display:flex;flex-direction:column;flex:1;gap:2px;min-width:0}
.omd-wsTitle{font-size:13px;font-weight:600;line-height:20px}
.omd-wsPath{display:block;font-family:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:12px;
  line-height:18px;color:var(--dsw-alias-label-secondary);white-space:normal;overflow-wrap:anywhere}
.omd-wsMeta{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.omd-wsForm{display:flex;flex-direction:column;gap:8px;padding:10px 12px 12px;border-top:.5px solid var(--dsw-alias-border-l2)}
.omd-wsLabel{font-size:12px;font-weight:500;line-height:18px;color:var(--dsw-alias-label-secondary)}
.omd-wsField{display:flex;align-items:center;gap:8px}
.omd-wsInput{flex:1;width:auto;min-width:0;height:30px}
.omd-wsFormActions{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px}
.omd-btn{box-sizing:border-box;min-height:30px;max-width:100%;padding:0 12px;font:inherit;font-size:12px;line-height:18px;
  border-radius:var(--dsw-radius-sm,6px);border:.5px solid var(--dsw-alias-border-l4);
  background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);cursor:pointer;overflow-wrap:anywhere}
.omd-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.omd-btn:disabled{opacity:.5;cursor:default}
.omd-btn:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
.omd-btnPrimary{border-color:transparent;background:var(--dsw-alias-state-business-primary);color:#fff}
.omd-btnPrimary:hover:not(:disabled){background:var(--dsw-alias-state-business-primary);filter:brightness(1.06)}
.omd-wsResult{display:flex;flex-direction:column;gap:4px;padding:10px 12px;border-radius:var(--dsw-radius-md);
  border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1)}
.omd-wsResultTitle{font-size:13px;font-weight:500;line-height:20px}
.omd-wsResultTitle code{font-family:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);
  font-size:12px;color:var(--dsw-alias-label-secondary);word-break:break-all}
.omd-wsResultLine{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);word-break:break-all}
.omd-wsWarn{color:var(--dsw-alias-state-warning-primary,var(--dsw-alias-label-secondary))}
.omd-wsResultActions{display:flex;justify-content:flex-end;margin-top:2px}
/*
 * 拖动引用：拖动期间贴在输入框上沿的一行提示。
 *
 * 只在落点范围内出现，所以不需要背景板；用与宿主输入框下方同一套宽度公式对齐
 * 卡片边缘，松手前的一瞬间它不会跳位置。
 */
.omd-drop{box-sizing:border-box;display:flex;align-items:center;gap:6px;margin:0 auto;
  width:calc(100% - var(--dsh-composer-side-clearance,0px) * 2 - var(--dsh-composer-dock-inset,0px) * 4);
  max-width:calc(var(--dsh-composer-card-max-width,720px) - var(--dsh-composer-dock-inset,0px) * 4);
  min-width:0;padding:2px 4px;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;
  animation:omd-dropIn .12s ease-out}
.omd-drop[data-level="ok"]{color:var(--dsw-alias-label-secondary)}
.omd-drop[data-level="error"]{color:var(--dsw-alias-state-error-primary)}
.omd-dropIcon{flex:none;opacity:.9}
.omd-dropText{min-width:0;overflow-wrap:anywhere}
@container (max-width:440px){
  .pvm-row,.omd-wsHead,.omd-setRow{flex-direction:column;align-items:stretch;gap:8px}
  .pvm-rowText,.omd-wsText,.omd-setText{flex:auto}
  .pvm-row>:last-child,.omd-wsHead>.omd-btn,.omd-setRow>:last-child{align-self:flex-start}
  .pvm-route{grid-template-columns:minmax(0,1fr)}
  .omd-wsField{flex-direction:column;align-items:stretch}
  .omd-wsInput{flex:none;width:100%}
  .omd-wsField>.omd-btn{align-self:flex-end}
  .omd-blockHead{gap:8px}
}
@container (max-width:250px){.pvm-inputs{grid-template-columns:minmax(0,1fr)}}
@keyframes omd-dropIn{from{opacity:0;transform:translateY(2px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){.omd-drop{animation:none}}`

    // 菜单弹窗、拖动提示都能单独出现，不能依赖候选条或设置页顺带加载样式。
    installStyles(CSS + SURFACE_CSS)

    function CloseIcon() {
      return h('svg', { viewBox: '0 0 16 16', width: 12, height: 12, 'aria-hidden': true },
        h('path', { d: 'M4 4l8 8M12 4l-8 8', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', fill: 'none' }))
    }

    /**
     * 这些原因都是正常情况（回合没结束、模型这轮没给东西等），不打扰用户；
     * 其余原因属于真出问题，值得在输入框上方说一句。
     */
    const QUIET_REASONS = new Set([
      'disabled',
      'session-inactive',
      'aborted',
      'not-at-turn-end',
      'no-assistant-text',
      'no-request-header',
      'no-user-message',
      'no-candidates',
    ])

    /** 只有裸 Tab 才算采纳手势：带修饰键、输入法组合中或长按重复都放行。 */
    function isPlainTab(gesture) {
      return gesture.code === 'Tab' && !gesture.shift && !gesture.control && !gesture.alt && !gesture.meta
        && !gesture.composing && !gesture.repeat
    }

    function registerCandidates(ctx) {
      ctx.effect(() => ctx.locale.register(CANDIDATES_NS, { zh: candidatesZh, en: candidatesEn }), 'oh-my-dsh: candidates dictionaries')
      // 槽位一般会注入 `t`；万一没有，退回自己绑定的同一个命名空间。
      const fallback = ctx.locale.bind(CANDIDATES_NS)

      // 槽位可能原地切换会话，不能把上个会话的候选、错误或 Tab 操作交给新的输入框。
      function CandidateRow(props) {
        return h(SessionCandidates, { ...props, key: props.sessionId })
      }

      function SessionCandidates(props) {
        const { sessionId, useSession, useInput, inputActions, configForm, t } = props
        const enabled = useSectionEnabled(configForm, 'candidates')
        const running = useSession(session => session?.running === true)
        const draftEmpty = useInput(input => (input?.draft ?? '') === '' && (input?.attachmentIds?.length ?? 0) === 0)
        const editable = useInput(input => input?.phase !== 'submitting' && input?.phase !== 'adjudicating')
        const tr = typeof t === 'function' ? t : fallback
        const [items, setItems] = React.useState(null)
        const [problem, setProblem] = React.useState(null)
        const root = React.useRef(null)
        const scroller = React.useRef(null)

        // 回合结束（running 由真变假）或刚打开会话时，向 Host 要一次候选。
        React.useEffect(() => {
          // 会话不在屏幕上时也可能完成新回合。只有 Host 知道日志序号，候选由它去重。
          if (!enabled || running || !sessionId) {
            setItems(null)
            setProblem(null)
            return
          }
          const controller = new AbortController()
          Promise.resolve().then(() => {
            if (!controller.signal.aborted) return ctx.remote.ohMyDsh.candidates({ sessionId }, controller.signal)
          }).then(result => {
            if (controller.signal.aborted) return
            if (!result.ok) {
              console.warn('[oh-my-dsh] request failed', result.error)
              setProblem(format(tr('hint.failed'), { error: result.error?.message ?? String(result.error) }))
              return
            }
            if (result.value.suggestions.length === 0) {
              if (QUIET_REASONS.has(result.value.reason)) {
                console.debug('[oh-my-dsh] suppressed:', result.value.reason)
                return
              }
              setProblem(format(tr('hint.empty'), { reason: result.value.reason }))
              return
            }
            setItems(result.value.suggestions)
          }).catch(error => {
            if (!controller.signal.aborted) {
              console.warn('[oh-my-dsh] request failed', error)
              setProblem(format(tr('hint.failed'), { error: error?.message ?? String(error) }))
            }
          })
          return () => controller.abort()
        }, [enabled, running, sessionId])

        const visible = enabled && items !== null && items.length > 0 && draftEmpty && editable && !running
        const noteVisible = enabled && !visible && problem !== null && draftEmpty && editable && !running

        /**
         * 把键盘交回输入框。
         *
         * 0.3.0 起 dock 的 `inputActions` 只剩文本与插入点，焦点动作搬到了
         * `conversation.input.for(actx)` 的输入门面上；点过候选按钮后不还焦点，
         * 再按 Tab 就落不在输入框里，键盘采纳会失效。旧宿主的 `inputActions.focus`
         * 仍然保留作兜底。
         */
        const focusComposer = React.useCallback(() => {
          try {
            const conversation = typeof ctx.get === 'function' ? ctx.get('conversation') : undefined
            const actx = typeof ctx.sessions?.scope === 'function' ? ctx.sessions.scope(sessionId) : undefined
            if (actx !== undefined && typeof conversation?.input?.for === 'function') {
              conversation.input.for(actx).focus()
              return
            }
          } catch {
            // 输入门面不可用（精简 profile）：退回 dock 的旧动作面。
          }
          inputActions.focus?.()
        }, [sessionId, inputActions])

        const accept = React.useCallback(index => {
          const text = items?.[index]
          if (text === undefined) return false
          const span = inputActions.captureInsertion?.()
          const inserted = inputActions.insertText(text, span)
          // 宿主会拒绝过期的插入点，不能用 setDraft 覆盖刚输入的新内容。
          if (!inserted) return false
          setItems(null)
          setProblem(null)
          return true
        }, [items, inputActions])

        const dismiss = React.useCallback(() => {
          setItems(null)
          setProblem(null)
          focusComposer()
        }, [focusComposer])

        // 只有候选可见时才占用输入框里的 Tab；其余 Tab 用法保持原生。
        React.useEffect(() => {
          if (!visible) return
          return ctx.shortcuts.observeFixedInput(input => {
            if (input.type !== 'keydown' || input.gesture.defaultPrevented || !isPlainTab(input.gesture)) return
            if (input.context.region !== 'editable' || input.context.modal !== null) return
            // 只接管当前这个 composer 座位里的 Tab；别处的编辑区不受影响。
            const seat = root.current?.closest('[data-composer-seat]')
            if (!seat || !(input.context.target instanceof Node) || !seat.contains(input.context.target)) return
            if (accept(0)) input.consume()
          })
        }, [visible, accept])

        // 候选可能很长：滚轮停在条上时转成横向滚动（React 的 onWheel 是 passive 的，只能手动挂）。
        React.useEffect(() => {
          const el = scroller.current
          if (!el) return
          const onWheel = event => {
            if (event.deltaY === 0 || el.scrollWidth <= el.clientWidth) return
            event.preventDefault()
            const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? el.clientWidth : 1
            const step = event.deltaX !== 0 ? event.deltaX * scale : Math.sign(event.deltaY) * Math.min(Math.abs(event.deltaY) * scale, 60)
            el.scrollLeft += step
          }
          el.addEventListener('wheel', onWheel, { passive: false })
          return () => el.removeEventListener('wheel', onWheel)
        }, [visible, items])

        if (!visible) {
          if (!noteVisible) return null
          return h('div', { className: 'dpc-dock', 'data-dsh-prompt-candidates': true },
            h('div', { className: 'dpc-bar' },
              h('div', { className: 'dpc-note', title: problem }, problem),
              h('button', {
                type: 'button',
                className: 'dpc-close',
                title: tr('hint.dismiss'),
                'aria-label': tr('hint.dismiss'),
                onClick: dismiss,
              }, h(CloseIcon))))
        }
        // 按钮按下时保持编辑器焦点；它们是 Tab 与关闭的指针替身。
        const keepFocus = event => event.preventDefault()
        return h('div', { ref: root, className: 'dpc-dock', 'data-dsh-prompt-candidates': true },
          h('div', { className: 'dpc-bar', role: 'group', 'aria-label': tr('hint.group') },
            h('span', { className: 'dpc-key', title: tr('hint.acceptFirst') }, 'Tab'),
            h('div', { className: 'dpc-scroll', ref: scroller },
              items.map((text, index) => h('button', {
                key: `${index}:${text}`,
                type: 'button',
                className: 'dpc-chip',
                ...(index === 0 ? { 'data-first': '' } : {}),
                title: text,
                'aria-label': index === 0 ? `${tr('hint.acceptFirst')}: ${text}` : text,
                onMouseDown: keepFocus,
                onClick: () => {
                  accept(index)
                  focusComposer()
                },
              }, text))),
            h('button', {
              type: 'button',
              className: 'dpc-close',
              title: tr('hint.dismiss'),
              'aria-label': tr('hint.dismiss'),
              onMouseDown: keepFocus,
              onClick: dismiss,
            }, h(CloseIcon))))
      }

      /**
       * 设置页只调这两项：宿主把 volatile 字段投影成一份可写表单。
       * `maxSuggestions` 与 `historyMessages` 在 Host 侧是活引用，写入后下一次生成就生效。
       */
      const DEFAULTS = { maxSuggestions: 2, historyMessages: 12 }
      const SUGGESTION_CHOICES = [1, 2, 3, 4, 5]
      const HISTORY_MIN = 1
      const HISTORY_MAX = 40

      /** 宿主按「profile 条目 id」登记配置表单；本插件的条目 id 就是包名。 */
      const configForm = () => {
        const forms = ctx.get('configForms')
        if (forms === undefined || typeof forms.get !== 'function') return undefined
        return forms.get(PACKAGE)
      }

      /** 把表单快照摊成页面直接使用的形状。 */
      const readForm = form => {
        const snapshot = form?.getSnapshot?.()
        const value = readSection(form, 'candidates')
        const pick = key => (Number.isInteger(value[key]) ? value[key] : DEFAULTS[key])
        return {
          status: snapshot?.status ?? 'missing',
          writable: snapshot?.status === 'ready' && snapshot.writable === true && typeof form?.mutate === 'function',
          maxSuggestions: pick('maxSuggestions'),
          historyMessages: pick('historyMessages'),
        }
      }

      /** 一行设置：标题、说明、右侧控件。 */
      function settingsRow(title, hint, control) {
        return h('div', { className: 'omd-setRow' },
          h('div', { className: 'omd-setText' },
            h('div', { className: 'omd-setTitle' }, title),
            h('div', { className: 'omd-setHint' }, hint)),
          control)
      }

      /**
       * 设置页：改一下就写，没有保存按钮。
       *
       * 写入成功后宿主的表单快照会回来，页面跟着刷新；失败时按错误码提示。
       */
      function CandidateSettings(props) {
        const tr = typeof props.t === 'function' ? props.t : fallback
        const form = typeof props.getForm === 'function' ? props.getForm() : undefined
        const [view, setView] = React.useState(() => readForm(form))
        const [draft, setDraft] = React.useState(() => String(view.historyMessages))
        const [saved, setSaved] = React.useState(false)
        const [error, setError] = React.useState(null)
        const [busy, setBusy] = React.useState(false)
        /** 在途写入数：>0 时不要拿旧快照覆盖用户刚输入的值。 */
        const pending = React.useRef(0)
        useSavedTimeout(saved, setSaved)

        // 配置被别处改动（含另一个窗口）时同步显示值与草稿。
        React.useEffect(() => {
          if (form === undefined || typeof form.subscribe !== 'function') return undefined
          const sync = () => {
            const next = readForm(form)
            setView(next)
            if (pending.current === 0) setDraft(String(next.historyMessages))
          }
          const off = form.subscribe(sync)
          sync()
          return off
        }, [form])

        const write = (field, value) => {
          if (form === undefined) return
          pending.current += 1
          setBusy(true)
          setError(null)
          setSaved(false)
          writeSection(form, 'candidates', { [field]: value })
            .then(accepted => {
              if (accepted === false) throw new Error(tr('settings.notWritable'))
              setSaved(true)
            })
            .catch(failure => setError(format(tr('settings.saveFailed'), { error: failure?.message ?? String(failure) })))
            .finally(() => {
              pending.current -= 1
              setBusy(false)
              setView(readForm(form))
            })
        }

        /** 条数输入框：离开焦点或回车时提交，非法值只提示、不写进配置。 */
        const commitHistory = () => {
          if (pending.current > 0) return
          const value = Number(draft)
          if (!Number.isInteger(value) || value < HISTORY_MIN || value > HISTORY_MAX) {
            setError(tr('settings.invalidNumber'))
            return
          }
          setError(null)
          if (value !== view.historyMessages) write('historyMessages', value)
        }

        const disabled = !view.writable || busy
        // 标题与功能开关由合并页的板块头负责，这里只画这一段的设置内容。
        return h('section', { className: 'omd-set', 'data-dsh-prompt-candidates-settings': true },
          h('p', { className: 'omd-setIntro' }, tr('settings.intro')),
          settingsRow(
            tr('settings.maxSuggestions'),
            tr('settings.maxSuggestionsHint'),
            h('label', { className: 'omd-selectWrap' },
              h('span', { className: 'omd-srOnly' }, tr('settings.maxSuggestions')),
              h('select', {
                className: 'omd-select',
                value: view.maxSuggestions,
                disabled,
                onChange: event => write('maxSuggestions', Number(event.target.value)),
              }, SUGGESTION_CHOICES.map(count => h(
                'option',
                { key: count, value: count },
                format(tr('settings.maxSuggestionsUnit'), { count }),
              )))),
          ),
          settingsRow(
            tr('settings.historyMessages'),
            tr('settings.historyMessagesHint'),
            h('input', {
              className: 'omd-number',
              type: 'number',
              min: HISTORY_MIN,
              max: HISTORY_MAX,
              step: 1,
              value: draft,
              disabled,
              'aria-label': tr('settings.historyMessages'),
              onChange: event => setDraft(event.target.value),
              onBlur: commitHistory,
              onKeyDown: event => {
                if (event.key !== 'Enter' || event.nativeEvent?.isComposing) return
                event.preventDefault()
                commitHistory()
              },
            }),
          ),
          view.status === 'unavailable'
            ? h('p', { className: 'omd-setMsg omd-setNote' }, tr('settings.unavailable'))
            : view.writable ? null : h('p', { className: 'omd-setMsg omd-setNote' }, tr('settings.notWritable')),
          error === null ? null : h('p', { className: 'omd-setMsg omd-setError', role: 'alert' }, error),
          saved && error === null ? h('p', { className: 'omd-setMsg omd-setSaved' }, tr('settings.saved')) : null,
        )
      }
      ctx.slots.inject(DOCK_SLOT, () => ctx.slots.register({
        name: DOCK_SLOT,
        id: 'oh-my-dsh.candidates',
        order: 30,
        locale: CANDIDATES_NS,
        inject: () => ({ configForm: configFormOf(ctx) }),
      }, CandidateRow))
      // 设置页由 registerUi 统一注册；这里只交出本功能的设置内容。
      return { t: fallback, Settings: CandidateSettings }
    }


    //#region 工作区目录：文案与设置板块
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

    /** 把拒绝原因码翻成一句人话；未知码退回宿主给的说明。 */
    function moveFailureText(tr, outcome) {
      const key = `code.${outcome.code ?? 'io'}`
      const text = tr(key)
      return text === key ? (outcome.message ?? tr('code.io')) : text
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
    function registerWorkspace(ctx) {
      ctx.effect(() => ctx.locale.register(WORKSPACE_NS, { zh: workspaceZh, en: workspaceEn }), 'oh-my-dsh: workspace dictionaries')
      const fallback = ctx.locale.bind(WORKSPACE_NS)
      /** 目录选择器由工作区界面提供；没有就只留手填。 */
      const picker = () => (typeof ctx.get === 'function' ? ctx.get('uiWorkspace') : undefined)

      function WorkspaceSettings(props) {
        const tr = typeof props.t === 'function' ? props.t : fallback
        const [view, setView] = React.useState({ status: 'loading' })
        const [editing, setEditing] = React.useState(null)
        const [draft, setDraft] = React.useState('')
        const [busy, setBusy] = React.useState(false)
        const [problem, setProblem] = React.useState(null)
        const [result, setResult] = React.useState(null)
        const alive = React.useRef(false)
        const reading = React.useRef(0)
        const picking = React.useRef(0)
        React.useEffect(() => {
          alive.current = true
          return () => {
            alive.current = false
            reading.current++
            picking.current++
          }
        }, [])

        // 宿主与浏览器端可能短暂不同步（插件先更新、DSH 还没重启）。缺方法时
        // 显示「不支持」，不要让整个设置页白屏。
        const service = ctx.remote?.ohMyDsh

        const load = React.useCallback(() => {
          if (typeof service?.workspaces !== 'function') {
            setView({ status: 'ready', available: false })
            return
          }
          setView(current => (current.status === 'ready' ? current : { status: 'loading' }))
          const request = ++reading.current
          Promise.resolve().then(() => {
            if (request === reading.current) return service.workspaces()
          }).then(outcome => {
            if (request !== reading.current) return
            if (outcome.ok === false) {
              setView({ status: 'error', message: String(outcome.error?.message ?? outcome.error) })
              return
            }
            setView({ status: 'ready', ...outcome.value })
          }).catch(error => {
            if (request === reading.current) setView({ status: 'error', message: String(error?.message ?? error) })
          })
        }, [service])

        React.useEffect(() => {
          if (props.enabled) load()
          else {
            reading.current++
            picking.current++
            setView({ status: 'loading' })
            setEditing(null)
          }
        }, [load, props.enabled])

        const start = (workspace) => {
          picking.current++
          setResult(null)
          setProblem(null)
          setDraft('')
          setEditing(workspace.id)
        }

        const pick = () => {
          const chooser = picker()
          if (typeof chooser?.pickDirectory !== 'function') return
          setProblem(null)
          const request = ++picking.current
          Promise.resolve().then(() => chooser.pickDirectory()).then(path => {
            if (request === picking.current && typeof path === 'string' && path !== '') setDraft(path)
          }, error => {
            if (request === picking.current) setProblem(format(tr('pickFailed'), { error: error?.message ?? String(error) }))
          })
        }

        const submit = () => {
          const path = draft.trim()
          if (busy || editing === null || !sectionEnabled(configFormOf(ctx), 'workspaceMove')) return
          if (path === '') {
            setProblem(tr('emptyPath'))
            return
          }
          if (typeof service?.moveWorkspace !== 'function') {
            setProblem(tr('code.unavailable'))
            return
          }
          setBusy(true)
          setProblem(null)
          picking.current++
          Promise.resolve().then(() => service.moveWorkspace({ workspaceId: editing, targetPath: path })).then(outcome => {
            if (!alive.current) return
            setBusy(false)
            if (outcome.ok === false) {
              setProblem(moveFailureText(tr, outcome.error ?? {}))
              return
            }
            const report = outcome.value ?? {}
            if (report.ok !== true || !report.toPath) {
              setProblem(moveFailureText(tr, report))
              return
            }
            setResult(report)
            setEditing(null)
            setDraft('')
            // 宿主没能重建内存索引时，列表还是旧路径，刷新只会显示过时数据。
            if (report.reindexed !== false && sectionEnabled(configFormOf(ctx), 'workspaceMove')) load()
            else setView(current => current.status !== 'ready' ? current : {
              ...current,
              workspaces: current.workspaces.map(row => row.id === editing ? { ...row, path: report.toPath } : row),
            })
          }).catch(error => {
            if (!alive.current) return
            setBusy(false)
            setProblem(format(tr('code.io'), { message: error?.message ?? String(error) }))
          })
        }

        const rows = view.status === 'ready' && Array.isArray(view.workspaces) ? view.workspaces : []

        return h('div', { className: 'omd-ws' },
          h('p', { className: 'omd-setIntro' }, tr('intro')),
          view.status === 'loading' ? h('p', { className: 'omd-setMsg omd-setNote' }, tr('loading')) : null,
          view.status === 'error'
            ? h('div', { className: 'omd-wsError' },
              h('p', { className: 'omd-setMsg omd-setError', role: 'alert' }, format(tr('loadFailed'), { error: view.message })),
              h('button', { className: 'omd-btn', type: 'button', onClick: load }, tr('refresh')))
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
              h('button', { className: 'omd-btn', type: 'button', onClick: () => { setResult(null); load() } }, tr('refresh')))),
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
                h('div', { className: 'omd-wsHead' },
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
                    onClick: () => (open ? setEditing(null) : start(workspace)),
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
                      onChange: event => { picking.current++; setDraft(event.target.value) },
                      onKeyDown: event => {
                        if (event.nativeEvent?.isComposing) return
                        if (event.key === 'Enter') { event.preventDefault(); submit() }
                        if (event.key === 'Escape') setEditing(null)
                      },
                    }),
                    typeof picker()?.pickDirectory === 'function'
                      ? h('button', { className: 'omd-btn', type: 'button', disabled: busy, onClick: pick }, tr('browse'))
                      : null),
                  h('p', { className: 'omd-setHint' }, tr('formHint')),
                  problem === null ? null : h('p', { className: 'omd-setMsg omd-setError', role: 'alert' }, problem),
                  h('div', { className: 'omd-wsFormActions' },
                    h('button', { className: 'omd-btn', type: 'button', disabled: busy, onClick: () => setEditing(null) }, tr('cancel')),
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
    //#endregion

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
    /**
     * 一条消息最多带几条会话引用。
     *
     * 取值与宿主 `maxReferences` 的默认值（同时也是上限）一致。超出的引用会让
     * `agent/pre-step` 在用户消息之后直接终止整个回合，所以在插入时就挡住。
     */
    const MAX_SESSION_REFERENCES = 3
    /** 输入框卡片：只在这个盒子（以及它所在的座位）里接受落点。 */
    const COMPOSER_CARD = '[data-composer-card]'
    /** 输入框座位：卡片周围的 dock 也算输入框的地盘，松手落在提示条上同样有效。 */
    const COMPOSER_SEAT = '[data-composer-seat]'
    /** 会话正文根节点：靠它判断落点属于哪个会话，避免插到别的会话里。 */
    const CONVERSATION_ROOT = '[data-conversation-session]'
    /** 侧栏行的身份：`session:<id>` 或 `workspace:<id>`。 */
    const ROW_KEY = /^(session|workspace):(.+)$/u
    /** 宿主侧栏会话行自 0.3.0 起的专属拖动 MIME（不可排序的会话行只写它）。 */
    const SESSION_DRAG_TYPE = 'application/x-dsh-session'
    /** 正在拖动的行：dock 可能因为切会话重建，载荷不能只活在组件里。 */
    const rowDrag = { current: null }

    /** UTF-8 文本转 base64url（不带填充）。 */
    function toBase64Url(text) {
      const bytes = new TextEncoder().encode(text)
      let binary = ''
      for (const byte of bytes) binary += String.fromCharCode(byte)
      return btoa(binary).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '')
    }

    /** base64url 还原成 UTF-8 文本；解不开时返回 undefined。 */
    function fromBase64Url(text) {
      try {
        const padded = text.replace(/-/gu, '+').replace(/_/gu, '/') + '='.repeat((4 - (text.length % 4)) % 4)
        const binary = atob(padded)
        const bytes = new Uint8Array(binary.length)
        for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
        return new TextDecoder().decode(bytes)
      } catch {
        return undefined
      }
    }

    /**
     * 会话引用的模型侧文本。
     *
     * 语法由 `dsh-session-reference` 定义：`@[标签](dsh-session:base64url(JSON.stringify(id)))`，
     * 标签里的 `\` 与 `]` 要转义。宿主解码后会重新编码并逐字节比对，所以这里不能
     * 自己发明变体；测试里钉了一组固定向量来守住这一点。
     * @param label 芯片上显示的标题，同时作为模型看到的链接文字。
     * @param sessionId 会话 id。
     */
    function sessionReferenceMention(label, sessionId) {
      const escaped = String(label).replace(/[\\\]]/gu, '\\$&')
      return `@[${escaped}](dsh-session:${toBase64Url(JSON.stringify(String(sessionId)))})`
    }

    /**
     * 从会话引用文本里取回会话 id。
     * @param ref 引用文本。
     * @returns 会话 id；不是会话引用时返回 undefined。
     */
    function sessionIdOfReference(ref) {
      const matched = /^@\[(?:\\.|[^\\\]])*\]\(dsh-session:([A-Za-z0-9_-]+)\)$/u.exec(String(ref))
      if (matched === null) return undefined
      const json = fromBase64Url(matched[1])
      if (json === undefined) return undefined
      try {
        const id = JSON.parse(json)
        return typeof id === 'string' ? id : undefined
      } catch {
        return undefined
      }
    }

    /**
     * 目录引用的模型侧文本。
     *
     * 规则与 `dsh-file-reference` 的 `formatFileMention` 一致：结尾的斜杠表示目录，
     * 路径里有空白就用引号包起来。唯一的区别是目录这里把引号闭上，因为宿主那条
     * 「还在输入」的未闭合引号不是一条能用的引用。路径里有控制字符或引号时无法
     * 表达，返回 undefined。
     * @param path 绝对路径。
     */
    function folderReferenceMention(path) {
      const normalized = String(path).endsWith('/') ? String(path) : `${path}/`
      if (/[\u0000-\u001f\u007f-\u009f"]/u.test(normalized)) return undefined
      return /\s/u.test(normalized) ? `@"${normalized}"` : `@${normalized}`
    }

    /**
     * 工作区引用的模型侧文本。
     *
     * 先给一条目录引用（模型按文件引用的规则去读这个目录），再补一句名字与 ID：
     * 名字可能与目录名不同，而插件的宿主工具都按工作区 ID 定位。
     * @param title 工作区名字。
     * @param path 工作区目录。
     * @param workspaceId 工作区 id。
     */
    function workspaceReferenceText(title, path, workspaceId) {
      const mention = folderReferenceMention(path)
      return `${mention ?? path} (workspace: ${title}, workspaceId: ${workspaceId})`
    }

    /** 压成一行：标题里的换行会破坏引用文本与提示条。 */
    function oneLine(value) {
      return String(value ?? '').replace(/\s+/gu, ' ').trim()
    }

    /** 路径最后一段，用作取不到名字时的兜底。 */
    function baseName(path) {
      const parts = String(path).split('/').filter(part => part !== '')
      return parts.at(-1) ?? ''
    }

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
    function registerDragReference(ctx) {
      ctx.effect(() => ctx.locale.register(DRAG_REFERENCE_NS, { zh: dragReferenceZh, en: dragReferenceEn }), 'oh-my-dsh: drag reference dictionaries')
      // 槽位一般会注入 `t`；万一没有，退回自己绑定的同一个命名空间。
      const fallback = ctx.locale.bind(DRAG_REFERENCE_NS)

      /**
       * DSH 的 `@` 引用源（`reference`）在不在。
       *
       * 芯片的模型侧文本由它序列化：源缺席时插进去的芯片会让整条消息发不出去
       * （宿主在提交时找不到序列化器），所以我们干脆不提供落点，与 `@` 菜单在
       * 同一套能力上失效。
       */
      const referenceReady = () => {
        try {
          return typeof ctx.remote?.fileReferences?.list === 'function'
            && typeof ctx.remote?.sessionReferenceResolver?.candidates === 'function'
        } catch {
          return false
        }
      }

      /**
       * 当前会话的输入门面。
       *
       * 芯片只有这一条插入路径：`insertReference` 在 `SessionInput` 上，而 dock 拿到的
       * `inputActions` 只有纯文本。拿不到门面时退化成纯文本插入，而不是把芯片塞进去。
       * @param sessionId 当前会话 id。
       */
      const inputOf = (sessionId) => {
        const conversation = typeof ctx.get === 'function' ? ctx.get('conversation') : undefined
        const actx = typeof ctx.sessions?.scope === 'function' ? ctx.sessions.scope(sessionId) : undefined
        if (actx === undefined || typeof conversation?.input?.for !== 'function') return undefined
        try {
          return conversation.input.for(actx)
        } catch {
          return undefined
        }
      }

      /**
       * 一行会话的引用载荷。
       * @param sessionId 会话 id。
       * @returns 载荷；会话已经不在列表里（刚归档、刚删）时返回 undefined。
       */
      const sessionPayload = (sessionId) => {
        const summary = ctx.sessions?.list?.getSnapshot?.()?.byId?.[sessionId]
        if (summary === undefined || summary.blank === true) return undefined
        const title = oneLine(summary.displayTitle) || oneLine(summary.title) || sessionId
        const mention = sessionReferenceMention(title, sessionId)
        return {
          kind: 'session',
          id: sessionId,
          title,
          label: title,
          appearance: 'session',
          ref: mention,
          clipboardText: mention,
        }
      }

      /**
       * 一行工作区的引用载荷。
       * @param workspaceId 工作区 id。
       * @returns 载荷；工作区快照里没有这一行时返回 undefined。
       */
      const workspacePayload = (workspaceId) => {
        const workspaces = typeof ctx.get === 'function' ? ctx.get('workspaces') : undefined
        const items = workspaces?.list?.getSnapshot?.()?.items
        const item = Array.isArray(items) ? items.find(entry => entry?.workspaceId === workspaceId) : undefined
        if (item === undefined || typeof item.path !== 'string' || item.path === '') return undefined
        const title = oneLine(item.title) || baseName(item.path) || workspaceId
        const mention = folderReferenceMention(item.path)
        const ref = workspaceReferenceText(title, item.path, workspaceId)
        return {
          kind: 'workspace',
          id: workspaceId,
          title,
          // 芯片按目录引用显示：名字加斜杠，跟 `@` 菜单里选目录的观感一致。
          label: `${title}/`,
          appearance: 'folder',
          ref,
          // 复制出去的是那条目录引用；名字与 ID 只进模型侧文本。
          clipboardText: mention ?? ref,
        }
      }

      /** 这一行是哪条记录的引用载荷。 */
      const payloadOfKey = (key) => {
        const matched = ROW_KEY.exec(String(key ?? ''))
        if (matched === null) return undefined
        return matched[1] === 'session' ? sessionPayload(matched[2]) : workspacePayload(matched[2])
      }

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
        const { sessionId, useInput, inputActions, configForm, t } = props
        const tr = typeof t === 'function' ? t : fallback
        const enabled = useSectionEnabled(configForm, 'dragReference')
        // 提示条：拖动期间每次 dragover 都会重算，所以只在内容真的变了才写 state。
        const [hint, setHint] = React.useState(null)
        const shown = React.useRef('')
        // 事件在文档层跑，读的必须是最新一次渲染的输入状态。
        const live = React.useRef({ phase: 'plain', referenced: '' })
        // 松手时真正要插的那一次拖动：只有最后一次 dragover 落在卡片上才算数。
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

        /**
         * 这次落点会成功吗。
         *
         * 失败原因直接写进提示条：用户不用先松手、再看出错才知道为什么插不进去。
         * `reason` 同时决定松手之后留在输入框里的那句话。
         */
        const verdictFor = (payload) => {
          if (live.current.phase !== 'plain' && live.current.phase !== 'claimed') return { ok: false, reason: 'busy' }
          if (payload.kind !== 'session') return { ok: true }
          if (payload.id === sessionId) return { ok: false, reason: 'self' }
          const ids = live.current.referenced === '' ? [] : live.current.referenced.split('\n')
          if (!ids.includes(payload.id) && ids.length >= MAX_SESSION_REFERENCES) return { ok: false, reason: 'limit' }
          return { ok: true }
        }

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
           * 从数据传输对象里读出宿主写的行标识。
           *
           * 0.3.0 的会话行同时写 `application/x-dsh-session`（专属 MIME，不可排序的
           * 会话行只有它）和 `text/plain`；工作区行仍旧只有 `text/plain` 的 id。
           * `dragover` 期间浏览器保护数据，只有 `drop` 读得到，所以这里只在落点核对
           * 这是哪一行，以及没赶上 dragstart 时补上这次拖动。
           */
          const rowKeyOfTransfer = (dataTransfer) => {
            if (dataTransfer === null || dataTransfer === undefined) return null
            const types = Array.from(dataTransfer.types ?? [])
            const mime = types.includes(SESSION_DRAG_TYPE) ? SESSION_DRAG_TYPE
              : types.includes('text/plain') ? 'text/plain' : undefined
            if (mime === undefined) return null
            let key = ''
            try {
              key = dataTransfer.getData(mime)
            } catch {
              return null
            }
            return typeof key === 'string' && key !== '' ? key : null
          }

          /**
           * 宿主给行的拖动意图：工作区行是 `move`，会话行在可排序时是 `copyMove`
           * （0.3.0 起），不可排序时是 `copy`。拖动选中的文字多半是 `copy` 或 `all`，
           * 这里不认 `copy`，以免把复制文字误当成行拖动。
           */
          const looksLikeRowDrag = (dataTransfer) => {
            if (dataTransfer === null || dataTransfer === undefined) return false
            const types = Array.from(dataTransfer.types ?? [])
            if (types.includes(SESSION_DRAG_TYPE)) return true
            if (!types.includes('text/plain')) return false
            return dataTransfer.effectAllowed === 'move' || dataTransfer.effectAllowed === 'copyMove'
          }

          /**
           * 按行标识算出这一次拖动该插入什么。
           *
           * 行节点上的 `data-row-key` 带前缀（`session:`、`workspace:`），而宿主写进
           * `text/plain` 的是不带前缀的裸 id，两种都要认。认不出来就返回 null：那是
           * 别的行（空状态、展开更多），不归这个功能管。
           */
          const dragOfKey = (key) => {
            if (typeof key !== 'string' || key === '') return null
            const matched = ROW_KEY.exec(key)
            const kind = matched === null ? 'session' : matched[1]
            if (!referenceReady()) return { kind, rowKey: key, payload: null, reason: 'capability' }
            if (matched !== null) {
              const payload = kind === 'session' ? sessionPayload(matched[2]) : workspacePayload(matched[2])
              return payload === undefined
                ? { kind, rowKey: key, payload: null, reason: 'unresolved' }
                : { kind, rowKey: key, payload }
            }
            const session = sessionPayload(key)
            if (session !== undefined) return { kind: 'session', rowKey: key, payload: session }
            const workspace = workspacePayload(key)
            if (workspace !== undefined) return { kind: 'workspace', rowKey: key, payload: workspace }
            return null
          }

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

      ctx.slots.inject(DOCK_SLOT, () => ctx.slots.register({
        name: DOCK_SLOT,
        id: 'oh-my-dsh.drag-reference',
        // 这一槽位的内存条目按 order 从小到大自上往下排，所以取一个比候选条大的
        // 值，让提示条贴在输入框卡片上沿。
        order: 50,
        locale: DRAG_REFERENCE_NS,
        inject: () => ({ configForm: configFormOf(ctx) }),
      }, DragReferenceDock))

      // 设置页由 registerUi 统一注册；这里只交出本功能的文案。
      return { t: fallback }
    }
    //#endregion

    //#region 工作区文件夹迁移
    /**
     * 把侧栏的工作区行拖到另一个工作区树上。
     *
     * DSH 自己的工作区拖动只允许同一父目录下重排。这里在捕获阶段旁听拖动：
     * 落点进入别的树时接管 dragover/drop，松手后先向 Host 拿一份迁移预览，
     * 弹窗确认后才执行。执行会移动磁盘上的项目目录，所以 Host 侧的检查
     * （目标不存在、没有 DSH 会话在跑、第三方 Harness 没在用）是硬门槛。
     */
    const WORKSPACE_TREE_NS = 'oh-my-dsh.workspace-tree'
    const workspaceTreeZh = {
      'menu.moveFolder': '移动到目标文件夹…',
      'hint.move': '松手后确认把「{title}」迁到「{target}」目录下',
      'hint.inside': '不能把「{title}」移进它自己的子目录',
      'dialog.checking': '正在检查路径和运行中的 Harness…',
      'dialog.title': '迁移「{title}」到「{target}」目录下？',
      'dialog.folderTitle': '移动「{title}」到目标文件夹',
      'dialog.folderHint': '改「文件夹名称」就是重命名；换一个父文件夹就是移动。目标路径必须尚不存在。',
      'dialog.currentPath': '当前路径',
      'dialog.parentPath': '目标父文件夹',
      'dialog.folderName': '文件夹名称',
      'dialog.parentPlaceholder': '例如 /Users/you/src',
      'dialog.folderNamePlaceholder': '例如 my-project',
      'dialog.browse': '浏览…',
      'dialog.pickFailed': '选择文件夹失败：{error}',
      'dialog.check': '检查并继续',
      'dialog.folderInvalid': '请填写目标父文件夹和单个文件夹名称，名称不能含路径分隔符或是 .、..。',
      'dialog.folderPreviewTitle': '把「{title}」移到这个目标文件夹？',
      'dialog.paths': '项目文件夹会整体移动，旧路径不再保留。',
      'dialog.targetPath': '目标完整路径',
      'dialog.warning': '旧会话记录会保留在备份目录。迁移失败时会尝试回滚。',
      'dialog.harnesses': '将同步的 Harness',
      'dialog.close': '关闭',
      'dialog.cancel': '取消',
      'dialog.confirm': '迁移到这个目录',
      'dialog.moving': '正在迁移…',
      'dialog.recheck': '重新检测',
      'dialog.runningTitle': '有第三方 Harness 正在使用这个工作区',
      'dialog.runningLine': '{name}（PID {pid}）',
      'dialog.runningHint': '请先关闭它们，再重新检测；迁移期间不要有进程在旧目录里读写。',
      'dialog.unchecked': '无法确认第三方 Harness 是否在运行（{reason}）。请自行确认 Codex 与 Claude Code 已关闭。',
      'dialog.failedTitle': '无法迁移',
      'dialog.successTitle': '已迁移到新目录',
      'dialog.successMoved': '已迁移 {n} 条 DSH 会话记录。',
      'dialog.successBackup': '备份目录：',
      'dialog.successRestart': '重启 DSH 后工作区树与历史索引会按新路径重建。',
      'dialog.successResident': '有 {n} 个 DSH 会话已加载但当时空闲（例如被定时任务唤醒过）。它们的写句柄还指着旧目录，重启 DSH 之前在这些会话里发消息会写不进日志。',
      'dialog.successHarness': 'Codex 与 Claude Code 重新打开后会按新路径读取记录。',
      'dialog.skipped': '另有 {n} 条会话因为目标目录已有同 id 记录没有迁移，原记录在备份里。',
      'dialog.done': '完成',
      'dialog.detail': '将更新 {n} 个工作区、{sessions} 条会话（含子工作区与更深的项目目录）。',
      'harness.dsh': 'DSH',
      'harness.codex': 'Codex',
      'harness.claude-code': 'Claude Code',
      'harness.none': '没有发现需要同步的路径设置',
      'count.sessions': '{n} 条会话',
      'count.settings': '{n} 项设置',
      'count.files': '{n} 个文件',
      'count.directories': '{n} 个目录',
      'count.skip': '未发现记录',
      'code.disabled': '工作区文件夹迁移已在设置里关闭。',
      'code.unavailable': '当前部署无法迁移工作区文件夹。',
      'code.unknown-workspace': '找不到这个工作区，可能已经被删除。',
      'code.invalid-request': '缺少工作区参数。',
      'code.invalid-source': '不能迁移这个源目录。',
      'code.source-missing': '源项目目录已经不存在。',
      'code.target-missing': '目标父目录或目标目录不存在。',
      'code.target-relative': '目标文件夹必须是绝对路径。',
      'code.invalid-target': '目标文件夹不是有效的目录名。',
      'code.target-not-directory': '目标路径不是目录。',
      'code.target-same': '目标路径就是当前目录，或这个工作区已经位于目标工作区树中。',
      'code.target-inside-source': '不能把工作区移进它自己的子目录。',
      'code.target-exists': '目标路径已经存在，请换一个文件夹名称或先移走它。',
      'code.target-owned': '新路径已经属于另一个工作区。',
      'code.target-cross-device': '项目目录与目标不在同一个文件系统，请先把目录放到目标所在磁盘再迁移。',
      'code.live-sessions': '这个工作区树里还有 DSH 会话正在跑（或刚被唤醒还没结束），等它们结束再迁移。',
      'code.harness-running': '检测到第三方 Harness 正在使用这个工作区，请先关闭。',
      'code.harness-conflict': '目标路径在第三方 Harness 中已有记录：{message}',
      'code.io': '迁移失败：{message}',
    }
    const workspaceTreeEn = {
      'menu.moveFolder': 'Move to target folder…',
      'hint.move': 'Release to migrate “{title}” under “{target}”',
      'hint.inside': '“{title}” cannot move inside its own subdirectory',
      'dialog.checking': 'Checking paths and running harnesses…',
      'dialog.title': 'Migrate “{title}” under “{target}”?',
      'dialog.folderTitle': 'Move “{title}” to a target folder',
      'dialog.folderHint': 'Change the folder name to rename it, or choose another parent folder to move it. The target path must not exist yet.',
      'dialog.currentPath': 'Current path',
      'dialog.parentPath': 'Target parent folder',
      'dialog.folderName': 'Folder name',
      'dialog.parentPlaceholder': 'For example /Users/you/src',
      'dialog.folderNamePlaceholder': 'For example my-project',
      'dialog.browse': 'Browse…',
      'dialog.pickFailed': 'Could not choose a folder: {error}',
      'dialog.check': 'Check and continue',
      'dialog.folderInvalid': 'Enter a parent path and a single folder name without separators. The name cannot be . or ..',
      'dialog.folderPreviewTitle': 'Move “{title}” to this target folder?',
      'dialog.paths': 'The entire project folder will move. The old path will no longer exist.',
      'dialog.targetPath': 'Full target path',
      'dialog.warning': 'Old session records are backed up. If the move fails, the plugin will attempt to roll it back.',
      'dialog.harnesses': 'Harnesses to update',
      'dialog.close': 'Close',
      'dialog.cancel': 'Cancel',
      'dialog.confirm': 'Migrate here',
      'dialog.moving': 'Migrating…',
      'dialog.recheck': 'Check again',
      'dialog.runningTitle': 'A third-party harness is using this workspace',
      'dialog.runningLine': '{name} (PID {pid})',
      'dialog.runningHint': 'Close it first and check again; no process should read or write the old directory during the move.',
      'dialog.unchecked': 'Could not confirm whether a third-party harness is running ({reason}). Make sure Codex and Claude Code are closed.',
      'dialog.failedTitle': 'Cannot migrate',
      'dialog.successTitle': 'Migrated to the new directory',
      'dialog.successMoved': 'Moved {n} DSH conversation records.',
      'dialog.successBackup': 'Backup directory:',
      'dialog.successRestart': 'Restart DSH so the workspace tree and history index rebuild on the new path.',
      'dialog.successResident': '{n} DSH conversations were loaded but idle (for example, woken up by a scheduled task). Their write handles still point at the old directory, so sending a message there before restarting DSH cannot be written to the log.',
      'dialog.successHarness': 'Reopen Codex and Claude Code to read records from the new path.',
      'dialog.skipped': '{n} conversations stayed put because the destination already had their id; the old records are in the backup.',
      'dialog.done': 'Done',
      'dialog.detail': '{n} workspaces and {sessions} conversations will be updated, including child workspaces and deeper project directories.',
      'harness.dsh': 'DSH',
      'harness.codex': 'Codex',
      'harness.claude-code': 'Claude Code',
      'harness.none': 'No path settings needed updating',
      'count.sessions': '{n} conversations',
      'count.settings': '{n} settings',
      'count.files': '{n} files',
      'count.directories': '{n} directories',
      'count.skip': 'No records found',
      'code.disabled': 'Workspace folder moves are off in settings.',
      'code.unavailable': 'This deployment cannot move workspace folders.',
      'code.unknown-workspace': 'That workspace no longer exists.',
      'code.invalid-request': 'A workspace id is missing.',
      'code.invalid-source': 'This source directory cannot be migrated.',
      'code.source-missing': 'The source project directory no longer exists.',
      'code.target-missing': 'The target parent or target directory does not exist.',
      'code.target-relative': 'The target folder must be an absolute path.',
      'code.invalid-target': 'The target folder does not have a valid folder name.',
      'code.target-not-directory': 'The target path is not a directory.',
      'code.target-same': 'The target path is the current directory, or this workspace already sits directly in that workspace tree.',
      'code.target-inside-source': 'A workspace cannot move inside its own subdirectory.',
      'code.target-exists': 'The target path already exists. Choose another folder name or move it away first.',
      'code.target-owned': 'The new path already belongs to another workspace.',
      'code.target-cross-device': 'The project folder and the destination are on different filesystems. Move the folder onto the destination disk first.',
      'code.live-sessions': 'DSH conversations are still running in this workspace tree. Close them, then migrate.',
      'code.harness-running': 'A third-party harness is using this workspace. Close it first.',
      'code.harness-conflict': 'The target path already exists in a third-party harness: {message}',
      'code.io': 'Migration failed: {message}',
    }
    const WORKSPACE_TREE_WORKSPACE = '[data-row-key^="workspace:"]'

    /** 工作区文件夹迁移的总开关；菜单入口与拖动入口共用它。 */
    function workspaceTreeMoveEnabled(ctx) {
      return sectionEnabled(configFormOf(ctx), 'workspaceTreeMove')
    }

    /** 浏览器侧的路径比较，口径与宿主 `paths.js` 一致。 */
    function treeNormalizePath(path) {
      const value = String(path).replaceAll('\\', '/').replace(/\/+$/u, '')
      return value === '' ? '/' : value
    }
    function treeWindowsPath(path) {
      return /^[A-Za-z]:(?:[/\\]|$)/u.test(path) || path.startsWith('\\\\') || path.startsWith('//')
    }
    function treeSamePath(left, right) {
      const a = treeNormalizePath(left)
      const b = treeNormalizePath(right)
      return a === b || (treeWindowsPath(left) && treeWindowsPath(right) && a.toLowerCase() === b.toLowerCase())
    }
    function treeIsInside(child, parent) {
      const a = treeNormalizePath(child)
      const b = treeNormalizePath(parent)
      if (treeSamePath(child, parent)) return true
      const prefix = b === '/' ? '/' : `${b}/`
      return (treeWindowsPath(child) && treeWindowsPath(parent) ? a.toLowerCase() : a)
        .startsWith(treeWindowsPath(child) && treeWindowsPath(parent) ? prefix.toLowerCase() : prefix)
    }
    function treeBaseName(path) {
      const value = treeNormalizePath(path)
      if (value === '/') return ''
      return value.slice(value.lastIndexOf('/') + 1)
    }
    function treeChildPath(directory, name) {
      const trimmed = String(directory).replace(/[\\/]+$/u, '')
      const separator = directory.includes('\\') ? '\\' : '/'
      return `${trimmed}${separator}${name}`
    }
    /** 取父目录，保留路径原来的分隔符风格；盘符根返回 `C:\`。 */
    function treeParentPath(path) {
      const trimmed = String(path).replace(/[\\/]+$/u, '')
      const separator = trimmed.includes('\\') ? '\\' : '/'
      const index = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
      if (index < 0) return trimmed
      const parent = index === 0 ? '' : trimmed.slice(0, index)
      if (/^[A-Za-z]:$/u.test(parent)) return `${parent}${separator}`
      return parent === '' ? separator : parent
    }

    /** 从事件目标找到所在工作区树的工作区行；嵌套组优先取最近的那一个。 */
    function workspaceRowAt(target) {
      if (target === null || typeof target !== 'object' || typeof target.closest !== 'function') return null
      const own = target.closest(WORKSPACE_TREE_WORKSPACE)
      if (own !== null) return own
      // 组的直接容器带 `--dsh-workspace-indent`（宿主为缩进层级写的样式变量）。
      // 只在这层里找本组的工作区行，绝不一路爬到整个应用根——输入框所在的主
      // 区域也能通过共同祖先“找到”侧栏，那样会把拖进输入框误当成拖到树上。
      let element = target
      while (element !== null && element !== undefined) {
        const style = typeof element.getAttribute === 'function' ? element.getAttribute('style') ?? '' : ''
        if (style.includes('--dsh-workspace-indent') && typeof element.querySelector === 'function') {
          return element.querySelector(WORKSPACE_TREE_WORKSPACE)
        }
        element = element.parentElement
      }
      return null
    }
    function workspaceIdOfRow(row) {
      const key = row.getAttribute?.('data-row-key')
      if (typeof key !== 'string' || !key.startsWith('workspace:')) return undefined
      const id = key.slice('workspace:'.length)
      return id === '' ? undefined : id
    }

    /**
     * 注册工作区树拖动。数据从宿主公开的 workspaces 快照读取；开关在每次拖动
     * 与设置页里都检查，关掉后这里完全不动宿主的拖动行为。
     */
    function registerWorkspaceTreeMove(ctx) {
      ctx.effect(
        () => ctx.locale.register(WORKSPACE_TREE_NS, { zh: workspaceTreeZh, en: workspaceTreeEn }),
        'oh-my-dsh: workspace tree move dictionaries',
      )
      const translate = ctx.locale.bind(WORKSPACE_TREE_NS)
      // 菜单在浮层之外，只能通过这个控制器把「选中的工作区」交给同一套对话框。
      const control = { openFolder: null }
      ctx.effect(
        () => installWorkspaceTreeDrag(ctx, translate, control),
        'oh-my-dsh: workspace tree drag target',
      )
      ctx.inject(['contextMenus'], menuCtx => {
        if (typeof menuCtx.contextMenus?.register !== 'function') return
        menuCtx.effect(() => menuCtx.contextMenus.register({
          id: 'oh-my-dsh.workspace-folder',
          target: 'workspace',
          order: 150,
          resolve: ({ workspaceId, path, displayTitle }) => {
            if (!workspaceTreeMoveEnabled(menuCtx)) return []
            if (typeof workspaceId !== 'string' || workspaceId === '') return []
            if (typeof path !== 'string' || path === '') return []
            return [{
              id: 'move-to-folder',
              label: translate('menu.moveFolder'),
              run: () => control.openFolder?.({ workspaceId, path, title: displayTitle ?? workspaceId }),
            }]
          },
        }), 'oh-my-dsh: workspace folder menu')
      })
    }

    /**
     * 全页面只装一套拖动监听与一个浮层；所有交互都在这里。
     * @param ctx 已激活的客户端上下文。
     * @param tr 本功能字典。
     */
    function installWorkspaceTreeDrag(ctx, tr, control = {}) {
      if (typeof document === 'undefined' || document.body === undefined
        || typeof document.body.appendChild !== 'function' || typeof document.createElement !== 'function') {
        return () => {}
      }
      let disposed = false
      let createRoot
      try {
        const client = require('react-dom/client')
        if (typeof client?.createRoot === 'function') createRoot = client.createRoot
      } catch {
        // 旧模块表没有这个入口时退回 ReactDOM.createRoot（测试替身也走这里）。
      }
      if (createRoot === undefined) createRoot = ReactDOM.createRoot
      if (typeof createRoot !== 'function') return () => {}

      let view = null
      let setView = () => {}
      let drag = null
      let targetRow = null
      let disposedRoot = null

      function show(next) {
        if (disposed) return
        view = next
        setView(next)
      }
      function clearTarget() {
        if (targetRow !== null) {
          targetRow.classList.remove('omd-wtTarget')
          targetRow = null
        }
      }
      function highlight(row) {
        if (targetRow === row) return
        clearTarget()
        targetRow = row
        row.classList.add('omd-wtTarget')
      }
      function clearDrag() {
        drag = null
        clearTarget()
      }

      function workspaceItems() {
        const service = ctx.get?.('workspaces')
        const items = service?.list?.getSnapshot?.()?.items
        return Array.isArray(items) ? items : []
      }
      function itemOf(id) {
        return workspaceItems().find(item => item.workspaceId === id)
      }
      const enabledNow = () => workspaceTreeMoveEnabled(ctx)

      /**
       * 落点分为：同树重排（交给 DSH，不管）、跨树可迁移、以及无效的阻塞。
       * 返回 null 表示指针不在任何工作区树上。
       */
      function candidateFor(source, eventTarget) {
        const row = workspaceRowAt(eventTarget)
        if (row === null) return null
        const targetId = workspaceIdOfRow(row)
        if (targetId === undefined || targetId === source.id) return { kind: 'ignore' }
        const items = workspaceItems()
        const target = items.find(item => item.workspaceId === targetId)
        if (target === undefined || target.path === undefined) return null
        const parents = workspaceParentMap(items)
        if (parents.get(targetId) === parents.get(source.id)) return { kind: 'ignore' }
        if (treeIsInside(target.path, source.path)) {
          return { kind: 'blocked', code: 'target-inside-source', title: source.title, targetTitle: target.title, targetId, row }
        }
        const toPath = treeChildPath(target.path, treeBaseName(source.path))
        if (treeSamePath(toPath, source.path)) return { kind: 'ignore' }
        return {
          kind: 'nest', targetId, row, toPath,
          title: source.title, targetTitle: target.title ?? target.workspaceId,
        }
      }

      function rememberDrag(event) {
        if (!enabledNow()) return
        const target = event.target
        const row = target?.closest?.('[data-row-key]')
        const key = row?.getAttribute?.('data-row-key') ?? ''
        if (!key.startsWith('workspace:')) {
          drag = null
          return
        }
        const id = key.slice('workspace:'.length)
        const item = itemOf(id)
        if (item === undefined || item.path === undefined) {
          drag = null
          return
        }
        clearTarget()
        drag = { id, title: item.title ?? item.workspaceId, path: item.path, armed: null }
      }

      function onDragStart(event) {
        if (disposed || (view && view.kind !== 'hint')) return
        clearDrag()
        show(null)
        rememberDrag(event)
      }

      function onDragOver(event) {
        if (disposed || drag === null) return
        if (!enabledNow()) {
          clearDrag()
          if (view?.kind === 'hint') show(null)
          return
        }
        const candidate = candidateFor(drag, event.target)
        if (candidate === null) {
          drag.armed = null
          clearTarget()
          if (view?.kind === 'hint') show(null)
          return
        }
        if (candidate.kind === 'ignore') {
          // 同父级的工作区重排是 DSH 原生能力，不能抢它的 dragover。
          drag.armed = null
          clearTarget()
          if (view?.kind === 'hint') show(null)
          return
        }
        event.preventDefault()
        event.stopPropagation()
        try {
          if (event.dataTransfer !== null && event.dataTransfer !== undefined) event.dataTransfer.dropEffect = 'move'
        } catch {
          // 某些测试替身的 dataTransfer 是只读对象；不写它也能走。
        }
        if (candidate.kind === 'blocked') {
          drag.armed = candidate
          highlight(candidate.row)
          show({ kind: 'hint', tone: 'warn', text: format(tr('hint.inside'), { title: candidate.title }) })
          return
        }
        drag.armed = candidate
        highlight(candidate.row)
        show({
          kind: 'hint', tone: 'info',
          text: format(tr('hint.move'), { title: candidate.title, target: candidate.targetTitle }),
        })
      }

      function onDrop(event) {
        if (disposed || drag === null || drag.armed === null) return
        // 最后一次 dragover 之后指针可能已移到同级行或输入框。按真实落点决定归属。
        const candidate = enabledNow() ? candidateFor(drag, event.target) : null
        const source = drag
        clearDrag()
        if (view?.kind === 'hint') show(null)
        if (candidate === null || candidate.kind === 'ignore') return
        event.preventDefault()
        event.stopPropagation()
        if (candidate.kind === 'blocked') {
          show({ kind: 'failed', code: candidate.code, detail: { title: candidate.title, targetTitle: candidate.targetTitle } })
          return
        }
        openPreview(source.id, candidate.targetId, source.title, candidate.targetTitle)
      }

      function onDragEnd(event) {
        if (disposed) return
        if (!enabledNow()) {
          clearDrag()
          if (view?.kind === 'hint') show(null)
          return
        }
        if (drag !== null && drag.armed !== null) {
          const source = drag
          const candidate = drag.armed
          clearDrag()
          if (view?.kind === 'hint') show(null)
          if (event.dataTransfer?.dropEffect !== 'none') {
            if (candidate.kind === 'blocked') {
              show({ kind: 'failed', code: candidate.code, detail: { title: candidate.title, targetTitle: candidate.targetTitle } })
            } else {
              openPreview(source.id, candidate.targetId, source.title, candidate.targetTitle)
            }
          }
          return
        }
        if (drag !== null) clearDrag()
        if (view?.kind === 'hint') show(null)
      }

      /**
       * 调用 Remote 前把指针提示收起，换成检查中的对话框。
       *
       * `targetPath` 有值时走「移动到目标文件夹」：目标由父目录与名字拼成；
       * 没有时走拖动到另一棵树，目标工作区由宿主决定子目录名。
       */
      function openPreview(workspaceId, targetWorkspaceId, title, targetTitle, targetPath) {
        const exactTarget = typeof targetPath === 'string' && targetPath !== ''
        const detail = { title, targetTitle: exactTarget ? treeBaseName(targetPath) : targetTitle, targetPath }
        if (disposed || !enabledNow() || view?.kind === 'moving') return
        const checking = { kind: 'checking', detail, workspaceId, targetWorkspaceId, targetPath }
        show(checking)
        const service = ctx.remote?.ohMyDsh
        const preview = exactTarget ? service?.previewWorkspaceFolderMove : service?.previewWorkspaceTreeMove
        if (typeof preview !== 'function') {
          show({ ...checking, kind: 'failed', code: 'unavailable' })
          return
        }
        let request
        try {
          request = exactTarget
            ? preview.call(service, { workspaceId, targetPath })
            : preview.call(service, { workspaceId, targetWorkspaceId })
        } catch (error) {
          show({ ...checking, kind: 'failed', code: 'io', message: String(error?.message ?? error) })
          return
        }
        Promise.resolve(request).then(outcome => {
          if (disposed || view !== checking || !enabledNow()) return
          if (outcome?.ok === false) {
            show({ ...checking, kind: 'failed', code: outcome.error?.code ?? 'io', message: String(outcome.error?.message ?? outcome.error ?? '') })
            return
          }
          const result = outcome?.ok === true && outcome.value !== undefined ? outcome.value : outcome
          if (result?.ok === false) {
            show({ ...checking, kind: 'failed', code: result.code ?? 'io', message: result.message ?? '', data: result })
            return
          }
          if (result?.ok !== true || !result.toPath) {
            show({ ...checking, kind: 'failed', code: 'unavailable' })
            return
          }
          show({ ...checking, kind: 'preview', data: result })
        }, error => {
          if (disposed || view !== checking || !enabledNow()) return
          show({ ...checking, kind: 'failed', code: 'io', message: String(error?.message ?? error) })
        })
      }

      function applyPreview(current) {
        if (disposed || current?.kind !== 'preview' || view !== current || !enabledNow()) return
        const { workspaceId, targetWorkspaceId, targetPath } = current
        const moving = { ...current, kind: 'moving' }
        show(moving)
        const service = ctx.remote?.ohMyDsh
        const exactTarget = typeof targetPath === 'string' && targetPath !== ''
        const move = exactTarget ? service?.moveWorkspaceFolder : service?.moveWorkspaceTree
        if (typeof move !== 'function') {
          show({ ...moving, kind: 'failed', code: 'unavailable' })
          return
        }
        let request
        try {
          request = exactTarget
            ? move.call(service, { workspaceId, targetPath })
            : move.call(service, { workspaceId, targetWorkspaceId })
        } catch (error) {
          show({ ...moving, kind: 'failed', code: 'io', message: String(error?.message ?? error) })
          return
        }
        Promise.resolve(request).then(outcome => {
          if (disposed || view !== moving) return
          if (outcome?.ok === false) {
            show({ ...moving, kind: 'failed', code: outcome.error?.code ?? 'io', message: String(outcome.error?.message ?? outcome.error ?? '') })
            return
          }
          const result = outcome?.ok === true && outcome.value !== undefined ? outcome.value : outcome
          if (result?.ok === false) {
            show({ ...moving, kind: 'failed', code: result.code ?? 'io', message: result.message ?? '', data: result })
            return
          }
          if (result?.ok !== true) {
            show({ ...moving, kind: 'failed', code: 'unavailable' })
            return
          }
          show({ kind: 'success', data: result })
        }, error => {
          if (disposed || view !== moving) return
          show({ ...moving, kind: 'failed', code: 'io', message: String(error?.message ?? error) })
        })
      }

      function failureText(code, message) {
        const key = `code.${code ?? 'io'}`
        const text = tr(key)
        if (text !== key) return format(text, { message: message ?? '' })
        return format(tr('code.io'), { message: message ?? code ?? '' })
      }

      function harnessCounts(harness) {
        const parts = []
        if (harness.sessions > 0) parts.push(format(tr('count.sessions'), { n: harness.sessions }))
        if (harness.settings > 0) parts.push(format(tr('count.settings'), { n: harness.settings }))
        if (harness.files > 0) parts.push(format(tr('count.files'), { n: harness.files }))
        if (harness.directories > 0) parts.push(format(tr('count.directories'), { n: harness.directories }))
        return parts.length === 0 ? tr('count.skip') : parts.join(' · ')
      }
      function harnessName(harness) {
        const key = `harness.${harness.id}`
        const name = tr(key)
        return name === key ? (harness.name ?? harness.id) : name
      }
      function dialogShell(title, children) {
        return h('div', {
          className: 'omd-wtBackdrop',
          onMouseDown: event => {
            if (event.target === event.currentTarget && view?.kind !== 'moving') show(null)
          },
        }, h('div', {
          className: 'omd-wtDialog',
          tabIndex: -1,
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': title,
          'data-omd-workspace-tree-dialog': '',
        }, title === null ? null : h('h3', { className: 'omd-wtTitle' }, title), children))
      }
      function pathBlock(path) {
        return h('code', { className: 'omd-wtPath' }, path)
      }
      function runningLine(item) {
        return h('li', { className: 'omd-wtItem', key: `${item.id}:${item.pid}` },
          h('span', { className: 'omd-wtItemText' }, format(tr('dialog.runningLine'), { name: harnessName(item), pid: item.pid })))
      }
      function harnessRows(harnesses) {
        const rows = (Array.isArray(harnesses) ? harnesses : []).filter(item => item.id === 'dsh' || item.exists !== false)
        if (rows.length === 0) return h('p', { className: 'omd-wtMeta' }, tr('harness.none'))
        return h('ul', { className: 'omd-wtList' }, rows.map(item => h('li', {
          className: 'omd-wtItem',
          key: item.id,
          'data-running': item.running === true ? 'true' : 'false',
        },
          h('span', { className: 'omd-wtItemName' }, harnessName(item)),
          h('span', { className: 'omd-wtItemText' }, harnessCounts(item)))))
      }

      /** 目标文件夹选择器：工作区界面已经把它包成 `uiWorkspace.pickDirectory`。 */
      function canPickDirectory() {
        return typeof ctx.get?.('uiWorkspace')?.pickDirectory === 'function'
          || typeof ctx.remote?.directoryPicker?.pick === 'function'
      }
      function pickDirectory() {
        const chooser = ctx.get?.('uiWorkspace')
        if (typeof chooser?.pickDirectory === 'function') return Promise.resolve(chooser.pickDirectory())
        const remote = ctx.remote?.directoryPicker
        if (typeof remote?.pick === 'function') {
          return Promise.resolve(remote.pick()).then(result => {
            if (result?.ok === false) throw new Error(result.error?.message ?? 'directory picker unavailable')
            return result?.value
          })
        }
        return Promise.resolve(undefined)
      }

      /**
       * 父目录 + 文件夹名的表单。拆成两段是为了同时支持「移动」与「重命名」：
       * 换父目录是移动，改名字是重命名；拼出的完整路径交给宿主校验。
       */
      function FolderMoveForm({ source, onCheck, onCancel }) {
        const [parent, setParent] = React.useState(() => treeParentPath(source.path))
        const [name, setName] = React.useState(() => treeBaseName(source.path))
        const [problem, setProblem] = React.useState(null)
        const [busy, setBusy] = React.useState(false)
        const targetPath = parent.trim() !== '' && name.trim() !== ''
          ? treeChildPath(parent.trim(), name.trim())
          : ''
        const submit = () => {
          if (busy) return
          if (targetPath === '' || /[/\\]/u.test(name) || ['.', '..'].includes(name.trim())) {
            setProblem(tr('dialog.folderInvalid'))
            return
          }
          setProblem(null)
          onCheck(targetPath)
        }
        const browse = () => {
          if (busy || !canPickDirectory()) return
          setBusy(true)
          setProblem(null)
          Promise.resolve().then(() => pickDirectory()).then(path => {
            if (typeof path === 'string' && path !== '') setParent(path)
          }, error => {
            setProblem(format(tr('dialog.pickFailed'), { error: error?.message ?? String(error) }))
          }).finally(() => setBusy(false))
        }
        return h(React.Fragment, null,
          h('p', { className: 'omd-wtMeta' }, tr('dialog.currentPath')),
          pathBlock(source.path),
          h('label', { className: 'omd-wtField' },
            h('span', { className: 'omd-wtLabel' }, tr('dialog.parentPath')),
            h('div', { className: 'omd-wtFieldLine' },
              h('input', {
                className: 'omd-wtInput',
                type: 'text',
                spellCheck: false,
                autoComplete: 'off',
                'aria-label': tr('dialog.parentPath'),
                placeholder: tr('dialog.parentPlaceholder'),
                value: parent,
                disabled: busy,
                onChange: event => setParent(event.target.value),
                onKeyDown: event => { if (event.key === 'Enter' && !event.nativeEvent?.isComposing) submit() },
              }),
              canPickDirectory()
                ? h('button', { className: 'omd-btn', type: 'button', disabled: busy, onClick: browse }, tr('dialog.browse'))
                : null)),
          h('label', { className: 'omd-wtField' },
            h('span', { className: 'omd-wtLabel' }, tr('dialog.folderName')),
            h('input', {
              className: 'omd-wtInput',
              type: 'text',
              spellCheck: false,
              autoComplete: 'off',
              'aria-label': tr('dialog.folderName'),
              placeholder: tr('dialog.folderNamePlaceholder'),
              value: name,
              disabled: busy,
              onChange: event => setName(event.target.value),
              onKeyDown: event => { if (event.key === 'Enter' && !event.nativeEvent?.isComposing) submit() },
            })),
          h('p', { className: 'omd-wtMeta' }, tr('dialog.folderHint')),
          targetPath === '' ? null : h(React.Fragment, null,
            h('p', { className: 'omd-wtMeta' }, tr('dialog.targetPath')),
            pathBlock(targetPath)),
          problem === null ? null : h('p', { className: 'omd-wtError', role: 'alert' }, problem),
          h('div', { className: 'omd-wtActions' },
            h('button', { className: 'omd-btn', type: 'button', disabled: busy, onClick: onCancel }, tr('dialog.cancel')),
            h('button', { className: 'omd-btn omd-btnPrimary', type: 'button', disabled: busy || targetPath === '', onClick: submit }, tr('dialog.check'))))
      }

      function previewTitle(data, detail) {
        const title = data.title ?? detail.title ?? ''
        if (data.mode === 'path' || (data.targetPath !== undefined && data.targetWorkspaceId === undefined)) {
          return format(tr('dialog.folderPreviewTitle'), { title })
        }
        return format(tr('dialog.title'), { title, target: data.targetTitle ?? detail.targetTitle ?? '' })
      }

      function renderDialog(current) {
        if (current === null || current === undefined || current.kind === 'hint') return null
        const data = current.data ?? {}
        const detail = current.detail ?? {}
        if (current.kind === 'folder') {
          const source = current.source ?? {}
          return dialogShell(format(tr('dialog.folderTitle'), { title: source.title ?? '' }),
            h(FolderMoveForm, {
              source,
              onCancel: () => show(null),
              onCheck: targetPath => openPreview(source.id, undefined, source.title, treeBaseName(targetPath), targetPath),
            }))
        }
        if (current.kind === 'checking') {
          const title = detail.targetPath !== undefined
            ? format(tr('dialog.folderTitle'), { title: detail.title ?? '' })
            : format(tr('dialog.title'), { title: detail.title ?? '', target: detail.targetTitle ?? '' })
          return dialogShell(title, h('p', { className: 'omd-wtText' }, tr('dialog.checking')))
        }
        if (current.kind === 'failed') {
          const running = data.running ?? []
          const sourceId = current.workspaceId ?? data.workspaceId
          const targetId = current.targetWorkspaceId ?? data.targetWorkspaceId
          const targetPath = current.targetPath ?? data.targetPath
          const sourceTitle = data.title ?? detail.title ?? ''
          const targetTitle = data.targetTitle ?? detail.targetTitle ?? ''
          return dialogShell(
            current.code === 'harness-running' ? tr('dialog.runningTitle') : tr('dialog.failedTitle'),
            h(React.Fragment, null,
            h('p', { className: 'omd-wtError', role: 'alert' },
              current.code === 'harness-running' ? tr('dialog.runningHint') : failureText(current.code, current.message)),
            data.fromPath !== undefined ? pathBlock(data.fromPath) : null,
            data.toPath !== undefined ? pathBlock(data.toPath) : null,
            running.length > 0 ? h('ul', { className: 'omd-wtList' }, running.map(runningLine)) : null,
            h('div', { className: 'omd-wtActions' },
              running.length > 0 && sourceId !== undefined && (targetId !== undefined || targetPath !== undefined)
                ? h('button', { className: 'omd-btn', type: 'button', onClick: () => openPreview(sourceId, targetId, sourceTitle, targetTitle, targetPath) }, tr('dialog.recheck'))
                : null,
              h('button', { className: 'omd-btn', type: 'button', onClick: () => show(null) }, tr('dialog.close')))))
        }
        if (current.kind === 'preview') {
          const title = previewTitle(data, detail)
          const running = Array.isArray(data.running) ? data.running : []
          return dialogShell(title, h(React.Fragment, null,
            h('p', { className: 'omd-wtText' }, tr('dialog.paths')),
            data.fromPath !== undefined ? pathBlock(data.fromPath) : null,
            data.toPath !== undefined ? pathBlock(data.toPath) : null,
            h('p', { className: 'omd-wtMeta' }, format(tr('dialog.detail'), { n: data.workspaces?.length ?? 0, sessions: data.sessionCount ?? 0 })),
            h('div', { className: 'omd-wtMeta' }, tr('dialog.harnesses')),
            harnessRows(data.harnesses),
            data.runningChecked === false
              ? h('p', { className: 'omd-wtWarn' }, format(tr('dialog.unchecked'), { reason: data.runningReason ?? 'unknown' }))
              : null,
            h('p', { className: 'omd-wtMeta' }, tr('dialog.warning')),
            h('div', { className: 'omd-wtActions' },
              h('button', { className: 'omd-btn', type: 'button', onClick: () => show(null) }, tr('dialog.cancel')),
              h('button', {
                className: 'omd-btn omd-btnPrimary',
                type: 'button',
                onClick: () => applyPreview(current),
              }, tr('dialog.confirm')))))
        }
        if (current.kind === 'moving') {
          return dialogShell(tr('dialog.moving'), h('p', { className: 'omd-wtText' }, tr('dialog.checking')))
        }
        if (current.kind === 'success') {
          return dialogShell(tr('dialog.successTitle'), h(React.Fragment, null,
            data.toPath !== undefined ? pathBlock(data.toPath) : null,
            h('p', { className: 'omd-wtOk' }, format(tr('dialog.successMoved'), { n: data.movedTotal ?? data.moved?.length ?? 0 })),
            data.skipped?.length > 0 ? h('p', { className: 'omd-wtMeta' }, format(tr('dialog.skipped'), { n: data.skipped.length })) : null,
            data.backupDir !== undefined ? h('p', { className: 'omd-wtMeta' }, `${tr('dialog.successBackup')} ${data.backupDir}`) : null,
            data.reindexed === false ? h('p', { className: 'omd-wtWarn' }, tr('dialog.successRestart')) : null,
            data.resident?.length > 0
              ? h('p', { className: 'omd-wtWarn' }, format(tr('dialog.successResident'), { n: data.resident.length }))
              : null,
            h('p', { className: 'omd-wtMeta' }, tr('dialog.successHarness')),
            h('div', { className: 'omd-wtActions' },
              h('button', { className: 'omd-btn omd-btnPrimary', type: 'button', onClick: () => show(null) }, tr('dialog.done')))))
        }
        return null
      }

      function Overlay() {
        const [local, setLocal] = React.useState(view)
        setView = setLocal
        const modal = local != null && local.kind !== 'hint'
        React.useLayoutEffect(() => {
          if (!modal) return
          const previous = host.ownerDocument.activeElement
          return () => previous?.focus?.({ preventScroll: true })
        }, [modal])
        React.useLayoutEffect(() => {
          if (!modal) return
          const dialog = host.querySelector('.omd-wtDialog')
          if (!dialog) return
          dialog.scrollTop = 0
          dialog.focus({ preventScroll: true })
        }, [local])
        React.useEffect(() => {
          setLocal(view)
        }, [])
        return h(React.Fragment, null,
          renderDialog(local),
          local?.kind === 'hint'
            ? h('div', { className: 'omd-wtHint', role: 'status', 'data-tone': local.tone ?? 'info' },
              h('span', { className: 'omd-wtHintText' }, local.text))
            : null)
      }

      const host = document.createElement('div')
      host.className = 'omd-wtOverlayRoot'
      if (typeof host.setAttribute === 'function') host.setAttribute('data-oh-my-dsh-workspace-tree', '')
      document.body.appendChild(host)
      const root = createRoot(host)
      root.render(h(Overlay))
      disposedRoot = root
      control.openFolder = target => {
        if (disposed || !enabledNow() || view?.kind === 'moving') return
        clearDrag()
        const item = itemOf(target.workspaceId)
        show({
          kind: 'folder',
          source: {
            id: target.workspaceId,
            title: item?.title ?? target.title ?? target.workspaceId,
            path: item?.path ?? target.path,
          },
        })
      }

      document.addEventListener('dragstart', onDragStart, true)
      document.addEventListener('dragover', onDragOver, true)
      document.addEventListener('drop', onDrop, true)
      window.addEventListener('dragend', onDragEnd, true)
      const stopForm = configFormOf(ctx)?.subscribe?.(() => {
        if (!enabledNow()) {
          clearDrag()
          show(null)
        }
      })
      const onKeyDown = event => {
        if (!view || view.kind === 'hint' || event.isComposing) return
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          if (view.kind !== 'moving') show(null)
        }
        if (event.key !== 'Tab') return
        const dialog = host.querySelector('.omd-wtDialog')
        if (!dialog) return
        const controls = [...dialog.querySelectorAll('input:enabled,button:enabled')]
        const active = host.ownerDocument.activeElement
        const index = controls.indexOf(active)
        if (index === -1 || (event.shiftKey ? index === 0 : index === controls.length - 1)) {
          event.preventDefault()
          const next = (event.shiftKey ? controls.at(-1) : controls[0]) ?? dialog
          next.focus()
        }
      }
      document.addEventListener('keydown', onKeyDown, true)

      return () => {
        disposed = true
        control.openFolder = null
        stopForm?.()
        document.removeEventListener('dragstart', onDragStart, true)
        document.removeEventListener('dragover', onDragOver, true)
        document.removeEventListener('drop', onDrop, true)
        window.removeEventListener('dragend', onDragEnd, true)
        document.removeEventListener('keydown', onKeyDown, true)
        clearTarget()
        try {
          disposedRoot?.unmount()
        } catch {
          // 宿主拆根时可能已经卸载过，避免清理阶段再抛一次。
        }
        host.remove()
      }
    }
    //#endregion

    //#region 工作区状态
    /**
     * 侧栏工作区行的聚合状态点。
     *
     * 宿主只给会话行留了状态槽位，工作区行（WorkspaceBrowser 的 `ProjectRow`）
     * 没有可注册的槽位，所以这里在 DOM 上补一个按钮。数据仍全部来自宿主客户端
     * 服务：`workspaces.list`（成员与归档集合）、`sessions.list`（摘要与子会话目录）、
     * `uiSession.sessionStatus`（运行、待处理交互、未读完成），以及点开会话用的
     * `uiWorkspace.openSession`。
     *
     * 聚合口径跟 DSH 的 Workspace Tree 一致：按规范化目录路径，把子孙工作区的会话
     * 也算给最近的已注册祖先工作区；和当前是「按工作区」还是「工作区树」分组无关。
     * 归档会话不参与（会话行也不给它们画主状态点）；隐藏的 subagent / side 会话不计入，
     * 它们由父会话的 `runningSubagentCount` 汇成运行中。未分组桶（`workspace:` 空键）
     * 不是工作区，不显示状态点。
     */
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

    /**
     * 与宿主 `owningParentFolder` 同一条规则：按已注册目录的规范化路径找最近的
     * 祖先。只比较已注册的规范路径，不解析符号链接，也不改大小写。
     */
    function workspaceFolderPath(path) {
      if (typeof path !== 'string' || path === '') return ''
      const normalized = treeNormalizePath(path)
      return treeWindowsPath(path) ? normalized.toLowerCase() : normalized
    }

    /** 每个工作区最近的已注册祖先工作区 id；根工作区为 undefined。 */
    function workspaceParentMap(items) {
      const normalized = items.map(item => ({
        id: item.workspaceId,
        path: workspaceFolderPath(item.path),
      }))
      const parents = new Map()
      for (const child of normalized) {
        let owner
        let longest = -1
        for (const candidate of normalized) {
          if (candidate.id === child.id) continue
          if (
            candidate.path.length > longest
            && child.path !== candidate.path
            && candidate.path !== ''
            && child.path.startsWith(candidate.path === '/' ? '/' : `${candidate.path}/`)
          ) {
            owner = candidate.id
            longest = candidate.path.length
          }
        }
        parents.set(child.id, owner)
      }
      return parents
    }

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
    function workspaceStatusAggregates(workspaceSnapshot, sessionList, statusTable) {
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
    function workspaceStatusText(aggregate, translate) {
      const parts = []
      for (const [key, textKey] of WORKSPACE_STATUS_COUNTS) {
        const count = aggregate.counts?.[key] ?? 0
        if (count > 0) parts.push(translate(textKey, { n: count }))
      }
      if (aggregate.includesChildren === true) parts.push(translate('includesChildren'))
      const title = oneLine(aggregate.targetTitle) || translate('session.untitled')
      return `${parts.join(' · ')}\n${translate('click.open', { title })}`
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

    /** React 19 的根要 `react-dom/client`；React 18 或测试替身退回 `ReactDOM.createRoot`。 */
    let workspaceStatusCreateRoot
    try {
      const client = require('react-dom/client')
      if (typeof client?.createRoot === 'function') workspaceStatusCreateRoot = client.createRoot
    } catch {
      // 宿主模块表没有 react-dom/client 的旧环境：下面还有 ReactDOM.createRoot。
    }
    if (workspaceStatusCreateRoot === undefined) workspaceStatusCreateRoot = ReactDOM.createRoot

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
    function installWorkspaceStatusButtons(ctx, translate) {
      if (
        typeof document === 'undefined'
        || typeof document.createElement !== 'function'
        || typeof MutationObserver === 'undefined'
      ) {
        return () => {}
      }
      const serviceOf = (name) => {
        try {
          return ctx.get?.(name)
        } catch {
          return undefined
        }
      }
      /** 行元素 → { container, root, signature, ... }。行被宿主重建时按新行重新挂。 */
      const entries = new Map()
      let scheduled = false
      let disposed = false
      let observedForm
      let stopForm
      let observer

      const localeRevision = () => {
        const locale = serviceOf('locale') ?? ctx.locale
        const snapshot = locale?.getSnapshot?.()
        return snapshot?.revision ?? snapshot?.active ?? ''
      }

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
        followForm()
        if (sectionEnabled(observedForm, 'workspaceStatus') === false) {
          removeAll()
          return
        }
        const workspaceSnapshot = serviceOf('workspaces')?.list?.getSnapshot?.()
        const sessionList = serviceOf('sessions')?.list?.getSnapshot?.()
        const statusTable = serviceOf('uiSession.sessionStatus')?.getSnapshot?.()
        if (workspaceSnapshot === undefined || sessionList === undefined || statusTable === undefined) {
          removeAll()
          return
        }
        const aggregates = workspaceStatusAggregates(workspaceSnapshot, sessionList, statusTable)
        const revision = localeRevision()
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
            entry = { container, root: workspaceStatusCreateRoot(container), signature: undefined }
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
            open: (sessionId) => {
              const workspaceUi = serviceOf('uiWorkspace')
              if (typeof workspaceUi?.openSession === 'function') workspaceUi.openSession(sessionId)
            },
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

      /** 配置表单换了对象就换订阅；开关变化走 form.subscribe → schedule。 */
      const followForm = () => {
        let form
        try {
          form = configFormOf(ctx)
        } catch {
          form = undefined
        }
        if (form === observedForm) return
        if (typeof stopForm === 'function') stopForm()
        observedForm = form
        stopForm = typeof form?.subscribe === 'function' ? form.subscribe(schedule) : undefined
      }

      const unsubscribers = []
      const watch = (source) => {
        if (source === undefined || source === null || typeof source.subscribe !== 'function') return
        const stop = source.subscribe(schedule)
        if (typeof stop === 'function') unsubscribers.push(stop)
      }
      watch(serviceOf('workspaces')?.list)
      watch(serviceOf('sessions')?.list)
      watch(serviceOf('uiSession.sessionStatus'))
      watch(serviceOf('locale') ?? ctx.locale)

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

      followForm()
      schedule()
      return () => {
        disposed = true
        observer.disconnect()
        if (typeof stopForm === 'function') stopForm()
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
    function registerWorkspaceStatus(ctx) {
      ctx.effect(
        () => ctx.locale.register(WORKSPACE_STATUS_NS, { zh: workspaceStatusZh, en: workspaceStatusEn }),
        'oh-my-dsh: workspace status dictionaries',
      )
      const translate = ctx.locale.bind(WORKSPACE_STATUS_NS)
      ctx.effect(
        () => installWorkspaceStatusButtons(ctx, translate),
        'oh-my-dsh: workspace status buttons',
      )
    }
    //#endregion

    //#region 合并后的设置页
    const PAGE_NS = 'oh-my-dsh.page'
    const pageZh = {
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
    const pageEn = {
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
    function OhMyDshIcon(props) {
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
    function OhMyDshSettings({ getForm, peak, candidates, workspace, dragReference, t }) {
      const form = typeof getForm === 'function' ? getForm() : undefined
      // 加载完成或权限变化时，各开关的布尔值可能都没变。订阅整页，避免一直停留在只读状态。
      const [, refresh] = React.useReducer(n => n + 1, 0)
      React.useEffect(() => {
        const off = form?.subscribe?.(() => refresh())
        refresh()
        return off
      }, [form])
      const snapshot = form?.getSnapshot?.()
      const writable = snapshot?.status === 'ready' && snapshot.writable === true && typeof form?.mutate === 'function'
      const isEnabled = key => plain(snapshot?.value?.[key]?.enabled) !== false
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
          body: h(candidates.Settings, { getForm: () => form, t: candidates.t }),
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
        writeSection(form, block.key, { enabled: !block.on })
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
          return h('div', {
            key: block.key,
            className: 'omd-block',
            'data-feature': block.key,
            'data-open': block.on ? 'true' : 'false',
          },
            h('div', { className: 'omd-blockHead' },
              h('div', { className: 'omd-blockText' },
                h('div', { className: 'omd-blockTitle' }, block.title),
                block.on ? null : h('div', { className: 'omd-blockHint' }, block.offHint),
                failure?.key === block.key
                  ? h('div', { className: 'omd-blockError', role: 'alert' }, failure.message)
                  : null),
              h(CapsuleSwitch, {
                on: block.on,
                disabled: !writable || pending !== null,
                busy,
                label: block.on ? block.labelOn : block.labelOff,
                ariaLabel: block.title,
                onClick: () => toggle(block),
              })),
            h('div', {
              className: 'omd-blockBody',
              // React 19 把 `inert` 当布尔属性：传空字符串会被当成 false 并告警。
              // 传字符串 `'true'` 在 React 18/19 下都落成“属性存在”，两边行为一致。
              ...(block.on ? {} : { inert: 'true', 'aria-hidden': 'true' }),
            },
              h('div', { className: 'omd-blockClip' },
                h('div', { className: 'omd-blockContent' }, block.body))),
          )
        }),
      )
    }

    //#region 合并后的注册
    /**
     * 各功能自己的界面注册，最后合成唯一一页设置。
     * @param ctx 已激活 `remote.ohMyDsh` 的浏览器侧上下文。
     */
    function registerUi(ctx) {
      const peak = registerPeakValley(ctx)
      const candidates = registerCandidates(ctx)
      const workspace = registerWorkspace(ctx)
      const dragReference = registerDragReference(ctx)
      registerWorkspaceTreeMove(ctx)
      // 工作区状态点要等会话状态表与工作区服务就绪；精简 profile 缺服务时只是不显示，
      // 不把其它功能一起卡住。子上下文随本插件卸载一起释放。
      ctx.inject(
        ['locale', 'workspaces', 'sessions', 'uiSession', 'uiSession.sessionStatus', 'uiWorkspace'],
        child => registerWorkspaceStatus(child),
      )

      ctx.effect(
        () => ctx.locale.register(PAGE_NS, { zh: pageZh, en: pageEn }),
        'oh-my-dsh: page dictionaries',
      )
      const t = ctx.locale.bind(PAGE_NS)

      // 所有设置收在一页里，导航里只有一个「OhMyDSH」。
      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: 'oh-my-dsh',
        order: 35,
        label: () => t('title'),
        locale: PAGE_NS,
        inject: () => ({ getForm: () => configFormOf(ctx), peak, candidates, workspace, dragReference, t }),
      }, OhMyDshSettings))
      ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
        name: 'settings.section.icon',
        id: 'oh-my-dsh',
        order: 35,
      }, OhMyDshIcon))
    }

    /**
     * 合并后需要的客户端服务。
     *
     * 与原插件的并集：峰谷动态要 `sessions` 与 `remote.models`（模型目录，
     * 0.3.0 起由设置控制器的 `models` 命名空间提供），候选要 `shortcuts`
     *（Tab 的按键观察）。
     */
    const SERVICES = ['slots', 'remote', 'shortcuts', 'sessions', 'locale', 'remote.models']

    return {
      inject: SERVICES,
      async apply(ctx) {
        // 候选与工作区的方法挂在同一个服务上：挂载一次，两边都可用。
        const unmountRemote = await ctx.remote.$mount(TYPERT_REMOTE)
        let ui
        let cleanup
        const dispose = () => cleanup ??= Promise.resolve().then(async () => {
          try {
            await ui?.dispose()
          } finally {
            await unmountRemote()
          }
        })
        try {
          ui = ctx.inject(
            ['remote.ohMyDsh', ...SERVICES.filter(name => name !== 'remote')],
            child => registerUi(child),
          )
          await ui
          return dispose
        } catch (error) {
          await dispose()
          throw error
        }
      },
    }
  },
})
