import { join } from 'path'
import { mkdir, readFile, rename, unlink, writeFile } from 'fs/promises'
import type { AppSettings, Conversation, Mode } from '@shared/types'
import { normalizeModelId } from '@shared/models'
import { DEFAULT_SETTINGS } from './constants'
import { settingsFile, conversationsFile, memoryDir } from './paths'
import { ensureDir, ensureDirPath } from './ensureDir'
import { loadEncryptedFields, saveEncryptedFields } from './secure-storage'

/** 原子写入：先写临时文件再 rename 覆盖；Windows 遇并发/杀软锁文件报 EPERM/EBUSY 时自动重试并回退直写 */
async function atomicWriteFile(filePath: string, content: string): Promise<void> {
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`
  await writeFile(tmpPath, content, 'utf-8')
  try {
    await rename(tmpPath, filePath)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY') {
      await new Promise((r) => setTimeout(r, 30))
      try {
        await rename(tmpPath, filePath)
        return
      } catch {
        await writeFile(filePath, content, 'utf-8')
        await unlink(tmpPath).catch(() => {})
        return
      }
    }
    await unlink(tmpPath).catch(() => {})
    throw err
  }
}

// ---------- 设置 ----------

export async function loadSettings(): Promise<AppSettings> {
  try {
    await ensureDir()
    const raw = await readFile(settingsFile, 'utf-8')
    const parsed = JSON.parse(raw)
    // 合并加密字段（覆盖明文，优先级更高）
    const encrypted = loadEncryptedFields()
    const merged: AppSettings = { ...DEFAULT_SETTINGS, ...parsed, ...encrypted }
    const isBuiltinDeepSeek = (merged.activeProviderId ?? 'deepseek') === 'deepseek'
    // 仅内置 DeepSeek 迁移历史模型 ID（deepseek-v4-flash → deepseek-flash）；
    // 第三方/中转服务商必须严格保留其 /v1/models 返回的原始模型名（例如 deepseek-v4.1-flash）。
    return {
      ...merged,
      model: isBuiltinDeepSeek ? (normalizeModelId(merged.model) ?? merged.model) : merged.model,
      subAgentModel: isBuiltinDeepSeek ? (normalizeModelId(merged.subAgentModel) ?? merged.subAgentModel) : merged.subAgentModel,
    }
  } catch (e) {
    // 首次运行（文件尚不存在）是预期路径，静默兜底为默认值；
    // 其他错误（JSON 损坏 / 权限）才值得告警——否则每次首启都刷一堆假错误
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') console.error('加载设置失败：', e)
  }
  return { ...DEFAULT_SETTINGS }
}

export async function saveSettings(settings: AppSettings): Promise<boolean> {
  try {
    await ensureDir()
    // 加密敏感字段并写入 secure.enc
    // AppSettings 是具名字段接口（无索引签名），转 Record 需要经 unknown 中转
    saveEncryptedFields(settings as unknown as Record<string, unknown>)
    // settings.json 仍然保存完整数据（含明文），保持向后兼容
    // 安全提升：safeStorage 可用时从 settings.json 中擦除敏感字段
    //
    // ⚠ 主机运行时（XIMO_HOST_RUNTIME=1）**不做动态 import('electron')**：
    //   electron-shim 的 Module._resolveFilename 钩子只接管 CJS require，而这里的
    //   动态 import 走 ESM 解析（esbuild CJS 产物里是 import() 调用）→ 解析失败抛
    //   ERR_MODULE_NOT_FOUND。该异常会被下方 catch 吞掉，导致**整个 saveSettings
    //   提前返回、settings.json 根本没写入**（CI 串口日志实测）。
    //   主机侧语义明确：无真实 safeStorage（shim 恒报不可用）→ 直接走脱敏分支。
    const isHostRuntime = process.env.XIMO_HOST_RUNTIME === '1'
    const isEncAvailable = isHostRuntime
      ? false
      : await import('electron').then((m) => m.safeStorage?.isEncryptionAvailable?.() ?? false).catch(() => false)
    if (isEncAvailable) {
      const redacted = { ...settings }
      // 敏感字段已加密到 secure.enc，settings.json 中置空
      if (redacted.apiKey) redacted.apiKey = ''
      if (redacted.visionApiKey) redacted.visionApiKey = ''
      if (redacted.sttApiKey) redacted.sttApiKey = ''
      if (redacted.hostToken) redacted.hostToken = ''
      await atomicWriteFile(settingsFile, JSON.stringify(redacted, null, 2))
    } else {
      // safeStorage 不可用的两条路径：
      //  - 主机运行时（XIMO_HOST_RUNTIME=1）：显式脱敏，敏感字段不落盘（见上方说明）
      //  - Electron 主进程无 safeStorage 的环境：保持原行为（完整写入）
      if (isHostRuntime) {
        const redacted = { ...settings }
        if (redacted.apiKey) redacted.apiKey = ''
        if (redacted.visionApiKey) redacted.visionApiKey = ''
        if (redacted.sttApiKey) redacted.sttApiKey = ''
        if (redacted.hostToken) redacted.hostToken = ''
        await atomicWriteFile(settingsFile, JSON.stringify(redacted, null, 2))
      } else {
        await atomicWriteFile(settingsFile, JSON.stringify(settings, null, 2))
      }
    }
    return true
  } catch (e) {
    console.error('保存设置失败：', e)
    return false
  }
}

// ---------- 会话 ----------

let saveConvTimer: ReturnType<typeof setTimeout> | null = null
let saveConvMaxTimer: ReturnType<typeof setTimeout> | null = null
let pendingConversations: Conversation[] | null = null
// 跟踪上一次未决的 resolve — 新调用取代旧调用时立即 resolve 旧的，避免 Promise 泄漏
let pendingResolve: (() => void) | null = null

// 防抖窗口：500ms 内多次调用合并为一次磁盘写入
const SAVE_DEBOUNCE_MS = 500
// maxWait 兜底：高频连续调用（流式每 chunk 触发）时，最多 5s 必须落盘一次，
// 避免 Promise 被无限推迟 resolve（崩溃/断电时丢失最近数据）
const SAVE_MAX_WAIT_MS = 5000

let writeChain: Promise<void> = Promise.resolve()

/** 实际执行磁盘写入 — 串行化原子写入，避免并发覆盖或半截 JSON 损坏 */
function doWriteConversations(): Promise<void> {
  const data = pendingConversations
  pendingConversations = null
  if (!data) return writeChain
  const task = writeChain.then(async () => {
    try {
      await ensureDir()
      await atomicWriteFile(conversationsFile, JSON.stringify(data, null, 2))
    } catch (e) {
      console.error('保存会话失败：', e)
    }
  })
  writeChain = task.catch(() => {})
  return task
}

/** 清除所有待处理的定时器 */
function clearConvTimers(): void {
  if (saveConvTimer !== null) { clearTimeout(saveConvTimer); saveConvTimer = null }
  if (saveConvMaxTimer !== null) { clearTimeout(saveConvMaxTimer); saveConvMaxTimer = null }
}

export async function loadConversations(): Promise<Conversation[]> {
  try {
    await ensureDir()
    const raw = await readFile(conversationsFile, 'utf-8')
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') console.error('加载会话失败：', e)
  }
  return []
}

export async function saveConversations(conversations: Conversation[]): Promise<void> {
  pendingConversations = conversations
  // 清除已有的防抖定时器（保留 maxWait 定时器）
  if (saveConvTimer !== null) clearTimeout(saveConvTimer)
  // 新调用取代旧调用时，立即 resolve 上一次未决的 Promise，避免泄漏
  if (pendingResolve) { const prev = pendingResolve; pendingResolve = null; prev() }
  // 首次调用时启动 maxWait 兜底定时器 — 高频场景下确保最多 5s 落盘一次
  if (saveConvMaxTimer === null) {
    saveConvMaxTimer = setTimeout(async () => {
      saveConvMaxTimer = null
      if (saveConvTimer !== null) { clearTimeout(saveConvTimer); saveConvTimer = null }
      // 先落盘再 resolve — 提前 resolve 会让调用方 await 返回时文件尚未写入（竞态）
      await doWriteConversations()
      if (pendingResolve) { const r = pendingResolve; pendingResolve = null; r() }
    }, SAVE_MAX_WAIT_MS)
  }
  return new Promise((resolve) => {
    pendingResolve = resolve
    saveConvTimer = setTimeout(async () => {
      saveConvTimer = null
      if (saveConvMaxTimer !== null) { clearTimeout(saveConvMaxTimer); saveConvMaxTimer = null }
      // 写盘完成后才 resolve：此前在 await 前调用 r() 会让 saveConversations 的
      // Promise 提前完成，调用方紧接着读文件会拿到旧数据（并行负载下必现）
      if (pendingResolve === resolve) pendingResolve = null
      await doWriteConversations()
      resolve()
    }, SAVE_DEBOUNCE_MS)
  })
}

/** 立即刷新待写入的会话数据（应用退出前调用） */
export async function flushSaveConversations(): Promise<void> {
  clearConvTimers()
  if (pendingResolve) { const r = pendingResolve; pendingResolve = null; r() }
  await doWriteConversations()
}

// ---------- 模式记忆 ----------

/** 加载指定模式的记忆内容（Markdown 纯文本） */
export async function loadMemory(mode: Mode): Promise<string> {
  try {
    await ensureDirPath(memoryDir)
    return await readFile(join(memoryDir, `${mode}.md`), 'utf-8')
  } catch {
    // 文件不存在时返回空字符串
    return ''
  }
}

/** 保存指定模式的记忆内容 */
export async function saveMemory(mode: Mode, content: string): Promise<void> {
  try {
    await ensureDirPath(memoryDir)
    await writeFile(join(memoryDir, `${mode}.md`), content, 'utf-8')
  } catch (e) {
    console.error('保存记忆失败：', e)
  }
}
