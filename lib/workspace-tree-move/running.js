/**
 * 第三方 Harness 的运行检测。
 *
 * 目录要整体挪动，任何正把它当工作目录的进程都会继续往旧路径写文件。这里
 * 只把「正在使用这个工作区路径」的已知 Harness 视为阻塞项；例如 VS Code 的
 * Codex 扩展会常驻一个 cwd 为 `/` 的 app-server，但没碰这个项目时不该挡住迁移。
 * 进程的 cwd 取不到时宁可如实记成未知，也不猜测有或没有。
 */
import { execFile } from 'node:child_process'
import { readlink } from 'node:fs/promises'
import { isSameOrInside } from './paths.js'

/** 检测支持的命令行身份；名称按用户看得懂的名字返回。 */
const IDENTITIES = [
  // 扩展名要认全：Windows 上真实进程名是 `codex.exe` / `claude.exe`，也有
  // npm 安装出来的 `.cmd`、`.bat` 与无扩展名的 shell shim。
  { id: 'codex', name: 'Codex', pattern: /(?:^|[/\\])codex(?:\.(?:js|exe|cmd|bat|ps1))?(?:\s|$)|@openai\/codex(?:[\s/@]|$)/i },
  { id: 'claude-code', name: 'Claude Code', pattern: /(?:^|[/\\])claude(?:\.(?:js|exe|cmd|bat|ps1))?(?:\s|$)|@anthropic-ai\/claude-code(?:[\s/@]|$)/i },
  { id: 'opencode', name: 'OpenCode', pattern: /(?:^|[/\\])opencode(?:\.(?:js|exe|cmd|bat|ps1))?(?:\s|$)/i },
  { id: 'aider', name: 'Aider', pattern: /(?:^|[/\\])aider(?:\.(?:py|exe|cmd|bat))?(?:\s|$)/i },
  { id: 'gemini-cli', name: 'Gemini CLI', pattern: /(?:^|[/\\])gemini(?:\.(?:js|exe|cmd|bat|ps1))?(?:\s|$)/i },
  { id: 'goose', name: 'Goose', pattern: /(?:^|[/\\])goose(?:\.(?:exe|cmd|bat|ps1))?(?:\s|$)/i },
]

/** 不是前台会话的命令行噪声（崩溃上报、GPU、扩展宿主等）。 */
const NOISE = /crashpad|codex framework\.framework|browser_crashpad|--type=(?:renderer|gpu-process|utility|zygote)|Codex Computer Use/i

/**
 * 从一行进程命令行认出 Harness；认不出时返回 undefined。
 * @param command 进程的完整命令行（ps 的 args 字段）。
 */
export function harnessOfCommand(command) {
  if (typeof command !== 'string' || NOISE.test(command)) return undefined
  // Win32_Process.CommandLine 通常把含空格的可执行文件路径包在双引号里。
  const unquoted = command.replace(/^"([^"]+)"(?=\s|$)/, '$1')
  for (const identity of IDENTITIES) {
    if (identity.pattern.test(unquoted)) return { id: identity.id, name: identity.name }
  }
  return undefined
}

/**
 * 解析 `ps -axo pid=,args=` 的输出。路径含空格的进程仍能保留完整命令行。
 * @param text ps 输出。
 * @returns `{pid, command}` 列表。
 */
export function parsePsOutput(text) {
  const output = []
  for (const line of String(text).split('\n')) {
    const matched = /^\s*(\d+)\s+(.*\S)\s*$/.exec(line)
    if (matched === null) continue
    output.push({ pid: Number(matched[1]), command: matched[2] })
  }
  return output
}

function execFileText(file, args, options = {}) {
  return new Promise(resolve => {
    execFile(file, args, { maxBuffer: 32 * 1024 * 1024, timeout: 5000, ...options }, (error, stdout) => {
      resolve({ ok: error == null, stdout: String(stdout ?? ''), error })
    })
  })
}

/**
 * 某进程的当前工作目录。取不到时返回 undefined；Linux 不走 lsof，macOS 只有
 * 匹配到的少数进程才查，避免拖动时对整台机器做昂贵扫描。
 */
async function cwdOfPid(pid, platform, text) {
  if (platform === 'linux') {
    try {
      return await readlink(`/proc/${pid}/cwd`)
    } catch {
      return undefined
    }
  }
  if (platform === 'darwin') {
    const result = await text('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'])
    if (!result.ok) return undefined
    const line = result.stdout.split('\n').find(entry => entry.startsWith('n'))
    return line === undefined ? undefined : line.slice(1)
  }
  return undefined
}

/**
 * 找出正在使用指定路径（含其子目录）的第三方 Harness。
 * @param options.roots - 即将挪动的旧路径。
 * @param options.platform - 平台（测试可注入）。
 * @param options.processes - 已解析的进程列表（测试可注入）。
 * @param options.cwdOf - `pid -> cwd`（测试可注入）。
 * @param options.text - `(file,args) => {ok,stdout}`（测试可注入）。
 * @returns `{checked, harnesses, reason?}`；harnesses 每项含 id、name、pid、cwd。
 */
export async function detectRunningHarnesses(options) {
  const { roots, platform = process.platform, text = execFileText } = options
  let processes = options.processes
  let checked = true
  let reason
  if (processes === undefined) {
    if (platform === 'win32') {
      const result = await text('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command',
        'Get-CimInstance Win32_Process | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress',
      ])
      if (!result.ok) {
        checked = false
        reason = 'process-list-unavailable'
        processes = []
      } else {
        try {
          const parsed = JSON.parse(result.stdout)
          processes = (Array.isArray(parsed) ? parsed : [parsed]).map(item => ({
            pid: Number(item.ProcessId),
            command: String(item.CommandLine ?? ''),
          }))
        } catch {
          checked = false
          reason = 'process-list-unavailable'
          processes = []
        }
      }
    } else {
      const result = await text('ps', ['-axo', 'pid=,args='])
      if (!result.ok) {
        checked = false
        reason = 'process-list-unavailable'
        processes = []
      } else {
        processes = parsePsOutput(result.stdout)
      }
    }
  }

  const cwdOf = options.cwdOf ?? (async pid => await cwdOfPid(pid, platform, text))
  const harnesses = []
  for (const proc of processes) {
    if (!Number.isFinite(proc.pid) || proc.pid === process.pid) continue
    const identity = harnessOfCommand(proc.command)
    if (identity === undefined) continue
    const cwd = await cwdOf(proc.pid)
    const mentionsRoot = roots.some(root => proc.command.includes(root))
    const relevant = cwd === undefined
      ? (platform === 'win32' || mentionsRoot)
      : roots.some(root => isSameOrInside(cwd, root))
    if (!relevant) continue
    harnesses.push({ id: identity.id, name: identity.name, pid: proc.pid, ...(cwd === undefined ? {} : { cwd }) })
  }
  return { checked, harnesses, ...(reason === undefined ? {} : { reason }) }
}
