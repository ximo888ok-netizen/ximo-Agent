import type { ModelId } from './types'

/**
 * 内置 DeepSeek 模型 ID — 唯一来源
 *
 * 注意：这两个 ID 会作为请求体的 `model` 字段原样发给 API，
 * 改名等同于改请求参数，必须与 DeepSeek 侧的模型名一致。
 *
 * - `deepseek-v4-pro`   旗舰版 · 深度推理
 * - `deepseek-flash`    V4.1-Flash-1214 · 原生多模态 · 原生并行工具调用 · 长程 Computer Use
 */
export const DS_MODEL_PRO: ModelId = 'deepseek-v4-pro'
export const DS_MODEL_FLASH: ModelId = 'deepseek-flash'

/** 当前内置 Flash 权重版本标识（2026-12-14） */
export const DS_FLASH_BUILD = 'V4.1-Flash-1214'

/**
 * 历史/别名模型 ID → 现行 API 模型 ID
 *
 * 用户设置文件或外部配置可能存着旧 ID 或带版本号的别名，统一归一化为现行 API ID。
 */
const LEGACY_MODEL_IDS: Record<string, ModelId> = {
  'deepseek-v4-flash': DS_MODEL_FLASH,
  'deepseek-v4.1-flash': DS_MODEL_FLASH,
  'deepseek-v4.1-flash-1214': DS_MODEL_FLASH,
}

/** 把历史/别名模型 ID 归一化为现行 ID（非历史 ID 原样返回） */
export function normalizeModelId(model: string | undefined): ModelId | undefined {
  if (!model) return undefined
  return LEGACY_MODEL_IDS[model] ?? model
}

/**
 * 判断模型是否具备原生多模态图像理解能力（可直接在 user 消息中接收 image_url）。
 * `deepseek-flash`（DeepSeek-V4.1-Flash-1214）为原生多模态模型，Computer Use 截图可直接送入模型视觉通道。
 */
export function isNativeMultimodalModel(model: string | undefined): boolean {
  return normalizeModelId(model) === DS_MODEL_FLASH
}

/**
 * 判断内置模型是否具备原生并行工具调用能力。
 * DeepSeek-V4.1-Flash-1214（`deepseek-flash`）与 V4 Pro 均原生支持单轮多工具并行下发。
 */
export function supportsParallelToolCalls(model: string | undefined): boolean {
  const normalized = normalizeModelId(model)
  return normalized === DS_MODEL_FLASH || normalized === DS_MODEL_PRO
}

/**
 * 完整展示名。
 * 非内置模型（自定义服务商的模型名）原样返回 —— 不再用 `includes('pro')` 猜测，
 * 那种写法会把 `gpt-4o` 这类模型显示成「V4-Flash」。
 */
export function getModelLabel(model: string | undefined): string {
  if (!model) return ''
  if (model === DS_MODEL_PRO) return 'DeepSeek V4 Pro'
  if (model === DS_MODEL_FLASH) return 'DeepSeek Flash'
  return model
}

/** 短标签 — 输入区与会话头部的小胶囊用 */
export function getModelShortLabel(model: string | undefined): string {
  if (!model) return ''
  if (model === DS_MODEL_PRO) return 'V4 Pro'
  if (model === DS_MODEL_FLASH) return 'Flash'
  return model
}
