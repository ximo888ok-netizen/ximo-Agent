/**
 * 系统相关 IPC 处理器 — 操控电脑（pi-computer-use）Helper 状态 / 启停与终端命令执行
 */

import { ipcMain } from 'electron'

export function registerComputerUseHandlers(): void {
  // ---------- pi-computer-use Helper 状态查询 ----------
  ipcMain.handle('pi-helper:status', async () => {
    const { piBridge, WINDOWS_HELPER_PATH } = await import('@main/tools/ComputerUse/PiBridge')
    try {
      await piBridge.ensureReady()
      return { ready: true, path: WINDOWS_HELPER_PATH }
    } catch (e) {
      return { ready: false, error: (e as Error).message, path: WINDOWS_HELPER_PATH }
    }
  })

  // ---------- 终端命令执行 ----------
  ipcMain.handle('terminal:execute', async (_event, command: string, cwd?: string) => {
    const { spawn } = await import('child_process')
    const isWin = process.platform === 'win32'
    const shell = isWin ? 'powershell.exe' : '/bin/sh'
    const shellArgs = isWin ? ['-NoProfile', '-Command', command] : ['-c', command]
    return new Promise((resolve) => {
      const child = spawn(shell, shellArgs, {
        cwd: cwd || undefined,
        windowsHide: true,
        timeout: 30000
      })
      let stdout = ''
      let stderr = ''
      child.stdout?.on('data', (data: Buffer) => { stdout += data.toString('utf-8') })
      child.stderr?.on('data', (data: Buffer) => { stderr += data.toString('utf-8') })
      child.on('close', (exitCode: number | null) => {
        const code = exitCode ?? 0
        resolve({
          stdout: stdout || '',
          stderr: stderr || (code !== 0 ? `Command exited with code ${code}` : ''),
          exitCode: code
        })
      })
      child.on('error', (err: Error) => {
        resolve({
          stdout: stdout || '',
          stderr: stderr || err.message,
          exitCode: 1
        })
      })
    })
  })

  // ---------- 操控电脑（原生 Rust 引擎优先 + PiBridge 兼容兜底）启停 ----------
  ipcMain.handle('computer-use:start', async () => {
    const { desktopEngineBridge } = await import('@main/tools/ComputerUse/DesktopEngineBridge')
    const { piBridge } = await import('@main/tools/ComputerUse/PiBridge')
    let nativeReady = false
    if (desktopEngineBridge.hasBinary()) {
      nativeReady = await desktopEngineBridge.ensureReady().catch(() => false)
    }
    let piReady = false
    let piErr = ''
    try {
      await piBridge.ensureReady()
      piReady = true
    } catch (e) {
      piErr = (e as Error).message
    }
    if (nativeReady || piReady) {
      return {
        success: true,
        running: true,
        engine: nativeReady ? 'ximo-desktop-engine' : 'pi-bridge',
      }
    }
    return {
      success: false,
      running: false,
      error: piErr || '桌面引擎与 Windows Helper 均不可用，请检查安装包 prebuilt/win-x64 目录',
    }
  })
  ipcMain.handle('computer-use:stop', async () => {
    try {
      const { desktopEngineBridge } = await import('@main/tools/ComputerUse/DesktopEngineBridge')
      await desktopEngineBridge.releaseAll().catch(() => {})
      desktopEngineBridge.dispose()
      const { piBridge } = await import('@main/tools/ComputerUse/PiBridge')
      piBridge.dispose()
      const { appIsolationManager } = await import('@main/tools/ComputerUse/AppIsolation/AppIsolationManager')
      await appIsolationManager.releaseAll().catch(() => {})
      const { computerOverlay } = await import('@main/ComputerOverlay/overlay-manager')
      void computerOverlay.hide()
      return { success: true, running: false }
    } catch {
      return { success: true, running: false }
    }
  })
  ipcMain.handle('computer-use:status', async () => {
    const { desktopEngineBridge } = await import('@main/tools/ComputerUse/DesktopEngineBridge')
    const { piBridge } = await import('@main/tools/ComputerUse/PiBridge')
    return {
      running: desktopEngineBridge.ready || piBridge.ready,
      engine: desktopEngineBridge.ready ? 'ximo-desktop-engine' : (piBridge.ready ? 'pi-bridge' : 'none'),
    }
  })
  ipcMain.handle('computer-use:diagnose', async () => {
    const { desktopEngineBridge, DESKTOP_ENGINE_PATH } = await import('@main/tools/ComputerUse/DesktopEngineBridge')
    const { piBridge, WINDOWS_HELPER_PATH } = await import('@main/tools/ComputerUse/PiBridge')

    // 优先诊断常驻原生 Rust 引擎
    if (desktopEngineBridge.hasBinary()) {
      try {
        const ok = await desktopEngineBridge.ensureReady()
        if (ok) {
          const res = await desktopEngineBridge.command<{ windows?: Array<{ title?: string }> }>('list_windows', {}, 6_000)
          const titles = (res?.windows ?? []).map((w) => String(w?.title || '')).filter(Boolean)
          return {
            running: true,
            helperPath: DESKTOP_ENGINE_PATH,
            windowCount: titles.length,
            sampleWindows: titles.slice(0, 6),
          }
        }
      } catch { /* 回退诊断 PiBridge */ }
    }

    try {
      await piBridge.ensureReady()
      const roots = await piBridge.command<{ roots?: Array<{ title?: string }> }>('listRoots', {}, 8_000)
      const titles = (roots?.roots ?? []).map((r) => String(r?.title || '')).filter(Boolean)
      return {
        running: true,
        helperPath: WINDOWS_HELPER_PATH,
        windowCount: titles.length,
        sampleWindows: titles.slice(0, 6),
      }
    } catch (e) {
      return {
        running: false,
        helperPath: WINDOWS_HELPER_PATH,
        windowCount: 0,
        sampleWindows: [],
        error: (e as Error).message,
      }
    }
  })
  ipcMain.handle('computer-use:emergency-stop', async () => {
    try {
      const { sessionControllers, getDefaultController, setDefaultController } = await import('./chat-stream-handlers')
      for (const ctrl of sessionControllers.values()) ctrl.abort()
      sessionControllers.clear()
      const defCtrl = getDefaultController()
      if (defCtrl) {
        defCtrl.abort()
        setDefaultController(null)
      }
      const { desktopEngineBridge } = await import('@main/tools/ComputerUse/DesktopEngineBridge')
      await desktopEngineBridge.releaseAll().catch(() => {})
      desktopEngineBridge.dispose()
      const { piBridge } = await import('@main/tools/ComputerUse/PiBridge')
      piBridge.dispose()
      const { appIsolationManager } = await import('@main/tools/ComputerUse/AppIsolation/AppIsolationManager')
      await appIsolationManager.releaseAll().catch(() => {})
      const { computerOverlay } = await import('@main/ComputerOverlay/overlay-manager')
      void computerOverlay.hide()
      return { success: true, running: false }
    } catch {
      return { success: true, running: false }
    }
  })
  ipcMain.handle('computer-use:preview-overlay', async () => {
    const { computerOverlay } = await import('@main/ComputerOverlay/overlay-manager')
    return computerOverlay.previewDemo()
  })

  // ---------- 电脑历史记录（屏幕活动时间线与权限管理） ----------
  ipcMain.handle('computer-history:getState', async () => {
    const { computerHistoryStore } = await import('@main/ComputerHistory/history-store')
    return computerHistoryStore.getState()
  })
  ipcMain.handle('computer-history:updateConfig', async (_event, patch: Record<string, unknown>) => {
    const { computerHistoryStore } = await import('@main/ComputerHistory/history-store')
    return computerHistoryStore.updateConfig(patch)
  })
  ipcMain.handle('computer-history:togglePause', async () => {
    const { computerHistoryStore } = await import('@main/ComputerHistory/history-store')
    return computerHistoryStore.togglePause()
  })
  ipcMain.handle('computer-history:captureNow', async () => {
    const { computerHistoryStore } = await import('@main/ComputerHistory/history-store')
    return computerHistoryStore.captureOnce(true)
  })
  ipcMain.handle('computer-history:clear', async (_event, range: '1h' | 'today' | 'all') => {
    const { computerHistoryStore } = await import('@main/ComputerHistory/history-store')
    return computerHistoryStore.clearHistory(range)
  })
  ipcMain.handle('computer-history:deleteEntry', async (_event, id: string) => {
    const { computerHistoryStore } = await import('@main/ComputerHistory/history-store')
    return computerHistoryStore.deleteEntry(id)
  })
  ipcMain.handle('computer-history:buildAskPrompt', async (_event, entryId?: string) => {
    const { computerHistoryStore } = await import('@main/ComputerHistory/history-store')
    return computerHistoryStore.buildAskPrompt(entryId)
  })

  // ---------- Windows 独立应用隔离舱（不抢屏后台截取与操作） ----------
  ipcMain.handle('app-isolation:listWindows', async () => {
    const { appIsolationManager } = await import('@main/tools/ComputerUse/AppIsolation/AppIsolationManager')
    return appIsolationManager.listWindows()
  })
  ipcMain.handle('app-isolation:getSessions', async () => {
    const { appIsolationManager } = await import('@main/tools/ComputerUse/AppIsolation/AppIsolationManager')
    return appIsolationManager.getSessions()
  })
  ipcMain.handle('app-isolation:attach', async (_event, query: string, mode?: 'background-zorder' | 'offscreen-park') => {
    const { appIsolationManager } = await import('@main/tools/ComputerUse/AppIsolation/AppIsolationManager')
    return appIsolationManager.attach(query, mode ?? 'background-zorder')
  })
  ipcMain.handle('app-isolation:launch', async (_event, executable: string, args?: string[], mode?: 'background-zorder' | 'offscreen-park') => {
    const { appIsolationManager } = await import('@main/tools/ComputerUse/AppIsolation/AppIsolationManager')
    return appIsolationManager.launchIsolated(executable, args ?? [], mode ?? 'background-zorder')
  })
  ipcMain.handle('app-isolation:capture', async (_event, target?: string) => {
    const { appIsolationManager } = await import('@main/tools/ComputerUse/AppIsolation/AppIsolationManager')
    return appIsolationManager.capture(target)
  })
  ipcMain.handle('app-isolation:release', async (_event, target?: string) => {
    const { appIsolationManager } = await import('@main/tools/ComputerUse/AppIsolation/AppIsolationManager')
    return appIsolationManager.release(target)
  })
  ipcMain.handle('app-isolation:releaseAll', async () => {
    const { appIsolationManager } = await import('@main/tools/ComputerUse/AppIsolation/AppIsolationManager')
    return appIsolationManager.releaseAll()
  })
}
