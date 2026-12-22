/**
 * setup-win-cli.mjs — Windows AI Agent 便携高速 CLI 工具链体检与一键配置脚本
 *
 * 用法：
 *   npm run cli:setup             # 检查当前 Windows 环境的 Shell 轨道与高速工具链状态
 *   npm run cli:setup -- --install # 自动下载零依赖便携 busybox.exe（~500KB）至 prebuilt/win-x64/cli/
 *
 * prebuilt/win-x64/cli/ 目录下的所有 .exe（busybox.exe / sill.exe / rg.exe / fd.exe / jq.exe）
 * 会被 Ximo ShellDetector 自动注入终端 PATH 最前，并随 Electron 打包自动解包（asarUnpack: prebuilt/**）。
 */

import { existsSync, mkdirSync, writeFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { join, resolve, dirname } from 'path'
import { fileURLToPath } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const rootDir = resolve(__dirname, '..')
const cliDir = join(rootDir, 'prebuilt', 'win-x64', 'cli')
const bundledPwshExe = join(rootDir, 'resources', 'pwsh', 'pwsh.exe')
const doInstall = process.argv.includes('--install')

function findFirst(candidates, pathBinNames = []) {
  for (const p of candidates) {
    if (p && existsSync(p)) return p
  }
  const pathEnv = process.env.PATH || process.env.Path || ''
  for (const dir of pathEnv.split(';')) {
    const clean = dir.trim().replace(/^"|"$/g, '')
    if (!clean) continue
    for (const name of pathBinNames) {
      const full = join(clean, name)
      if (existsSync(full)) return full
    }
  }
  return null
}

async function downloadFile(url, dest) {
  const res = await fetch(url, { redirect: 'follow' })
  if (!res.ok) throw new Error(`HTTP ${res.status} (${url})`)
  const buf = Buffer.from(await res.arrayBuffer())
  mkdirSync(dirname(dest), { recursive: true })
  writeFileSync(dest, buf)
  return buf.length
}

async function main() {
  if (process.platform !== 'win32') {
    console.log('[cli:setup] 当前非 Windows 平台，默认使用系统原生 /bin/bash，无需额外配置。')
    return
  }

  const pf = process.env.ProgramFiles || 'C:\\Program Files'
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
  const local = process.env.LOCALAPPDATA || ''
  const home = process.env.USERPROFILE || ''

  const checks = [
    {
      name: 'sill (Rust AI Bash)',
      role: '首选 POSIX 壳',
      path: findFirst([join(cliDir, 'sill.exe'), join(home, '.cargo', 'bin', 'sill.exe')], ['sill.exe']),
    },
    {
      name: 'Git Bash (bash.exe)',
      role: '首选 POSIX 壳',
      path: findFirst([
        join(pf, 'Git', 'bin', 'bash.exe'),
        join(pf, 'Git', 'usr', 'bin', 'bash.exe'),
        join(pf86, 'Git', 'bin', 'bash.exe'),
        join(local, 'Programs', 'Git', 'bin', 'bash.exe'),
      ]),
    },
    {
      name: 'BusyBox-w32 (busybox.exe)',
      role: '便携零依赖 POSIX 兜底',
      path: findFirst([join(cliDir, 'busybox.exe'), join(cliDir, 'busybox64.exe')], ['busybox.exe']),
    },
    {
      name: '内置 PowerShell 7 (pwsh)',
      role: '项目内置零依赖首选',
      path: findFirst([bundledPwshExe, join(rootDir, 'prebuilt', 'win-x64', 'pwsh', 'pwsh.exe')]),
    },
    {
      name: '系统 PowerShell 7 (pwsh)',
      role: 'Windows 系统管理兜底',
      path: findFirst([
        join(pf, 'PowerShell', '7', 'pwsh.exe'),
        join(local, 'Microsoft', 'WindowsApps', 'pwsh.exe'),
      ], ['pwsh.exe']),
    },
    {
      name: 'ripgrep (rg.exe)',
      role: '10~50x 极速代码检索',
      path: findFirst([join(cliDir, 'rg.exe'), join(home, '.cargo', 'bin', 'rg.exe')], ['rg.exe']),
    },
    {
      name: 'fd (fd.exe)',
      role: '极速文件查找',
      path: findFirst([join(cliDir, 'fd.exe'), join(home, '.cargo', 'bin', 'fd.exe')], ['fd.exe']),
    },
  ]

  console.log('\n═══ Ximo Windows CLI 工具链体检 ═══\n')
  for (const item of checks) {
    const status = item.path ? `✅ 已就绪 → ${item.path}` : '⬜ 未安装（可选）'
    console.log(`- ${item.name.padEnd(26)} [${item.role}]  ${status}`)
  }

  const hasBusybox = Boolean(checks[2].path)
  const hasBundledPwsh = Boolean(checks[3].path)
  if (doInstall) {
    if (!hasBundledPwsh) {
      console.log('\n[cli:setup] 正在拉取官方便携版 PowerShell 7 到 resources/pwsh/ ...')
      execFileSync(process.execPath, [join(__dirname, 'download-pwsh.mjs')], { stdio: 'inherit' })
    }
    if (!hasBusybox) {
      console.log('\n[cli:setup] 正在下载便携单文件 busybox64u.exe (UTF-8 版)...')
      try {
        const dest = join(cliDir, 'busybox.exe')
        const bytes = await downloadFile('https://frippery.org/files/busybox/busybox64u.exe', dest)
        console.log(`[cli:setup] ✅ 已安装便携 BusyBox (${Math.round(bytes / 1024)} KB) → ${dest}`)
      } catch (err) {
        console.error(`[cli:setup] ❌ 下载 busybox 失败：${err.message}`)
        console.log('可手动将 busybox.exe / rg.exe / fd.exe / sill.exe 放入 prebuilt/win-x64/cli/ 目录。')
      }
    }
  } else {
    console.log('\n提示：')
    console.log('  1. 一键内置官方便携版 PowerShell 7：npm run download-pwsh')
    console.log('  2. 一键同时内置 PowerShell 7 + 便携 BusyBox：npm run cli:setup -- --install')
    console.log('  3. 也可将 rg.exe / fd.exe / sill.exe 放入 prebuilt/win-x64/cli/，随包自动生效。\n')
  }
}

main().catch((err) => {
  console.error('[cli:setup] 执行异常:', err)
  process.exitCode = 1
})
