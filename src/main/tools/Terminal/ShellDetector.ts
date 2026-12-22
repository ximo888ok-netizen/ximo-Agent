/**
 * ShellDetector — Windows 多层智能 Shell 探测与无转义执行器构造
 *
 * 2026 Windows AI Agent 最佳实践双轨架构：
 * 1. POSIX 轨道（默认承接 git / npm / python / pytest / rg / 管道脚本）：
 *    优先顺序：内置 Rust `sill.exe` → 本机 Git Bash (`bash.exe`) → 内置 `busybox.exe sh` → 回退 pwsh 7 / PS 5.1
 *    - 强制注入 `MSYS_NO_PATHCONV=1` + `MSYS2_ARG_CONV_EXCL=*`，彻底杜绝 Git Bash 误转 Windows/URL 参数
 *    - 命令通过 stdin (`bash -s` / `busybox sh -s`) 喂入，零参数引号转义损耗
 * 2. Windows PowerShell 轨道（承接 Get-PSDrive / Get-Process / 注册表 / COM 等原生管理命令）：
 *    优先顺序：PowerShell 7+ (`pwsh.exe`) → Windows PowerShell 5.1 (`powershell.exe`)
 *    - `pwsh 7` 启用 `$PSNativeCommandArgumentPassing = 'Standard'` + UTF-8 + stdin (`-Command -`)
 *    - `PS 5.1` 采用 `-EncodedCommand`（UTF-16LE Base64），绕开 Win32 CreateProcess 双引号吞噬 Bug
 * 3. 便携 Rust/POSIX 工具箱自动注入 PATH：`prebuilt/win-x64/cli/` 下的 `rg.exe`、`fd.exe`、`jq.exe`、`busybox.exe`、`sill.exe`
 */

import { existsSync } from 'fs'
import { dirname, join, resolve } from 'path'

export type ShellFlavor = 'sill' | 'git-bash' | 'busybox' | 'pwsh' | 'powershell5' | 'cmd' | 'unix-bash'
export type RequestedShell = 'auto' | 'bash' | 'posix' | 'pwsh' | 'powershell' | 'cmd'

export interface DetectedShell {
  flavor: ShellFlavor
  path: string
  label: string
  isPosix: boolean
}

export interface ShellEnvironmentInfo {
  platform: NodeJS.Platform
  /** 首选 POSIX Shell（Windows 下为 sill / Git Bash / busybox；非 Windows 为 /bin/bash） */
  posixShell: DetectedShell | null
  /** 首选 PowerShell（优先内置 resources/pwsh/pwsh.exe → 系统 pwsh 7 → 降级 PS 5.1；非 Windows 为 null） */
  pwshShell: DetectedShell | null
  /** 当前 PowerShell 7 是否来自项目内置便携运行时 */
  pwshBundled: boolean
  /** cmd.exe 兜底路径 */
  cmdShell: DetectedShell | null
  /** 自动模式下的主默认 Shell */
  defaultShell: DetectedShell
  /** 便携工具箱目录（若存在则注入到子进程 PATH 最前） */
  portableBinDir: string | null
  /** ripgrep 可执行文件路径（供 FileSearchTool 极速搜索与终端共享） */
  rgPath: string | null
  /** fd 可执行文件路径 */
  fdPath: string | null
  /** 检测到可用的便携/系统工具名清单 */
  availableCliTools: string[]
}

export interface ShellSpawnSpec {
  shell: DetectedShell
  executable: string
  args: string[]
  /** 非空时通过 child.stdin.end(stdinPayload) 喂入，彻底免去外壳引号转义 */
  stdinPayload: string | null
  env: Record<string, string>
}

let cachedEnv: ShellEnvironmentInfo | null = null

/** 清除缓存（供单测或安装便携工具后热刷新） */
export function resetShellDetectionCache(): void {
  cachedEnv = null
}

/** 查找便携 CLI 二进制目录（支持开发环境与 Electron 打包后 asarUnpack / extraResources） */
export function findPortableCliDirs(): string[] {
  const dirs: string[] = []
  const candidates = [
    join(process.cwd(), 'prebuilt', 'win-x64', 'cli'),
    join(process.cwd(), 'resources', 'cli'),
  ]
  const resPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  if (resPath) {
    candidates.unshift(
      join(resPath, 'app.asar.unpacked', 'prebuilt', 'win-x64', 'cli'),
      join(resPath, 'cli'),
      join(resPath, 'prebuilt', 'win-x64', 'cli'),
    )
  }
  for (const dir of candidates) {
    const abs = resolve(dir)
    if (existsSync(abs) && !dirs.includes(abs)) {
      dirs.push(abs)
    }
  }
  return dirs
}

