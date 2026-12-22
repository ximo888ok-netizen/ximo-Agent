/**
 * download-pwsh.mjs — 下载并内置官方便携版 PowerShell 7 (win-x64.zip) 到 resources/pwsh/
 *
 * 用法：
 *   npm run download-pwsh                    # 自动拉取最新稳定版 PowerShell 7 便携包并解压校验
 *   npm run download-pwsh -- --force         # 强制重新下载覆盖
 *   npm run download-pwsh -- --version 7.4.6 # 指定具体版本
 *   GH_PROXY=https://ghfast.top/ npm run download-pwsh  # 指定国内加速代理前缀
 *
 * 打包集成：
 *   electron-builder 通过 package.json `extraResources` 将 `resources/pwsh` 打入安装包的
 *   `resources/pwsh/` 目录，ShellDetector 优先加载内置 `pwsh.exe`，用户电脑零依赖开箱即用。
 */

import { existsSync, mkdirSync, rmSync, createWriteStream } from 'fs'
import { execFileSync } from 'child_process'
import { join, resolve, dirname } from 'path'
import { fileURLToPath } from 'url'
import { Readable } from 'stream'
import { pipeline } from 'stream/promises'

const __dirname = dirname(fileURLToPath(import.meta.url))
const rootDir = resolve(__dirname, '..')
const targetDir = join(rootDir, 'resources', 'pwsh')
const pwshExe = join(targetDir, 'pwsh.exe')
const tempZip = join(rootDir, 'resources', '.pwsh-download.zip')

const args = process.argv.slice(2)
const force = args.includes('--force')
const versionIdx = args.indexOf('--version')
const requestedVersion = versionIdx >= 0 ? (args[versionIdx + 1] || '').replace(/^v/i, '') : ''

// 官方稳定版兜底版本（当 GitHub API 受限时使用）
const FALLBACK_VERSION = '7.5.0'

// 国内可访问的 GitHub 下载镜像回退队列（优先直连，失败自动切换镜像）
function buildDownloadUrls(rawGithubUrl) {
  const customProxy = (process.env.GH_PROXY || '').trim()
  const urls = []
  if (customProxy) {
    const normalized = customProxy.endsWith('/') ? customProxy : `${customProxy}/`
    urls.push(`${normalized}${rawGithubUrl}`)
  }
  urls.push(rawGithubUrl)
  urls.push(`https://ghfast.top/${rawGithubUrl}`)
  urls.push(`https://gh-proxy.com/${rawGithubUrl}`)
  return urls
}

async function resolveLatestReleaseAsset() {
  if (requestedVersion) {
    const filename = `PowerShell-${requestedVersion}-win-x64.zip`
    return {
      version: requestedVersion,
      url: `https://github.com/PowerShell/PowerShell/releases/download/v${requestedVersion}/${filename}`,
    }
  }

  try {
    console.log('[download-pwsh] 正在查询 PowerShell 7 最新稳定版本...')
    const res = await fetch('https://api.github.com/repos/PowerShell/PowerShell/releases/latest', {
      headers: { 'User-Agent': 'ximo-agent-builder' },
      signal: AbortSignal.timeout(12_000),
    })
    if (res.ok) {
      const data = await res.json()
      const assets = Array.isArray(data.assets) ? data.assets : []
      const winZip = assets.find((a) => /PowerShell-7\.\d+\.\d+-win-x64\.zip$/i.test(a.name || ''))
      if (winZip && winZip.browser_download_url) {
        const ver = String(data.tag_name || '').replace(/^v/i, '')
        return { version: ver || 'latest', url: winZip.browser_download_url }
      }
    }
  } catch (err) {
    console.warn(`[download-pwsh] 查询 GitHub API 失败（${err.message}），使用兜底稳定版 v${FALLBACK_VERSION}`)
  }

  return {
    version: FALLBACK_VERSION,
    url: `https://github.com/PowerShell/PowerShell/releases/download/v${FALLBACK_VERSION}/PowerShell-${FALLBACK_VERSION}-win-x64.zip`,
  }
}

