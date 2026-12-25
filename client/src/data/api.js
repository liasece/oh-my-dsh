import { remoteSpec } from '../../../lib/remote.js'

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

export function mountRemote(ctx, z) {
  return ctx.remote.$mount(createTypertRemoteInfo(remoteSpec(z), z))
}

async function unwrap(result) {
  const reply = await result
  if (reply?.ok === false) throw Object.assign(new Error(reply.error?.message ?? reply.message ?? String(reply.error)), { code: reply.error?.code ?? reply.code })
  return reply?.value ?? reply
}

export function createApi(ctx) {
  const plugin = () => ctx.remote.ohMyDsh
  const picker = () => ctx.get?.('uiWorkspace')
  const unavailable = () => ({ ok: false, code: 'unavailable' })
  return {
    catalog: () => unwrap(ctx.remote.models.catalog()),
    candidates: (sessionId, signal) => unwrap(plugin().candidates({ sessionId }, signal)),
    workspaces: () => typeof plugin()?.workspaces === 'function'
      ? unwrap(plugin().workspaces()) : { available: false, workspaces: [] },
    moveDirectory: request => typeof plugin()?.moveWorkspace === 'function'
      ? unwrap(plugin().moveWorkspace(request)) : unavailable(),
    preview({workspaceId, targetPath, targetWorkspaceId}) {
      const service = plugin()
      const preview = targetPath ? service?.previewWorkspaceFolderMove : service?.previewWorkspaceTreeMove
      if (!preview) return unavailable()
      return unwrap(preview.call(service, targetPath ? {workspaceId, targetPath} : {workspaceId, targetWorkspaceId}))
    },
    moveFolder({workspaceId, targetPath, targetWorkspaceId}) {
      const service = plugin()
      const move = targetPath ? service?.moveWorkspaceFolder : service?.moveWorkspaceTree
      if (!move) return unavailable()
      return unwrap(move.call(service, targetPath ? {workspaceId, targetPath} : {workspaceId, targetWorkspaceId}))
    },
    canPickDirectory: () => typeof picker()?.pickDirectory === 'function' || typeof ctx.remote?.directoryPicker?.pick === 'function',
    async pickDirectory() {
      if (typeof picker()?.pickDirectory === 'function') return picker().pickDirectory()
      return unwrap(ctx.remote?.directoryPicker?.pick?.())
    },
    referenceReady() {
      try {
        return typeof ctx.remote?.fileReferences?.list === 'function'
          && typeof ctx.remote?.sessionReferenceResolver?.candidates === 'function'
      } catch {
        return false
      }
    },
  }
}
