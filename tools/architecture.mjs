/** 按运行端与职责检查所有生产源码。检查实际导入边，不以文件数、变更集或历史基线作豁免。 */
import { parse } from 'acorn'
import { analyze as scopes } from 'eslint-scope'
import { spawnSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, posix, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const client = 'client/src/'
const hostEntry = 'index.js'
const sharedHost = new Set(['lib/shipped.js', 'lib/agent-tools.js'])
// 每组从叶子到装配入口，同一行的实现不能互调。协议与工作区持久化分开定序。
const protocol = ['lib/remote.js', 'lib/typert.js', 'lib/service.js']
const workspaceBase = ['failure lookup', 'jsonl paths', 'core sessions', 'records']
const featureHost = ['config period candidates paths transaction', 'state harness-util running', 'tool codex claude extra-projects', 'index']

function lower(order, source, target) {
  const level = file => order.findIndex(group => group.split(' ').includes(posix.basename(file, '.js')))
  return level(target) >= 0 && level(target) < level(source)
}

function hostEdge(source, target) {
  if (!target.startsWith('lib/')) return false
  if (source === hostEntry) return true
  if (sharedHost.has(source) || source === 'lib/remote.js' || source === 'lib/peak-valley/period.js') return false
  if (sharedHost.has(target)) return true
  if (protocol.includes(target)) return protocol.indexOf(target) < protocol.indexOf(source)
  if (source.startsWith('lib/base/')) {
    return target.startsWith('lib/base/') && lower(workspaceBase, source, target)
  }
  if (target.startsWith('lib/base/')) return true
  const feature = source.split('/')[1]
  return target.startsWith('lib/' + feature + '/') && lower(featureHost, source, target)
}

function browserEdge(source, target) {
  const from = source.slice(client.length)
  if (target === 'lib/remote.js') return from === 'data/api.js'
  if (target === 'lib/peak-valley/period.js') return from.startsWith('features/peak-valley/')
  if (!target.startsWith(client)) return false
  const to = target.slice(client.length)
  const [area, feature, role] = from.split('/')
  const [otherArea, otherFeature, otherRole] = to.split('/')
  if (area === 'base') {
    if (otherArea !== 'base') return false
    return feature === 'ui' && otherFeature === 'platform'
  }
  if (otherArea === 'base') {
    if (otherFeature === 'data') return area === 'data'
    if (otherFeature === 'ui') return role === 'ui' || area === 'runtime'
    return true
  }
  if (area === 'data') return otherArea === 'data' && from === 'data/index.js'
  if (otherArea === 'data') return from === 'runtime/index.js' && to === 'data/index.js'
  if (area === 'runtime') return otherArea === 'runtime' ? from === 'runtime/index.js' : otherRole === 'ui'
  if (area !== 'features' || otherArea !== area || feature !== otherFeature) return false
  if (role === 'ui') return otherRole === 'logic'
  return false
}

// 文件和目录都由遍历发现。新增语言、入口、层次必须先确定归属，不能借目录名逃逸。
function known(file) {
  return file === hostEntry || file === 'client.js' || protocol.includes(file) || sharedHost.has(file)
    || /^lib\/base\/workspace\/[\w-]+\.js$/.test(file)
    || /^lib\/[\w-]+\/[\w-]+\.js$/.test(file)
    || /^client\/src\/(?:runtime|data|base\/(?:ui|platform|data)|features\/[\w-]+\/(?:ui|logic))\/[\w/-]+\.(?:js|css)$/.test(file)
    || /^client\/src\/base\/(?:paths|text)\.js$/.test(file)
    || /^tools\/[\w-]+\.mjs$/.test(file)
}

function walk(node, visit, parent) {
  if (!node?.type) return
  visit(node, parent)
  for (const child of Object.values(node)) {
    if (Array.isArray(child)) child.forEach(part => walk(part, visit, node))
    else if (child?.type) walk(child, visit, node)
  }
}

// 支持可选链、解构别名、常量拼接和常量下标；动态模块路径不参与猜测，直接拒绝。
function literal(node, constants) {
  if (!node) return
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value
  if (node.type === 'Identifier') return constants.get(node.name)
  if (node.type === 'TemplateLiteral' && !node.expressions.length) return node.quasis[0].value.cooked
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const a = literal(node.left, constants)
    const b = literal(node.right, constants)
    if (a !== undefined && b !== undefined) return a + b
  }
}

