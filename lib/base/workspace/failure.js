/** 迁移被拒绝：带稳定的机器可读 code，界面按 code 选文案。 */
export class MoveRefusal extends Error {
  constructor(code, message, details = {}) {
    super(message)
    this.name = 'MoveRefusal'
    this.code = code
    this.details = details
  }
}

/** 把拒绝与意外错误统一成 Remote 结果，客户端不必解析异常。 */
export function failureResult(error) {
  if (error instanceof MoveRefusal) {
    return { ok: false, code: error.code, message: error.message, details: error.details ?? {} }
  }
  return { ok: false, code: 'io', message: String(error?.message ?? error) }
}

/** 文件夹预览和执行共用同一扁平结构，保留运行进程与冲突清单。 */
export function folderFailure(error) {
  const { details, ...failure } = failureResult(error)
  return { ...details, ...failure }
}
