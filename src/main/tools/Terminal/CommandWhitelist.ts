/**
 * CommandWhitelist — 支持引号感知的多段复合命令安全白名单
 *
 * 相比旧版只取整条命令第一个词导致 `cd backend && pytest`、`if (Test-Path ...)` 被误杀的问题：
 * 1. 先对整条原始命令做全量危险黑名单扫描（任何子句触发立即拦截，绝不能被拆段绕过）；
 * 2. 按引号感知词法器拆分 `&&` / `||` / `;` / `|` / 换行 后的每段子命令；
 * 3. 剥离前置环境变量赋值（`NODE_ENV=test`）、PowerShell 变量赋值（`$x = ...`）与安全流程关键字（`if`/`for`/`then`），
 *    逐段校验实际可执行命令是否在白名单中。
 */

import { existsSync } from 'fs'
import { basename, resolve } from 'path'

const FLOW_CONTROL_KEYWORDS = new Set([
  'if', 'then', 'else', 'elif', 'fi', 'for', 'in', 'do', 'done', 'while', 'until',
  'case', 'esac', 'export', 'local', 'unset', 'set', 'true', 'false', 'test', '[', '[[',
  'try', 'catch', 'finally', 'return', 'exit', 'break', 'continue', 'foreach',
])

/** 引号感知的复合命令拆分器（单双引号内的 && / || / ; / | / 换行 保持完整不拆） */
export function splitCommandSegments(command: string): string[] {
  const segments: string[] = []
  let current = ''
  let inSingle = false
  let inDouble = false
  let escaped = false

  const flush = (): void => {
    const t = current.trim()
    if (t) segments.push(t)
    current = ''
  }

  for (let i = 0; i < command.length; i++) {
    const ch = command[i]
    const next = command[i + 1]

    if (escaped) {
      current += ch
      escaped = false
      continue
    }

    if (ch === '\\' && !inSingle) {
      current += ch
      escaped = true
      continue
    }

    if (ch === "'" && !inDouble) {
      inSingle = !inSingle
      current += ch
      continue
    }

    if (ch === '"' && !inSingle) {
      inDouble = !inDouble
      current += ch
      continue
    }

    if (!inSingle && !inDouble) {
      if ((ch === '&' && next === '&') || (ch === '|' && next === '|')) {
        flush()
        i += 1
        continue
      }
      if (ch === ';' || ch === '|' || ch === '\n' || ch === '\r') {
        flush()
        continue
      }
    }

    current += ch
  }
  flush()
  return segments
}

