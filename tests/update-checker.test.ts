import { describe, it, expect } from 'vitest'
import { compareSemver, extractVersionInfo, type ReleaseInfo } from '@main/ipc/update-handlers'
import { shouldPromptUpdate } from '@renderer/components/UpdateModal'

describe('自动检测新版本：SemVer 严格比较与弹窗触发策略', () => {
  it('compareSemver 精准区分大小版本、两位/三位版本号与预发布版，绝不误降级', () => {
    expect(compareSemver('1.5.1', '1.5.0')).toBeGreaterThan(0)
    expect(compareSemver('v1.10.0', '1.9.9')).toBeGreaterThan(0)
    expect(compareSemver('2.0.0', '1.9.9')).toBeGreaterThan(0)
    expect(compareSemver('1.6.0', '1.6.0-beta.1')).toBeGreaterThan(0)

    expect(compareSemver('1.5.0', '1.5.0')).toBe(0)
    expect(compareSemver('v1.5.0', '1.5.0')).toBe(0)

    // 关键回归：远端旧版（如 1.3.2）绝不触发对本地新版（1.5.0）的更新提醒
    expect(compareSemver('1.3.2', '1.5.0')).toBeLessThan(0)
    expect(compareSemver('1.5.0-beta.1', '1.5.0')).toBeLessThan(0)
  })

  it('extractVersionInfo 过滤旧版、优先挑选 .exe 安装包并提取更新日志', () => {
    const oldRelease: ReleaseInfo = {
      tag_name: 'v1.3.2',
      html_url: 'https://github.com/example/releases/tag/v1.3.2',
      body: '旧版说明',
    }
    expect(extractVersionInfo(oldRelease, '1.5.0')).toBeNull()

    const newerRelease: ReleaseInfo = {
      tag_name: 'v1.6.0',
      name: 'XimoAgent v1.6.0',
      body: '### 新特性\n- 内置 PowerShell 7\n- 多会话后台并发',
      published_at: '2026-12-22T08:00:00Z',
      html_url: 'https://github.com/example/releases/tag/v1.6.0',
      assets: [
        { name: 'latest.yml', browser_download_url: 'https://cdn/latest.yml', size: 320 },
        { name: 'XimoAgent-Setup-1.6.0.exe', browser_download_url: 'https://cdn/XimoAgent-Setup-1.6.0.exe', size: 120_000_000 },
      ],
    }

    const info = extractVersionInfo(newerRelease, '1.5.0')
    expect(info).not.toBeNull()
    expect(info?.latestVersion).toBe('1.6.0')
    expect(info?.fileName).toBe('XimoAgent-Setup-1.6.0.exe')
    expect(info?.downloadUrl).toBe('https://cdn/XimoAgent-Setup-1.6.0.exe')
    expect(info?.releaseNotes).toContain('内置 PowerShell 7')
  })

  it('shouldPromptUpdate 遵守开关与「忽略此版本」策略，更高版本仍会提醒', () => {
    expect(shouldPromptUpdate('1.6.0', true, undefined)).toBe(true)
    expect(shouldPromptUpdate('1.6.0', undefined, undefined)).toBe(true)
    expect(shouldPromptUpdate('1.6.0', false, undefined)).toBe(false)
    expect(shouldPromptUpdate('1.6.0', true, '1.6.0')).toBe(false)
    expect(shouldPromptUpdate('1.6.1', true, '1.6.0')).toBe(true)
  })
})
