import { ipcMain, BrowserWindow } from 'electron'
import { transcribeLocal, releaseTranscriber } from './stt-local'
import { synthesize, listVoices } from './edge-tts'

/** 向所有存活渲染窗口广播语音事件（避免多窗口/Overlay 存在时 windows[0] 命中非主窗口） */
function sendToRenderer(channel: string, data: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, data)
  }
}

/** 注册语音 IPC handlers */
export function registerVoiceHandlers(): void {
  // 转写音频 — 接收渲染进程解码后的 PCM 数据，本地 Whisper 推理
  ipcMain.handle('voice:transcribe', async (_event, pcm: Float32Array, sampleRate: number) => {
    const result = await transcribeLocal(pcm, sampleRate)
    if (result.error) sendToRenderer('voice:error', { message: result.error })
    return { text: result.text, error: result.error }
  })

  // Edge TTS — 合成语音
  ipcMain.handle('voice:tts:synthesize', async (_event, text: string, voiceName: string) => {
    try {
      const buffer = await synthesize(text, voiceName)
      return { buffer, error: null }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return { buffer: null, error: msg }
    }
  })

  // Edge TTS — 获取可用音色列表
  ipcMain.handle('voice:tts:voices', async () => {
    return await listVoices()
  })

  // 释放已加载的 Whisper 模型（关闭语音讨论时回收内存）
  ipcMain.handle('voice:stt:release', async () => {
    return { released: await releaseTranscriber() }
  })
}
