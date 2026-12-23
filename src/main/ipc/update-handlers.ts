import { app, ipcMain, shell } from 'electron'
import { join } from 'path'

// ---------- 检查更新（GitHub + Gitee 双源并行 + 严格 SemVer 比较） ----------

export interface ReleaseInfo {
  tag_name: string
  name?: string
  body?: string
  published_at?: string
  html_url: string
  assets?: Array<{ browser_download_url: string; name: string; size: number }>
}

export interface ExtractedVersionInfo {
  latestVersion: string
  releaseName: string
  releaseNotes: string
  publishedAt: string
  downloadUrl: string
  fileName: string
  fileSize: number
  releaseUrl: string
}

/**
 * 严格 SemVer 比较：返回 > 0 表示 a > b，0 表示相等，< 0 表示 a < b
 * 防止本地开发新版本（如 1.5.0）被远端旧版本（如 1.3.2）误判为“有更新”
 */
export function compareSemver(a: string, b: string): number {
  const parse = (v: string): { nums: number[]; pre: string } => {
    const clean = v.trim().replace(/^v/i, '')
    const [main, ...preParts] = clean.split('-')
    const nums = main.split('.').map((part) => {
      const n = parseInt(part, 10)
      return Number.isFinite(n) ? n : 0
    })
    while (nums.length < 3) nums.push(0)
    return { nums, pre: preParts.join('-') }
  }

  const pa = parse(a)
  const pb = parse(b)
  const len = Math.max(pa.nums.length, pb.nums.length)
  for (let i = 0; i < len; i++) {
    const diff = (pa.nums[i] ?? 0) - (pb.nums[i] ?? 0)
    if (diff !== 0) return diff
  }
  // 正式版 > 预发布版（如 1.6.0 > 1.6.0-beta.1）
  if (!pa.pre && pb.pre) return 1
  if (pa.pre && !pb.pre) return -1
  if (pa.pre !== pb.pre) return pa.pre > pb.pre ? 1 : -1
  return 0
}

export function extractVersionInfo(release: ReleaseInfo, currentVersion: string): ExtractedVersionInfo | null {
  const latestVersion = (release.tag_name || '').trim().replace(/^v/i, '')
  if (!latestVersion) return null
  // 严格要求远端版本大于本地版本
  if (compareSemver(latestVersion, currentVersion) <= 0) return null

  const assets = release.assets ?? []
  // 优先匹配 Windows 安装包 (.exe)，其次 .msi，最后兜底首个附件
  const asset =
    assets.find((a) => /\.exe$/i.test(a.name)) ??
    assets.find((a) => /\.msi$/i.test(a.name)) ??
    assets[0]

  return {
    latestVersion,
    releaseName: release.name?.trim() || `v${latestVersion}`,
    releaseNotes: release.body?.trim() || '',
    publishedAt: release.published_at || '',
    downloadUrl: asset?.browser_download_url ?? release.html_url,
    fileName: asset?.name ?? `XimoAgent-Setup-${latestVersion}.exe`,
    fileSize: asset?.size ?? 0,
    releaseUrl: release.html_url,
  }
}

async function fetchLatestRelease(apiUrl: string, headers: Record<string, string>): Promise<ReleaseInfo | null> {
  try {
    const res = await fetch(apiUrl, {
      headers,
      signal: AbortSignal.timeout(8_000),
    })
    if (!res.ok) return null
    return (await res.json()) as ReleaseInfo
  } catch {
    return null
  }
}