/** 从单段子命令中提取真实执行命令名（跳过环境变量赋值、括号、安全流控关键字与纯变量赋值） */
function extractSegmentCommandToken(segment: string): { token: string; skipValidation?: boolean } {
  let text = segment.trim()
  // 去掉注释行
  if (!text || text.startsWith('#')) return { token: '', skipValidation: true }

  // 去掉外层前导括号/感叹号（如 `(cd dir` 或 `! grep ...`）
  text = text.replace(/^[(!\s{]+/, '').trim()
  if (!text || text === '}' || text === ')') return { token: '', skipValidation: true }

  // PowerShell 纯变量赋值（如 `$files = Get-ChildItem ...` → 校验等号右侧命令；若只是字面量 `$a = "hello"` 则放行）
  const psAssign = text.match(/^\$[A-Za-z_]\w*\s*=\s*(.+)$/)
  if (psAssign) {
    const rhs = psAssign[1].trim()
    if (/^['"0-9@(\[]/.test(rhs)) return { token: '', skipValidation: true }
    text = rhs
  }

  // POSIX 头部 `VAR=val` 赋值
  const tokens = text.split(/\s+/)
  let idx = 0
  while (idx < tokens.length) {
    const raw = tokens[idx]
    if (/^[A-Za-z_]\w*=\S*$/.test(raw)) {
      idx += 1
      continue
    }
    const clean = raw.replace(/^[('"]+|[)'"]+$/g, '').toLowerCase()
    if (FLOW_CONTROL_KEYWORDS.has(clean)) {
      // `if (Test-Path ...)` 或 `for x in ...` → 放行关键字并继续检查后续命令；若只剩关键字（如 `fi`、`done`）直接通过
      idx += 1
      continue
    }
    // 跳过 `if (Test-Path` 里的孤立符号 / 变量名（如 `for f in *.py` 中的 `f`）
    if (clean === '' || clean === ']' || clean === ']]' || clean === '}' || clean === ')') {
      idx += 1
      continue
    }
    return { token: raw.replace(/^[('"`]+|[)'"`,]+$/g, '').toLowerCase() }
  }

  return { token: '', skipValidation: true }
}

export class CommandWhitelist {
  // 允许的命令前缀（涵盖现代开发栈、POSIX/GNU 工具、Rust CLI 神兵、以及安全 PowerShell cmdlet）
  private static allowedPrefixes = [
    // JS / TS / Web
    'node', 'npm', 'npx', 'yarn', 'pnpm', 'bun', 'deno', 'tsx', 'ts-node',
    'tsc', 'eslint', 'prettier', 'jest', 'vitest', 'vite', 'webpack', 'esbuild', 'turbo', 'playwright',
    // Python
    'python', 'python3', 'py', 'pip', 'pip3', 'uv', 'pytest', 'ruff', 'black', 'mypy', 'flake8', 'poetry', 'pdm', 'conda', 'pipenv',
    // Rust / Go / JVM / .NET / C++ / Mobile
    'go', 'cargo', 'rustc', 'rustup',
    'java', 'javac', 'mvn', 'gradle',
    'dotnet', 'msbuild', 'gcc', 'g++', 'clang', 'cmake', 'make', 'ninja', 'nmake', 'zig', 'flutter', 'dart',
    // VCS / 容器 / 云 / 数据库 / 媒体
    'git', 'gh', 'docker', 'kubectl', 'helm', 'wsl', 'sqlite3', 'psql', 'mysql', 'redis-cli', 'ffmpeg', 'ffprobe', 'magick',
    // POSIX / GNU / Rust 文本与文件工具
    'ls', 'dir', 'cat', 'head', 'tail', 'echo', 'printf', 'pwd', 'cd',
    'type', 'whoami', 'hostname', 'uname', 'date', 'time', 'where', 'which', 'command',
    'findstr', 'tree', 'rg', 'fd', 'jq', 'yq', 'sed', 'awk', 'cut', 'tr', 'xargs', 'tee', 'diff', 'patch',
    'mkdir', 'touch', 'cp', 'mv', 'rm', 'rmdir', 'ln', 'stat', 'du', 'df', 'file', 'basename', 'dirname', 'realpath', 'readlink',
    'find', 'grep', 'egrep', 'fgrep', 'sort', 'wc', 'uniq', 'seq', 'sleep', 'env', 'printenv', 'ps', 'chcp',
    'tar', 'zip', 'unzip', '7z', 'gzip', 'gunzip',
    // 网络与诊断
    'curl', 'wget', 'ping', 'netstat', 'ipconfig', 'tasklist', 'systeminfo', 'nslookup',
    // 权限与外壳
    'chmod', 'chown', 'sh', 'bash', 'busybox', 'sill', 'powershell', 'pwsh', 'cmd', 'winget', 'scoop', 'choco',
    // 安全只读/常规 PowerShell cmdlet（破坏性操作由 blockedPatterns 拦截）
    'get-childitem', 'get-content', 'get-psdrive', 'test-path', 'select-string',
    'get-item', 'get-itemproperty', 'get-location', 'set-location', 'measure-object',
    'get-process', 'get-service', 'where-object', 'select-object', 'sort-object',
    'format-table', 'format-list', 'new-item', 'copy-item', 'move-item', 'out-string',
    'out-null', 'write-output', 'write-host', 'join-path', 'resolve-path', 'split-path',
    'convertto-json', 'convertfrom-json', 'convertto-csv', 'import-csv', 'export-csv',
    'foreach-object', 'get-date', 'get-command', 'get-filehash', 'get-wmiobject', 'get-ciminstance',
    'get-netipaddress', 'get-nettcpconnection', 'start-sleep', 'clear-content', 'set-content', 'add-content',
  ]

  // 禁止的危险命令模式（作用于整条原始命令，无法通过 && / ; / 管道绕过）
  private static blockedPatterns = [
    /rm\s+-[a-z]*r[a-z]*f[a-z]*\s+\/(?:\s|$)/i,
    /rm\s+-[a-z]*f[a-z]*r[a-z]*\s+\/(?:\s|$)/i,
    /rm\s+-rf\s+~/,
    /rm\s+-rf\s+\*(?:\s|$)/,
    /rm\s+-rf\s+\.\.?\/?(?:\s|$)/,
    /rm\s+-rf\s+\.\/?(?:\s|$)/,
    /dd\s+if=/,
    /mkfs\./,
    />\s*\/dev\//,
    /:\(\)\s*\{/,
    /chmod\s+777/,
    /\bformat\s+[a-z]:/i,
    /del\s+\/f\s+\/s/i,
    /\bshutdown\b/i,
    /\breboot\b/i,
    /taskkill\s+\/f\s+\/im\s+explorer/i,
    /git\s+push\s+.*--force(?:-with-lease)?\b/i,
    /git\s+push\s+.*-f\b/i,
    /git\s+reset\s+--hard\b/i,
    /\bcrontab\s+-r/i,
    /\bioreg\b/i,
    /\bnvram\b/i,
    /\bdefaults\s+write\s+com\.apple/i,
    /reg\s+delete\s+.*\/f/i,
    /reg\s+add\b/i,
    /\bnet\s+user\s+.*\/delete/i,
    /\bnet\s+localgroup\b/i,
    /\bsudo\s+rm\s+-rf/i,
    /\bcurl\s+.*\|\s*(?:bash|sh|zsh)\b/i,
    /\bwget\s+.*\|\s*(?:bash|sh|zsh)\b/i,
    /\bexec\s+<\s*\/dev\//i,
    /\bkill\s+-9\s+1\b/i,
    /\bkillall\s+-9\b/i,
    /\bpkill\s+-9\b/i,
    /\bbase64\s+-d\s+.*\|\s*(?:bash|sh)\b/i,
    /\beval\s+\$/i,
    /\b__import__\b/i,
    /\bos\.system\s*\(/i,
    /\bsubprocess\.call\s*\(\s*['"]sh/i,
    // PowerShell 破坏性命令拦截
    /\bremove-item\b.*(?:-recurse|-r)\b.*(?:\b[a-z]:\\?\s*$|~|\/\s*$|\.\.?\\?\s*$)/i,
    /\b(?:format-volume|clear-disk|stop-computer|restart-computer)\b/i,
    /\b(?:invoke-webrequest|irm|iwr|curl|wget)\b.*\|\s*(?:invoke-expression|iex)\b/i,
  ]

  static isTokenWhitelisted(token: string): boolean {
    if (!token) return false
    // 兼容安全只读 Get-* cmdlet 与前缀匹配
    if (/^get-[a-z]+$/.test(token)) return true
    for (const prefix of this.allowedPrefixes) {
      if (token === prefix || token.startsWith(prefix + '.')) {
        return true
      }
    }
    return false
  }

  static async isAllowed(command: string): Promise<{ allowed: boolean; reason?: string }> {
    const trimmed = command.trim()
    if (!trimmed) {
      return { allowed: false, reason: '空命令' }
    }

    // 1. 全文危险模式扫描
    for (const pattern of this.blockedPatterns) {
      if (pattern.test(trimmed)) {
        return { allowed: false, reason: `命令匹配禁止模式：${pattern}` }
      }
    }

    // 2. 分段词法校验（支持 && / || / ; / | / 多行脚本）
    const segments = splitCommandSegments(trimmed)
    if (segments.length === 0) {
      return { allowed: false, reason: '空命令' }
    }

    for (const seg of segments) {
      const { token, skipValidation } = extractSegmentCommandToken(seg)
      if (skipValidation || !token) continue

      if (this.isTokenWhitelisted(token)) continue

      // 允许本地路径引用的白名单可执行文件（如 `./node_modules/.bin/vitest`、`C:\Python312\python.exe`）
      if (token.includes('/') || token.includes('\\')) {
        const resolved = resolve(token)
        const baseName = basename(resolved).toLowerCase()
        if (this.isTokenWhitelisted(baseName) && existsSync(resolved)) {
          continue
        }
        return { allowed: false, reason: `路径引用的命令 "${token}" 不在白名单中或文件不存在` }
      }

      return { allowed: false, reason: `命令 "${token}" 不在白名单中` }
    }

    return { allowed: true }
  }
}