const domEvents = new Set('abort online offline click pointerdown mousedown mouseup keydown keyup focus blur input change wheel scroll resize visibilitychange pagehide dragstart dragover dragend drop'.split(' '))
const hostEvents = new Set(['agent/created', 'agent/disposed', 'session/event', 'settings/document-updated'])
const eventBus = new Set('EventTarget EventEmitter CustomEvent dispatchEvent emit $emit $on addListener'.split(' '))
const network = new Set('fetch XMLHttpRequest WebSocket EventSource sendBeacon WebTransport'.split(' '))
const remote = new Set('$mount getSnapshot mutate configForms directoryPicker sessionReferenceResolver fileReferences'.split(' '))
const viewport = new Set('visualViewport innerHeight innerWidth outerHeight outerWidth'.split(' '))
const layout = /\benv\s*\(\s*safe-area-inset-|\d(?:[sld]?v[hw])\b/i
const platformModules = new Set(['react', 'react-dom', 'react-dom/client', 'zod', '@deepseek-ai/dsh-client-ui-primitives'])
const isLayout = file => /^client\/src\/base\/(?:platform|ui)\//.test(file)
const publicData = new Set(['createClientData', 'mountClient', 'createSidebar'])
const registration = new Set(['effect', 'slots', 'locale', 'contextMenus', 'shortcuts', 'withMenus'])

// 装配层能看到 Cordis 的完整上下文，只能用它构造 data 或裁剪注册面，不能注入 Store。
function allowedContextUse(node, parent) {
  if (parent.params?.includes(node) || parent.object === node) return true
  if (parent.type !== 'CallExpression') return false
  const { callee } = parent
  return publicData.has(callee.name) || ['registrations', 'registerUi'].includes(callee.name)
    || callee.property?.name === 'bind' && callee.object?.property?.name === 'effect'
}

// data 的公开入口不允许转出 API 工厂、原始客户端或不受回包归属判断保护的请求函数。
function checkDataPort(node, parent, fail) {
  if (node.type.startsWith('Export')) {
    if (node.type === 'ExportSpecifier') return
    const names = node.declaration?.declarations?.map(d => d.id?.name)
      ?? (node.declaration ? [node.declaration.id?.name] : node.specifiers?.flatMap(s => [s.local?.name, s.exported?.name]))
    if (node.source || !names?.length || names.some(name => !publicData.has(name))) fail('escape', 'data 只公开装配入口')
  }
  if (node.type === 'ImportDeclaration' && node.source.value.endsWith('/api.js')) {
    if (node.specifiers.some(s => !s.imported || s.local.name !== s.imported.name
      || !['createApi', 'mountRemote'].includes(s.imported.name))) fail('escape', 'API 适配器使用显式命名导入')
  }
  if (node.type === 'Identifier' && ['createApi', 'mountRemote'].includes(node.name)
    && parent.type !== 'ImportSpecifier' && parent.callee !== node) fail('escape', '不能转交传输工厂')
  if (node.type === 'CallExpression' && node.callee.name === 'createApi' && parent.id?.name !== 'api') {
    fail('escape', 'API 实例必须留在 data 内部')
  }
  if (node.type === 'MemberExpression' && node.object.name === 'api') {
    if (node.computed || parent.callee !== node) fail('escape', '不能透传 API 方法')
  }
}

// 在真实模块中，未绑定的变量只能来自对应平台。检查拆分后遗失的依赖和隐式全局注入。
const sharedGlobals = 'AbortController AbortSignal Array Boolean Date Error Intl JSON Map Math Number Object Promise Reflect Set String TextDecoder TextEncoder URL Uint8Array WeakMap WeakSet clearInterval clearTimeout console setInterval setTimeout undefined'
const webGlobals = new Set((sharedGlobals + ' Element MutationObserver Node ResizeObserver atob btoa document loadHost window').split(' '))
const nodeGlobals = new Set((sharedGlobals + ' Buffer process').split(' '))

function analyze(file, source, edge, error, checkGlobals) {
  const browser = file.startsWith(client)
  const data = file.startsWith(client + 'data/')
  const api = file === client + 'data/api.js'
  const hostLoader = file === 'lib/shipped.js'
  if (file.endsWith('.css')) {
    const css = source.replace(/\/\*[\s\S]*?\*\//g, '')
    if (!isLayout(file) && layout.test(css)) error('layout', '视口与安全区由 base 统一分配')
    if (/@import\b|url\((?!\s*["']?#)/i.test(css)) error('resource', '样式只能使用本地片段引用')
    return
  }

  let ast
  try {
    ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module', locations: true, ranges: true })
  } catch (issue) {
    error('syntax', issue.message)
    return
  }
  // client.js 的全部字节已由 tools/client.mjs --check 比对，依赖方向检查其源文件。
  if (file === 'client.js') return
  const runtime = file === client + 'runtime/index.js'
  const scope = (checkGlobals || runtime) && scopes(ast, { ecmaVersion: 2024, sourceType: 'module' })
  if (checkGlobals) {
    const globals = browser ? webGlobals : nodeGlobals
    for (const { identifier } of scope.globalScope.through) {
      if (!globals.has(identifier.name)) error('global', identifier.name, identifier.loc.start.line)
    }
  }
  // 追踪注入回调和 apply 的实参绑定，别名也不能将完整上下文交给组件。
  const contexts = new Set()
  if (runtime) {
    walk(ast, node => {
      const parameter = node.type === 'CallExpression' && node.callee.property?.name === 'inject'
        ? node.arguments[1]?.params?.[0]
        : node.type === 'Property' && node.key.name === 'apply' ? node.value.params?.[0] : null
      if (parameter) contexts.add(parameter)
    })
    for (const param of contexts) {
      if (param.type !== 'Identifier') error('escape', '上下文参数不能直接解构', param.loc.start.line)
    }
    for (const local of scope.scopes) {
      for (const binding of local.variables) {
        if (!binding.identifiers.some(identifier => contexts.has(identifier))) continue
        for (const ref of binding.references) contexts.add(ref.identifier)
      }
    }
  }
  const constants = new Map()
  walk(ast, (node, parent) => {
    const fail = (rule, detail) => error(rule, detail, node.loc.start.line)
    if (node.type === 'VariableDeclarator' && parent.kind === 'const' && node.id.type === 'Identifier') {
      constants.set(node.id.name, literal(node.init, constants))
    }
    if (file === client + 'data/index.js') checkDataPort(node, parent, fail)
    if (['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration', 'ImportExpression'].includes(node.type) && node.source) {
      const spec = literal(node.source, constants)
      if (spec === undefined) {
        if (!hostLoader) fail('import', '模块路径必须可静态解析')
      } else edge(spec, fail)
      return
    }
    if (file.startsWith('tools/')) return

    const member = node.type === 'MemberExpression'
    const binding = node.type === 'Property' && parent.type === 'ObjectPattern'
    const key = member ? node.property : binding ? node.key : null
    const name = key ? node.computed ? literal(key, constants) : key.name ?? key.value
      : node.type === 'Identifier' ? node.name : undefined
    const call = parent?.type === 'CallExpression' && parent.callee === node
    const arg = call ? literal(parent.arguments[0], constants) : undefined
    const owner = member ? node.object.name : undefined
    // 成员名在外层节点检查。不要把普通对象的非计算键当作标识符引用。
    if (!key && (parent?.property === node || (parent?.key === node && !parent.shorthand))) return
    if (eventBus.has(name) || (member || binding) && name === 'publish') fail('event', name)
    if (member || binding) {
      if (name === 'on' && call && !(!browser && ['ctx', 'lifetime'].includes(owner) && hostEvents.has(arg))) {
        fail('event', '只允许宿主生命周期钩子')
      }
      if (name === 'addEventListener' && !domEvents.has(arg)) fail('event', '只允许平台事件')
      if (name === 'subscribe' && arg !== undefined) fail('event', '禁止按消息名订阅')
    }
    if (['eval', 'Function', 'require'].includes(name) || (name === 'createRequire' && !hostLoader)) {
      fail('import', '不要隐藏依赖 ' + name)
    }
    if (name === 'importShipped' && call && !/^(@deepseek-ai\/[\w/-]+|zod)$/.test(arg ?? '')) {
      fail('import', '只允许明确的宿主依赖')
    }
    if (!browser) return
    if (name === 'loadHost' && (file !== client + 'base/platform/host.js' || !platformModules.has(arg))) {
      fail('host', '宿主模块只能由平台适配器按名称加载')
    }
    if ((viewport.has(name) && !file.startsWith(client + 'base/platform/')) || !isLayout(file)
      && (node.type === 'Literal' && layout.test(String(node.value)) || node.type === 'TemplateElement' && layout.test(node.value.raw))) {
      fail('layout', '业务组件不得重新分配视口和安全区')
    }
    if (!api && (network.has(name) || name === 'remote' || name === 'ohMyDsh')) fail('transport', name)
    if (!data && (remote.has(name) || name === 'api' || name === 'apiClient'
      || name === 'request' && (call || binding || parent?.type === 'Property'))) {
      fail('data', name)
    }
    if (!api && owner === 'Reflect' && name === 'get') fail('dynamic', '不得用反射取得宿主能力')
    if (data && !api && node.type === 'Identifier' && name === 'api'
      && parent.object !== node && parent.id !== node) fail('escape', '不要将传输适配器作为对象传出 data')
    if (member && node.computed && name === undefined && /^(?:window|globalThis|self|ctx|host|document|navigator)$/i.test(owner)) {
      fail('dynamic', '宿主和全局能力必须按静态名称读取')
    }
    if (runtime && node.type === 'Identifier' && (contexts.has(node) || ['ctx', 'child'].includes(name))
      && !allowedContextUse(node, parent)) fail('escape', '不能把完整宿主上下文传给业务')
    if (data && node.type === 'Identifier' && name === 'ctx' && !parent.params?.includes(node)
      && parent.object !== node && !['createApi', 'mountRemote', 'createSettings', 'createSidebar'].includes(parent.callee?.name)) {
      fail('escape', 'data 不能转交原始宿主上下文')
    }
    const context = /ctx$/i.test(owner ?? '') || contexts.has(node.object) || owner === 'child' && runtime
    const injecting = runtime && name === 'inject' && call && ['ArrowFunctionExpression', 'FunctionExpression'].includes(parent.arguments[1]?.type)
    const serviceLookup = name === 'get' && (arg !== undefined || binding)
    if (!data && (context && !injecting && !registration.has(name) || serviceLookup)) fail('context', '仅可注入注册能力')
  })
}

/** 输入为仓库相对路径与代码，用同一个入口验证生产目录和故意越层的样本。 */
export function inspectModules(files, { checkGlobals = true } = {}) {
  const errors = spacingIssues(files)
  const graph = new Map()
  for (const [file, source] of files) {
    const error = (rule, message, line = 1) => errors.push(`${file}:${line} [${rule}] ${message}`)
    if (!known(file)) error('location', '缺少运行端或职责归属')
    const edges = new Set()
    graph.set(file, edges)
    analyze(file, source, (spec, fail) => {
      if (file.startsWith('tools/') && /^(?:node:|esbuild$|acorn$|eslint-scope$)/.test(spec)) return
      if (!file.startsWith(client) && spec.startsWith('node:') && spec !== 'node:events') return
      if (!/^\.\.?\//.test(spec) || /[%?#\\]/.test(spec)) return fail('import', spec)
      const target = posix.join(posix.dirname(file), spec)
      if (!files.has(target)) return fail('missing', target)
      edges.add(target)
      const allowed = file.startsWith(client) ? browserEdge(file, target) : hostEdge(file, target)
      if (!allowed) fail('dependency', target)
    }, error, checkGlobals)
  }

  const done = new Set()
  const active = new Set()
  const visit = file => {
    if (active.has(file)) {
      const stack = [...active]
      errors.push('[cycle] ' + stack.slice(stack.indexOf(file)).concat(file).join(' → '))
    } else if (!done.has(file)) {
      active.add(file)
      graph.get(file).forEach(visit)
      active.delete(file)
      done.add(file)
    }
  }
  graph.forEach((_, file) => visit(file))
  return errors
}

// Python 迁移工具只有本地文件操作。用标准库解析导入（含函数内导入和别名），不执行脚本。
function inspectMigration(path) {
  const result = spawnSync('python3', ['-I', '-B', '-c', `
import ast, pathlib, sys
source = pathlib.Path(sys.argv[1]).read_text(encoding="utf8")
tree = ast.parse(source)
compile(tree, sys.argv[1], 'exec')
for node in ast.walk(tree):
    if isinstance(node, ast.Import):
        names = [n.name for n in node.names]
    elif isinstance(node, ast.ImportFrom):
        names = ['.' * node.level + (node.module or '')]
    elif isinstance(node, ast.Name) and node.id in ('__import__', 'exec', 'eval'):
        names = [node.id]
    else:
        continue
    for name in names:
        if name not in ('__future__', 'argparse', 'json', 'os', 're', 'shutil', 'pathlib', 'tempfile'):
            print(f"{node.lineno} 非本地迁移依赖 {name}")
`, path], { encoding: 'utf8' })
  return result.error?.message ?? (result.status ? result.stderr : result.stdout).trim()
}

function inventory(root) {
  const files = new Map()
  function collect(dir) {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (['.git', 'node_modules', '.DS_Store'].includes(entry.name)) continue
      const path = posix.join(dir, entry.name)
      if (path === 'test') continue
      if (entry.isDirectory()) collect(path)
      else if (entry.isSymbolicLink()) throw new Error(path + ' 源码和插件资源不能通过符号链接绕过检查')
      else if (/\.(?:[cm]?[jt]sx?|vue|svelte|css|scss|less|py|html?|svg|json|ya?ml)$/i.test(path) && path !== 'package-lock.json') {
        files.set(path, readFileSync(join(root, path), 'utf8'))
      }
    }
  }
  collect('')
  return files
}

// 从所有样式声明和视图工厂推导边界，不用组件注册表。先索引再检查，遍历顺序不影响结果。
function spacingIssues(files) {
  const components = new Map();
  const roots = new Set(), nested = new Set(), definitions = new Map(), rules = [], issues = new Set();
  for (const [file, source] of files) {
    if (!/\.(css|html|[cm]?[jt]sx?)$/.test(file)) continue;
    if (file.endsWith('.html')) {
      for (const hit of source.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi))
        for (const issue of spacingIssues(new Map([[file+'.css',hit[1]]]))) issues.add(issue);
    }
    if (!file.endsWith('.css')) {
      for (const m of source.matchAll(/(?:\bclass(?:Name)?\s*[:=]\s*|\bclassList\.add\(\s*|\b\w+\(\s*['"]\w+['"],\s*[^,;\n]*,\s*)["'\x60]([\w -]+)/g))
        for (const name of m[1].trim().split(/\s+/)) nested.add(name);
      for (const m of source.matchAll(/(?:\breturn\s+|=>\s*)\(?(?:["'\x60]<[\w-]+[^>]*?\bclass=|\w+\(\s*['"]\w+['"],\s*(?:\{[^{}]*?\bclassName:\s*|[^,;\n]*,\s*))["'\x60]([\w -]+)/g))
        for (const name of m[1].trim().split(/\s+/)) roots.add(name);
      for (const m of source.matchAll(/\b(\w+)\.className\s*=\s*["'\x60]([\w -]+)/g)) {
        const rest = source.slice(m.index + m[0].length).split(/\n\s*}/,1)[0];
        if ([...rest.matchAll(/\breturn\s+(\w+)/g)].some(hit => hit[1] === m[1]))
          for (const name of m[2].trim().split(/\s+/)) roots.add(name);
      }
      for (const m of source.matchAll(/\b(?:h|createElement)\(\s*[A-Z][\w.]*\s*,\s*\{[^}]*\bstyle:\s*\{[^}]*\bpadding\w*\s*:/g))
        issues.add(file + ' [layout] 越界设置组件内边距 ' + m[0].split(',')[0]);
      continue;
    }
    for (const rule of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const prelude = rule[1].replace(/\/\*[\s\S]*?\*\//g, '').replace(/:(?:not|has)\([^()]*\)/g, '');
      const body = rule[2].replace(/\/\*[\s\S]*?\*\//g, '');
      const padding = /(?:^|;)\s*padding(?:-[\w-]+)?\s*:/i.test(body);
      const margin = [...body.matchAll(/(?:^|;)\s*margin(?:-[\w-]+)?\s*:\s*([^;]+)/gi)].some(
        m => !/^(?:(?:0(?:[a-z%]+)?|auto)\s*)+(?:!important)?$/i.test(m[1].trim()));
      for (const selector of prelude.split(',').map(s => s.trim())) {
        const target = selector.split(/[>+~\s]+/).at(-1);
        if (/::|:(?:before|after)\b/.test(target)) continue;
        if (/^\.[\w-]+$/.test(selector) && body.replace(/\bmargin[\w-]*\s*:[^;]+;?/gi, '').trim()) {
          const name = selector.slice(1);
          if (!definitions.has(name)) definitions.set(name, new Set());
          definitions.get(name).add(file);
          if (/(?:^|;)\s*(?!padding|margin)[a-z-]+\s*:/i.test(body)) {
            if (!components.has(name)) components.set(name, new Set());
            components.get(name).add(file);
          }
        }
        if (padding || margin) rules.push({localDefinition: /(?:^|;)\s*(?!padding|margin)[a-z-]+\s*:/i.test(body), file, selector, target, padding, margin,
          necessary: /\/\*\s*@layout-outer\s+\S[^*]{5,}\*\//.test(rule[1])});
      }
    }
  }
  for (const {file, selector, target, padding, margin, necessary, localDefinition} of rules) {
    for (const [, name] of target.matchAll(/\.([\w-]+)/g)) {
      const owners = definitions.get(name);
      // 两个文件都写了独立选择器时，只有补丁声明的一方不能取得控件所有权。
      const duplicate = owners?.size > 1 && selector === target;
      // 同一个元素的多个类可以共同声明自身样式；检查的是实际的目标，不能仅凭祖先认定越权。
      const local = [...target.matchAll(/\.([\w-]+)/g)].some(m => definitions.get(m[1])?.has(file));
      if (padding && ((owners && !local) || (duplicate && !localDefinition && !components.get(name)?.has(file)) || (selector !== target && roots.has(name))))
        issues.add(file + ' [layout] 越界设置组件内边距 ' + selector);
      if (margin && !necessary && selector === target && (roots.has(name) || !nested.has(name)))
        issues.add(file + ' [layout] 普通组件根节点自带外边距 ' + selector);
    }
  }
  return [...issues];
}



export function inspectResources(files) {
  const issues = []
  const pkg = JSON.parse(files.get('package.json'))
  const has = file => files.has(file) && pkg.files.some(rule => rule === file
    || file.startsWith(rule + '/') || (rule === 'locale/*.json' && /^locale\/[^/]+\.json$/.test(file)))
  const expected = { '.': './index.js', './client': './client.js', './icon': './icon.svg', './locale/*.json': './locale/*.json' }
  for (const [entry, path] of Object.entries(expected)) {
    if (pkg.exports?.[entry] !== path) issues.push('package.json [entry] ' + entry)
  }
  for (const [entry, path] of Object.entries(pkg.exports)) {
    if (entry === './locale/*.json') continue
    if (typeof path !== 'string' || (!expected[entry] && !path.startsWith('./lib/'))
      || !has(path.slice(2))) issues.push('package.json [export] ' + entry)
  }
  if (pkg.dsh?.client?.platform !== 'web' || pkg.dsh?.bundle?.patch !== './cordis.patch.yml'
    || !has('cordis.patch.yml')) issues.push('package.json [bundle] 请核对客户端平台和安装补丁')
  for (const file of files.keys()) {
    if (file.startsWith('lib/') && !has(file)) issues.push(file + ' [bundle] Host 源码未包含在包中')
  }

  // 读取静态配置段，避免在检查操作中启动插件或连接用户的 DSH。
  const ast = parse(files.get('index.js'), { ecmaVersion: 'latest', sourceType: 'module' })
  const config = ast.body.find(n => n.declaration?.declarations?.[0]?.id?.name === 'Config')
  const sections = config?.declaration.declarations[0].init?.arguments?.[0]?.properties?.map(p => p.key?.name)
  for (const file of [client + 'data/settings.js', client + 'runtime/settings.js']) {
    const source = files.get(file)
    if (!source) { issues.push(file + ' [config] 缺少开关入口'); continue }
    const keys = []
    walk(parse(source, { ecmaVersion: 'latest', sourceType: 'module' }), node => {
      if (node.type === 'VariableDeclarator' && node.id.name === 'features') {
        for (const item of node.init.arguments?.[0]?.elements ?? []) keys.push(item.value)
      }
      if (node.type === 'Property' && node.key.name === 'key' && node.value.type === 'Literal') keys.push(node.value.value)
    })
    if (keys.sort().join() !== sections?.sort().join()) issues.push(file + ' [config] 开关与 Host Config 不一致')
  }
  const patch = files.get('cordis.patch.yml') ?? ''
  const enabled = [...patch.matchAll(/^        (\w+):\s*\n          enabled: true\s*$/gm)].map(m => m[1])
  if (!sections?.length || sections.sort().join() !== enabled.sort().join()
    || !patch.includes('- id: ' + pkg.name)) issues.push('cordis.patch.yml [config] 默认开启段与 Host Config 不一致')
  const icon = files.get('icon.svg') ?? ''
  if (!/<svg\b/.test(icon) || /<(?:script|foreignObject)\b|\bon\w+\s*=|href\s*=\s*["'](?!#)/i.test(icon)) {
    issues.push('icon.svg [resource] 图标须为静态本地资源')
  }
  for (const lang of ['zh', 'en']) {
    const file = 'locale/' + lang + '.json'
    const meta = JSON.parse(files.get(file) ?? '{}').meta
    if (!has(file) || !meta?.title || !meta?.description) issues.push(file + ' [locale] 缺少插件标题或说明')
  }
  return issues
}

export function inspectProject(root) {
  const files = inventory(root)
  const issues = []
  const modules = new Map()
  const tool = 'tools/migrate-profile.py'
  const problem = inspectMigration(join(root, tool))
  if (problem) issues.push(tool + ' [python] ' + problem)
  for (const [path, text] of files) {
    if ([tool, 'package.json', 'icon.svg', 'cordis.patch.yml', 'locale/zh.json', 'locale/en.json'].includes(path)) continue
    modules.set(path, text)
  }
  issues.push(...inspectModules(modules))
  for (const required of ['tools/client.mjs', 'client.js', client + 'runtime/index.js', client + 'data/index.js', client + 'data/api.js']) {
    if (!modules.has(required)) issues.push(required + ' [entry] 缺少入口')
  }
  issues.push(...inspectResources(files))
  return { count: files.size, issues }
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const { count, issues } = inspectProject(dirname(dirname(fileURLToPath(import.meta.url))))
  if (issues.length) {
    console.error(issues.join('\n'))
    process.exitCode = 1
  } else console.log(`架构检查通过，已检查 ${count} 个生产源文件、工具及插件资源。`)
}
