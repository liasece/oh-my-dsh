/**
 * `ohMyDsh/*` 的宿主侧 Typert 清单，等价于生成产物。
 *
 * 在激活时构造，因为 Typert 协议与 Zod 只能通过 Loader 到达。
 */
import { PACKAGE, SERVICE, remoteSpec } from './remote.js'

const signatures = {
  candidates: '(request: CandidatesRequest, signal: AbortSignal): Promise<CandidatesResult>',
  workspaces: '(): Promise<WorkspaceListResult>',
  moveWorkspace: '(request: MoveWorkspaceRequest): Promise<MoveWorkspaceResult>',
  previewWorkspaceTreeMove: '(request: WorkspaceTreeMoveRequest): Promise<WorkspaceTreeMoveResult>',
  moveWorkspaceTree: '(request: WorkspaceTreeMoveRequest): Promise<WorkspaceTreeMoveResult>',
  previewWorkspaceFolderMove: '(request: WorkspaceFolderMoveRequest): Promise<WorkspaceTreeMoveResult>',
  moveWorkspaceFolder: '(request: WorkspaceFolderMoveRequest): Promise<WorkspaceTreeMoveResult>',
}

/**
 * @param createTypertRemoteInfo - 来自 `@deepseek-ai/dsh-typert-protocol`。
 * @param z - Zod 命名空间。
 * @returns 可交给 `ctx.typert.register()` 的清单。
 */
export function createManifest(createTypertRemoteInfo, z) {
  const $remote = createTypertRemoteInfo(remoteSpec(z), z)
  return {
    package: PACKAGE,
    face: 'host',
    schemas: [],
    get invocations() { return $remote.descriptors },
    get descriptors() { return $remote.descriptors },
    model: {
      services: [{
        description: '提示词候选、工作区目录迁移与工作区文件夹迁移。',
        summary: 'OhMyDSH',
        tags: [],
        jsDoc: '/** OhMyDSH */',
        key: SERVICE,
        exportName: 'default',
        members: $remote.descriptors.map(({ method: name, description: summary }) => ({
          kind: 'method',
          name,
          signature: `@Remote async ${name}${signatures[name]}`,
          summary,
          jsDoc: `/** ${summary} */`,
        })),
        types: [
          { name: 'CandidatesRequest', declaration: 'export interface CandidatesRequest {\n    readonly sessionId: string;\n}' },
          { name: 'CandidatesResult', declaration: 'export interface CandidatesResult {\n    readonly suggestions: readonly string[];\n    readonly reason: string;\n}' },
          { name: 'WorkspaceSummary', declaration: 'export interface WorkspaceSummary {\n    readonly id: string;\n    readonly title: string;\n    readonly path: string;\n    readonly sessionCount: number;\n    readonly liveCount?: number;\n    readonly residentCount?: number;\n}' },
          { name: 'WorkspaceListResult', declaration: 'export interface WorkspaceListResult {\n    readonly available: boolean;\n    readonly enabled: boolean;\n    readonly code?: string;\n    readonly message?: string;\n    readonly workspaces: readonly WorkspaceSummary[];\n}' },
          { name: 'MoveWorkspaceRequest', declaration: 'export interface MoveWorkspaceRequest {\n    readonly workspaceId: string;\n    readonly targetPath: string;\n}' },
          { name: 'MoveWorkspaceResult', declaration: 'export interface MoveWorkspaceResult {\n    readonly ok: boolean;\n    readonly code?: string;\n    readonly message?: string;\n    readonly workspaceId?: string;\n    readonly title?: string;\n    readonly fromPath?: string;\n    readonly toPath?: string;\n    readonly moved?: readonly string[];\n    readonly skipped?: readonly { readonly id: string; readonly reason: string }[];\n    readonly bytes?: number;\n    readonly backupDir?: string;\n    readonly reindexed?: boolean;\n    readonly resident?: readonly string[];\n}' },
          { name: 'WorkspaceTreeMoveRequest', declaration: 'export interface WorkspaceTreeMoveRequest { readonly workspaceId: string; readonly targetWorkspaceId: string }' },
          { name: 'WorkspaceFolderMoveRequest', declaration: 'export interface WorkspaceFolderMoveRequest { readonly workspaceId: string; readonly targetPath: string }' },
          { name: 'WorkspaceTreeMoveResult', declaration: `export interface WorkspaceTreeMoveResult extends MoveWorkspaceResult {
    readonly targetWorkspaceId?: string;
    readonly targetTitle?: string;
    readonly mode?: string;
    readonly targetPath?: string;
    readonly workspaces?: readonly { readonly id: string; readonly title: string; readonly fromPath: string; readonly toPath: string; readonly sessionCount: number }[];
    readonly sessionCount?: number;
    readonly sessionIds?: readonly string[];
    readonly harnesses?: readonly { readonly id: string; readonly name: string; readonly exists: boolean; readonly running: boolean; readonly sessions?: number; readonly settings?: number; readonly files?: number; readonly directories?: number }[];
    readonly running?: readonly { readonly id: string; readonly name: string; readonly pid: number; readonly cwd?: string }[];
    readonly runningChecked?: boolean;
    readonly runningReason?: string;
    readonly movedTotal?: number;
}` },
        ],
      }],
      events: [],
      objects: [],
    },
  }
}