/** 注册更新检查/下载/安装相关的 IPC handler */
export function registerUpdateHandlers(): void {
  ipcMain.handle('update:check', async () => {
    try {
      const { readFileSync } = await import('fs')
      const pkgPath = join(app.getAppPath(), 'package.json')
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'))
      const currentVersion: string = pkg.version

      // 并行查询 GitHub 和 Gitee（8s 超时防卡死）
      const [ghRelease, giteeRelease] = await Promise.all([
        fetchLatestRelease('https://api.github.com/repos/ximo888ok-netizen/ximo-Agent/releases/latest', { 'User-Agent': 'ximo-agent' }),
        fetchLatestRelease('https://gitee.com/api/v5/repos/ximo666ge/ximo-Agent/releases/latest', {}),
      ])

      const ghInfo = ghRelease ? extractVersionInfo(ghRelease, currentVersion) : null
      const giteeInfo = giteeRelease ? extractVersionInfo(giteeRelease, currentVersion) : null

      if (!ghInfo && !giteeInfo) {
        if (!ghRelease && !giteeRelease) {
          return { success: false, error: '无法连接更新服务器' }
        }
        return {
          success: true,
          currentVersion,
          latestVersion: currentVersion,
          hasUpdate: false,
          downloadUrl: '',
          giteeDownloadUrl: '',
          fileName: '',
          fileSize: 0,
          releaseNotes: '',
          publishedAt: '',
          releaseUrl: '',
        }
      }

      // 两源同时有更新时选版本更高的那个；同版本优先 Gitee/GitHub 任一有更新日志者
      let primary: ExtractedVersionInfo
      if (ghInfo && giteeInfo) {
        const cmp = compareSemver(ghInfo.latestVersion, giteeInfo.latestVersion)
        primary = cmp >= 0 ? ghInfo : giteeInfo
      } else {
        primary = (ghInfo ?? giteeInfo)!
      }

      const releaseNotes = primary.releaseNotes || ghInfo?.releaseNotes || giteeInfo?.releaseNotes || ''

      return {
        success: true,
        currentVersion,
        latestVersion: primary.latestVersion,
        hasUpdate: true,
        downloadUrl: ghInfo?.downloadUrl || giteeInfo?.downloadUrl || '',
        giteeDownloadUrl: giteeInfo?.downloadUrl || '',
        fileName: primary.fileName,
        fileSize: primary.fileSize,
        releaseName: primary.releaseName,
        releaseNotes,
        publishedAt: primary.publishedAt,
        releaseUrl: primary.releaseUrl,
      }
    } catch (e) {
      return { success: false, error: (e as Error).message }
    }
  })

  ipcMain.handle('update:download', async (event, downloadUrl: string, fallbackUrl?: string) => {
    const doAttempt = async (url: string): Promise<{ success: boolean; filePath?: string }> => {
      const { createWriteStream, unlink, existsSync } = await import('fs')
      const { mkdir, unlink: unlinkAsync } = await import('fs/promises')
      const https = await import('https')
      const http = await import('http')
      const downloadDir = join(app.getPath('temp'), 'ximo-agent-update')
      await mkdir(downloadDir, { recursive: true })
      const fileName = 'XimoAgent-Setup.exe'
      const filePath = join(downloadDir, fileName)

      // 必须 await 删除旧安装包后再建写流，消除 Windows 上 unlink 与 createWriteStream 的并发文件锁竞态
      if (existsSync(filePath)) {
        await unlinkAsync(filePath).catch(() => {})
      }

      return new Promise((resolve, reject) => {
        const requestWithRedirects = (targetUrl: string, hopsLeft: number): void => {
          const proto = targetUrl.startsWith('https') ? https : http
          const req = proto.get(
            targetUrl,
            { headers: { 'User-Agent': 'ximo-agent' } },
            (res) => {
              const status = res.statusCode ?? 0
              if (status >= 300 && status < 400 && res.headers.location && hopsLeft > 0) {
                const nextUrl = new URL(res.headers.location, targetUrl).toString()
                res.resume()
                requestWithRedirects(nextUrl, hopsLeft - 1)
                return
              }
              if (status >= 400) {
                res.resume()
                reject(new Error(`HTTP ${status}`))
                return
              }
              doDownload(res)
            },
          )
          req.on('error', reject)
          req.setTimeout(30_000, () => {
            req.destroy(new Error('下载连接超时'))
          })
        }

        function doDownload(res: import('http').IncomingMessage): void {
          const totalSize = parseInt(res.headers['content-length'] ?? '0', 10) || 0
          let downloaded = 0
          let lastEmitAt = 0
          const file = createWriteStream(filePath)

          res.on('data', (chunk: Buffer) => {
            downloaded += chunk.length
            file.write(chunk)
            const now = Date.now()
            if (totalSize > 0 && now - lastEmitAt >= 120 && !event.sender.isDestroyed()) {
              lastEmitAt = now
              event.sender.send('update:downloadProgress', { downloaded, total: totalSize })
            }
          })

          res.on('end', () => {
            file.end()
          })

          file.on('finish', () => {
            if (!event.sender.isDestroyed()) {
              event.sender.send('update:downloadProgress', { downloaded: totalSize || downloaded, total: totalSize || downloaded })
              event.sender.send('update:downloadComplete', { filePath })
            }
            resolve({ success: true, filePath })
          })

          const fail = (err: Error): void => {
            file.close()
            unlink(filePath, () => {})
            reject(err)
          }

          res.on('error', fail)
          file.on('error', fail)
        }

        requestWithRedirects(url, 5)
      })
    }

    const primaryUrl = downloadUrl || fallbackUrl || ''
    if (!primaryUrl) {
      return { success: false, error: '未提供有效的安装包下载地址' }
    }

    try {
      return await doAttempt(primaryUrl)
    } catch {
      if (fallbackUrl && fallbackUrl.length > 0 && fallbackUrl !== primaryUrl) {
        if (!event.sender.isDestroyed()) {
          event.sender.send('update:downloadSwitch', { message: '主源下载失败，自动切换至备用镜像...' })
        }
        try {
          return await doAttempt(fallbackUrl)
        } catch (e) {
          return { success: false, error: `主源与备用镜像均下载失败: ${(e as Error).message}` }
        }
      }
      return { success: false, error: '下载失败，请检查网络连接' }
    }
  })

  ipcMain.handle('update:install', async (_event, filePath: string) => {
    const error = await shell.openPath(filePath)
    if (error) throw new Error(error)
    // 拉起 NSIS 安装包后优雅退出主进程，避免 Windows 提示程序文件被占用无法覆盖安装
    setTimeout(() => {
      app.quit()
    }, 450)
    return { success: true }
  })
}