/** 查找项目内置便携 PowerShell 7 (`pwsh.exe`) 路径（兼容开发态与 Electron extraResources 打包态） */
export function findBundledPwshPath(): string | null {
  const candidates: string[] = []
  const resPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  if (resPath) {
    candidates.push(
      join(resPath, 'pwsh', 'pwsh.exe'),
      join(resPath, 'app.asar.unpacked', 'prebuilt', 'win-x64', 'pwsh', 'pwsh.exe'),
    )
  }
  candidates.push(
    join(process.cwd(), 'resources', 'pwsh', 'pwsh.exe'),
    join(process.cwd(), 'prebuilt', 'win-x64', 'pwsh', 'pwsh.exe'),
  )
  for (const p of candidates) {
    const abs = resolve(p)
    if (existsSync(abs)) return abs
  }
  return null
}

/** 在 PATH + 候选绝对路径列表中查找首个存在的可执行文件 */
export function findExecutable(candidates: string[], binaryNames: string[] = []): string | null {
  for (const p of candidates) {
    if (p && existsSync(p)) return p
  }
  if (binaryNames.length === 0) return null
  const pathEnv = process.env.PATH || process.env.Path || ''
  const sep = process.platform === 'win32' ? ';' : ':'
  for (const dir of pathEnv.split(sep)) {
    const cleanDir = dir.trim().replace(/^"|"$/g, '')
    if (!cleanDir) continue
    for (const name of binaryNames) {
      const full = join(cleanDir, name)
      if (existsSync(full)) return full
    }
  }
  return null
}

function getWindowsSystemRoot(): string {
  return process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows'
}

export function getTaskkillPath(): string {
  const sysRoot = getWindowsSystemRoot()
  return findExecutable([join(sysRoot, 'System32', 'taskkill.exe')], ['taskkill.exe']) || 'taskkill'
}