async function downloadWithFallback(rawUrl, destPath) {
  const candidates = buildDownloadUrls(rawUrl)
  let lastError = null

  for (const url of candidates) {
    try {
      console.log(`[download-pwsh] 尝试下载: ${url}`)
      const res = await fetch(url, {
        redirect: 'follow',
        headers: { 'User-Agent': 'ximo-agent-builder' },
        signal: AbortSignal.timeout(180_000),
      })
      if (!res.ok || !res.body) {
        throw new Error(`HTTP ${res.status}`)
      }
      const totalBytes = Number(res.headers.get('content-length') || 0)
      mkdirSync(dirname(destPath), { recursive: true })
      const fileStream = createWriteStream(destPath)
      let downloaded = 0
      let lastLogPct = -10

      const nodeStream = Readable.fromWeb(res.body)
      nodeStream.on('data', (chunk) => {
        downloaded += chunk.length
        if (totalBytes > 0) {
          const pct = Math.floor((downloaded / totalBytes) * 100)
          if (pct >= lastLogPct + 10) {
            lastLogPct = pct
            process.stdout.write(`\r[download-pwsh] 下载进度: ${pct}% (${(downloaded / 1048576).toFixed(1)} / ${(totalBytes / 1048576).toFixed(1)} MB)`)
          }
        }
      })

      await pipeline(nodeStream, fileStream)
      if (totalBytes > 0) process.stdout.write('\n')
      return downloaded
    } catch (err) {
      lastError = err
      console.warn(`\n[download-pwsh] 该线路失败（${err.message}），尝试下一线路...`)
      try { rmSync(destPath, { force: true }) } catch { /* ignore */ }
    }
  }

  throw new Error(`所有下载线路均失败：${lastError?.message || '未知错误'}`)
}

function extractZip(zipPath, destDir) {
  if (existsSync(destDir)) {
    rmSync(destDir, { recursive: true, force: true })
  }
  mkdirSync(destDir, { recursive: true })

  // 优先用 Windows 10/11 内置 bsdtar（速度快、不卡顿）
  const sysRoot = process.env.SystemRoot || 'C:\\Windows'
  const tarExe = join(sysRoot, 'System32', 'tar.exe')
  if (existsSync(tarExe)) {
    execFileSync(tarExe, ['-xf', zipPath, '-C', destDir], { stdio: 'inherit' })
    return
  }

  // 兜底：Windows 自带 PowerShell Expand-Archive
  const ps5 = join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  execFileSync(
    ps5,
    ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`],
    { stdio: 'inherit' },
  )
}

async function main() {
  if (process.platform !== 'win32') {
    console.log('[download-pwsh] 非 Windows 平台，跳过 PowerShell 7 便携运行时下载。')
    return
  }

  if (existsSync(pwshExe) && !force) {
    try {
      const ver = execFileSync(pwshExe, ['-NoLogo', '-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'], {
        encoding: 'utf-8',
        env: { ...process.env, POWERSHELL_UPDATECHECK: 'Off', POWERSHELL_TELEMETRY_OPTOUT: '1' },
      }).trim()
      console.log(`[download-pwsh] ✅ 内置 PowerShell ${ver} 已存在：${pwshExe}（如需重下请加 --force）`)
      return
    } catch {
      console.warn('[download-pwsh] 现有内置 pwsh.exe 校验异常，将重新下载...')
    }
  }

  const { version, url } = await resolveLatestReleaseAsset()
  console.log(`[download-pwsh] 目标版本: PowerShell ${version} (win-x64 便携版)`)

  try {
    const bytes = await downloadWithFallback(url, tempZip)
    console.log(`[download-pwsh] 下载完成 (${(bytes / 1048576).toFixed(1)} MB)，正在解压至 ${targetDir} ...`)
    extractZip(tempZip, targetDir)
  } finally {
    try { rmSync(tempZip, { force: true }) } catch { /* ignore */ }
  }

  if (!existsSync(pwshExe)) {
    throw new Error(`解压完成但未找到 ${pwshExe}`)
  }

  const verifiedVersion = execFileSync(
    pwshExe,
    ['-NoLogo', '-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'],
    {
      encoding: 'utf-8',
      env: { ...process.env, POWERSHELL_UPDATECHECK: 'Off', POWERSHELL_TELEMETRY_OPTOUT: '1' },
    },
  ).trim()

  console.log(`[download-pwsh] ✅ 内置 PowerShell ${verifiedVersion} 校验通过 → ${pwshExe}`)
  console.log('[download-pwsh] Ximo 启动与打包（npm run build:win）将自动优先使用此内置 PowerShell 7。')
}

main().catch((err) => {
  console.error('[download-pwsh] ❌ 失败:', err.message)
  process.exitCode = 1
})