/** 探测 Windows 与跨平台 Shell 运行环境（进程内缓存一次） */
export function detectShellEnvironment(): ShellEnvironmentInfo {
  if (cachedEnv) return cachedEnv

  if (process.platform !== 'win32') {
    const bashPath = findExecutable(['/bin/bash', '/usr/bin/bash', '/bin/sh'], ['bash', 'sh']) || '/bin/bash'
    const unixBash: DetectedShell = {
      flavor: 'unix-bash',
      path: bashPath,
      label: process.platform === 'darwin' ? 'bash/zsh' : 'bash',
      isPosix: true,
    }
    const rgPath = findExecutable([], ['rg'])
    const fdPath = findExecutable([], ['fd', 'fdfind'])
    const availableCliTools = [rgPath ? 'rg' : '', fdPath ? 'fd' : ''].filter(Boolean)
    cachedEnv = {
      platform: process.platform,
      posixShell: unixBash,
      pwshShell: null,
      pwshBundled: false,
      cmdShell: null,
      defaultShell: unixBash,
      portableBinDir: null,
      rgPath,
      fdPath,
      availableCliTools,
    }
    return cachedEnv
  }

  const sysRoot = getWindowsSystemRoot()
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files'
  const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
  const localAppData = process.env.LOCALAPPDATA || ''
  const userProfile = process.env.USERPROFILE || ''

  const portableDirs = findPortableCliDirs()
  const portableBinDir = portableDirs[0] ?? null
  const inPortable = (name: string): string[] => portableDirs.map((d) => join(d, name))

  // 1. 探测 POSIX 轨道：Rust sill.exe → Git Bash → 便携 busybox.exe
  const sillPath = findExecutable(
    [
      ...inPortable('sill.exe'),
      ...(userProfile ? [join(userProfile, '.cargo', 'bin', 'sill.exe'), join(userProfile, 'scoop', 'shims', 'sill.exe')] : []),
    ],
    ['sill.exe'],
  )

  const gitBashPath = findExecutable(
    [
      join(programFiles, 'Git', 'bin', 'bash.exe'),
      join(programFiles, 'Git', 'usr', 'bin', 'bash.exe'),
      join(programFilesX86, 'Git', 'bin', 'bash.exe'),
      ...(localAppData ? [join(localAppData, 'Programs', 'Git', 'bin', 'bash.exe')] : []),
      ...(userProfile ? [join(userProfile, 'scoop', 'apps', 'git', 'current', 'bin', 'bash.exe')] : []),
    ],
    // 注意：不盲搜 PATH 中的 bash.exe，避免命中 C:\Windows\System32\bash.exe（旧 WSL 跳转壳）
    [],
  )

  const busyboxPath = findExecutable(
    [
      ...inPortable('busybox.exe'),
      ...inPortable('busybox64.exe'),
      ...(userProfile ? [join(userProfile, 'scoop', 'shims', 'busybox.exe')] : []),
    ],
    ['busybox.exe', 'busybox64.exe'],
  )

  let posixShell: DetectedShell | null = null
  if (sillPath) {
    posixShell = { flavor: 'sill', path: sillPath, label: 'sill (Rust Bash)', isPosix: true }
  } else if (gitBashPath) {
    posixShell = { flavor: 'git-bash', path: gitBashPath, label: 'Git Bash', isPosix: true }
  } else if (busyboxPath) {
    posixShell = { flavor: 'busybox', path: busyboxPath, label: 'BusyBox POSIX', isPosix: true }
  }

  // 2. 探测 PowerShell 轨道：项目内置便携 PowerShell 7 → 系统 PowerShell 7 → PS 5.1 兜底
  const bundledPwshPath = findBundledPwshPath()
  const systemPwsh7Path = bundledPwshPath
    ? null
    : findExecutable(
        [
          join(programFiles, 'PowerShell', '7', 'pwsh.exe'),
          join(programFiles, 'PowerShell', '7-preview', 'pwsh.exe'),
          ...(localAppData ? [join(localAppData, 'Microsoft', 'WindowsApps', 'pwsh.exe')] : []),
          ...(userProfile ? [join(userProfile, 'scoop', 'shims', 'pwsh.exe')] : []),
        ],
        ['pwsh.exe'],
      )
  const pwsh7Path = bundledPwshPath ?? systemPwsh7Path
  const pwshBundled = Boolean(bundledPwshPath)

  const ps5Path = findExecutable(
    [join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')],
    ['powershell.exe'],
  )

  const pwshShell: DetectedShell | null = pwsh7Path
    ? {
        flavor: 'pwsh',
        path: pwsh7Path,
        label: pwshBundled ? 'PowerShell 7 (内置 pwsh)' : 'PowerShell 7 (pwsh)',
        isPosix: false,
      }
    : ps5Path
      ? { flavor: 'powershell5', path: ps5Path, label: 'Windows PowerShell 5.1', isPosix: false }
      : { flavor: 'powershell5', path: 'powershell.exe', label: 'Windows PowerShell 5.1', isPosix: false }

  const cmdPath = findExecutable([join(sysRoot, 'System32', 'cmd.exe')], ['cmd.exe']) || 'cmd.exe'
  const cmdShell: DetectedShell = { flavor: 'cmd', path: cmdPath, label: 'cmd.exe', isPosix: false }

  // 3. 探测加速工具链（rg / fd / jq）
  const rgPath = findExecutable(
    [
      ...inPortable('rg.exe'),
      ...(userProfile ? [join(userProfile, '.cargo', 'bin', 'rg.exe'), join(userProfile, 'scoop', 'shims', 'rg.exe')] : []),
    ],
    ['rg.exe'],
  )
  const fdPath = findExecutable(
    [
      ...inPortable('fd.exe'),
      ...(userProfile ? [join(userProfile, '.cargo', 'bin', 'fd.exe'), join(userProfile, 'scoop', 'shims', 'fd.exe')] : []),
    ],
    ['fd.exe'],
  )
  const jqPath = findExecutable(
    [
      ...inPortable('jq.exe'),
      ...(userProfile ? [join(userProfile, 'scoop', 'shims', 'jq.exe')] : []),
    ],
    ['jq.exe'],
  )

  const availableCliTools = [
    rgPath ? 'rg' : '',
    fdPath ? 'fd' : '',
    jqPath ? 'jq' : '',
    busyboxPath ? 'busybox' : '',
  ].filter(Boolean)

  // 默认主壳：优先 POSIX（LLM 一次成功率最高），无 POSIX 时自动用 pwsh 7 / PS 5.1
  const defaultShell = posixShell ?? pwshShell

  cachedEnv = {
    platform: 'win32',
    posixShell,
    pwshShell,
    pwshBundled,
    cmdShell,
    defaultShell,
    portableBinDir,
    rgPath,
    fdPath,
    availableCliTools,
  }
  return cachedEnv
}

/** 识别命令是否明显使用 PowerShell 专有语法/cmdlet */
const POWERSHELL_SYNTAX_RE =
  /(?:^|[;&|(\s])(?:Get|Set|New|Remove|Copy|Move|Test|Select|Where|Sort|Measure|Format|Out|Write|Invoke|Start|Stop|Restart|Import|Export|ConvertTo|ConvertFrom|Resolve|Join|Split|ForEach)-[A-Z][a-zA-Z]+|\$env:[A-Za-z_]|\[(?:System|Console|Math|IO|Environment)\.|@\{|\b(?:powershell|pwsh)(?:\.exe)?\b/i

/** 识别命令是否明显使用 cmd.exe 语法 */
const CMD_SYNTAX_RE = /^cmd(?:\.exe)?\s+\/[ck]\b/i

/**
 * 为单条命令智能选择最顺手的 Shell（双轨零摩擦路由）
 */
export function chooseShellForCommand(
  command: string,
  requested: RequestedShell = 'auto',
  envInfo: ShellEnvironmentInfo = detectShellEnvironment(),
): DetectedShell {
  if (envInfo.platform !== 'win32') {
    return envInfo.defaultShell
  }

  if (requested === 'bash' || requested === 'posix') {
    return envInfo.posixShell ?? envInfo.pwshShell ?? envInfo.defaultShell
  }
  if (requested === 'pwsh' || requested === 'powershell') {
    return envInfo.pwshShell ?? envInfo.defaultShell
  }
  if (requested === 'cmd') {
    return envInfo.cmdShell ?? envInfo.defaultShell
  }

  // auto 路由：PowerShell cmdlet / $env: / .NET 类型 → 走 pwsh 7（或 PS 5.1）
  const trimmed = command.trim()
  if (CMD_SYNTAX_RE.test(trimmed) && envInfo.cmdShell) {
    return envInfo.cmdShell
  }
  if (POWERSHELL_SYNTAX_RE.test(trimmed) && envInfo.pwshShell) {
    return envInfo.pwshShell
  }

  // 其余通用编程/脚本/文本处理命令 → 优先 POSIX 轨（sill / Git Bash / busybox），无缝支持 &&、管道、python -c
  return envInfo.posixShell ?? envInfo.pwshShell ?? envInfo.defaultShell
}

/** 构建增强后的子进程环境变量（UTF-8 全链路 + 禁止 MSYS 路径乱转 + 便携 CLI 优先进 PATH） */
function buildEnhancedEnv(shell: DetectedShell, envInfo: ShellEnvironmentInfo): Record<string, string> {
  const baseEnv: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) baseEnv[k] = v
  }

  const extraPathDirs: string[] = []
  if (envInfo.portableBinDir) extraPathDirs.push(envInfo.portableBinDir)
  // 若使用内置 PowerShell 7，将其目录注入 PATH 最前，确保子命令直接调用 `pwsh` 也命中内置版
  if (envInfo.pwshBundled && envInfo.pwshShell?.path) {
    extraPathDirs.push(dirname(envInfo.pwshShell.path))
  }
  if (shell.flavor === 'git-bash') {
    const binDir = dirname(shell.path)
    extraPathDirs.push(binDir)
    // Git\bin\bash.exe 对应的 GNU 工具通常在 Git\usr\bin
    const usrBin = resolve(binDir, '..', 'usr', 'bin')
    if (existsSync(usrBin)) extraPathDirs.push(usrBin)
  }

  const currentPath = baseEnv.PATH || baseEnv.Path || ''
  const sep = envInfo.platform === 'win32' ? ';' : ':'
  const mergedPath = extraPathDirs.length > 0
    ? [...extraPathDirs, currentPath].filter(Boolean).join(sep)
    : currentPath

  const env: Record<string, string> = {
    ...baseEnv,
    PATH: mergedPath,
    FORCE_COLOR: '0',
    NO_COLOR: '1',
    TERM: 'dumb',
    PYTHONIOENCODING: 'utf-8',
    PYTHONUTF8: '1',
    LANG: 'en_US.UTF-8',
    LC_ALL: 'en_US.UTF-8',
  }

  if (envInfo.platform === 'win32') {
    // Windows 下确保大小写 PATH 键同步
    env.Path = mergedPath
    // 关键防坑：阻止 Git Bash (MSYS2) 把 `/c`、`http://`、`/F` 参数误翻译为 `C:\Program Files\Git\...`
    env.MSYS_NO_PATHCONV = '1'
    env.MSYS2_ARG_CONV_EXCL = '*'
    // 关闭 PowerShell 7 启动联网检查更新与遥测，确保离线/低延迟静默启动
    env.POWERSHELL_UPDATECHECK = 'Off'
    env.POWERSHELL_TELEMETRY_OPTOUT = '1'
  }

  return env
}

/**
 * 构造无引号转义损耗的 spawn 参数：
 * - POSIX (`sill` / `git-bash` / `busybox` / `unix-bash`): 通过 stdin (`-s`) 原样喂入命令
 * - PowerShell 7 (`pwsh`): 通过 stdin (`-Command -`) + `$PSNativeCommandArgumentPassing = 'Standard'`
 * - PowerShell 5.1 (`powershell5`): 通过 `-EncodedCommand` (UTF-16LE Base64) 绕开 CreateProcess 引号吞噬
 * - cmd.exe: `cmd /d /s /c <command>`
 */
export function buildShellSpawnSpec(
  command: string,
  shell: DetectedShell,
  envInfo: ShellEnvironmentInfo = detectShellEnvironment(),
): ShellSpawnSpec {
  const env = buildEnhancedEnv(shell, envInfo)

  switch (shell.flavor) {
    case 'sill':
    case 'git-bash':
    case 'unix-bash':
      return {
        shell,
        executable: shell.path,
        args: ['--noprofile', '--norc', '-s'],
        stdinPayload: `${command}\n`,
        env,
      }

    case 'busybox':
      return {
        shell,
        executable: shell.path,
        args: ['sh', '-s'],
        stdinPayload: `${command}\n`,
        env,
      }

    case 'pwsh': {
      const script = [
        "$ErrorActionPreference = 'Continue'",
        "if ($PSVersionTable.PSVersion -ge [version]'7.3') { $PSNativeCommandArgumentPassing = 'Standard' }",
        '[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)',
        '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
        '$OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
        command,
        'if ($null -ne $LASTEXITCODE -and $LASTEXITCODE -ne 0) { exit $LASTEXITCODE }',
        'if (-not $?) { exit 1 }',
        '',
      ].join('\n')
      return {
        shell,
        executable: shell.path,
        args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '-'],
        stdinPayload: script,
        env,
      }
    }

    case 'powershell5': {
      const script = [
        '$utf8 = New-Object System.Text.UTF8Encoding($false)',
        '[Console]::InputEncoding = $utf8',
        '[Console]::OutputEncoding = $utf8',
        '$OutputEncoding = $utf8',
        command,
        'if ($null -ne $LASTEXITCODE -and $LASTEXITCODE -ne 0) { exit $LASTEXITCODE }',
        'if (-not $?) { exit 1 }',
      ].join('\n')
      const encoded = Buffer.from(script, 'utf16le').toString('base64')
      return {
        shell,
        executable: shell.path,
        args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
        stdinPayload: null,
        env,
      }
    }

    case 'cmd':
      return {
        shell,
        executable: shell.path,
        args: ['/d', '/s', '/c', `chcp 65001 >nul && ${command}`],
        stdinPayload: null,
        env,
      }
  }
}

/** 生成注入给 LLM 的简洁环境描述（同时用于 env-info.ts 与 terminal_exec 工具说明） */
export function describeShellEnvironment(envInfo: ShellEnvironmentInfo = detectShellEnvironment()): string {
  if (envInfo.platform !== 'win32') {
    const extras = envInfo.availableCliTools.length > 0 ? `；已预装加速工具：${envInfo.availableCliTools.join(', ')}` : ''
    return `${envInfo.defaultShell.label}（POSIX 语法，命令通过 stdin 直传免转义${extras}）`
  }

  const parts: string[] = []
  if (envInfo.posixShell) {
    parts.push(`默认 POSIX 轨道：${envInfo.posixShell.label}（支持 &&、管道、python -c、正斜杠路径，已关闭 MSYS 路径乱转）`)
  }
  if (envInfo.pwshShell) {
    parts.push(`Windows 原生轨道：${envInfo.pwshShell.label}（自动路由 Get-* / $env: / 系统管理命令，也可用 shell="pwsh" 显式指定）`)
  }
  if (envInfo.availableCliTools.length > 0) {
    parts.push(`高速工具箱：${envInfo.availableCliTools.join(', ')}`)
  }
  return parts.join('；')
}
