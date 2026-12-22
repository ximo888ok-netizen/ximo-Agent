/**
 * 2026 创新能力 IPC 处理器：
 * - 混合自愈技能编译（skills:compileHybrid）
 * - 本地智能体记忆湖挂载目录与四层事实（memory-lake:*）
 * - 国产多模型智能路由与容灾遥测（router:*）
 */

import { ipcMain } from 'electron'
import type { Mode } from '@shared/types'
import { loadSettings, saveSettings } from '@main/store'
import { loadSkills, saveSkills } from '@main/SkillStore'
import { compileRecordedSkill } from '@main/tools/Skill/hybrid-skill-compiler'
import { NetworkCaptureTool } from '@main/tools/Network/NetworkCaptureTool'
import {
  getMountedFolderStats,
  indexMountedFolder,
  reindexAllMountedFolders,
  removeMountedFolderIndex,
} from '@main/MemoryLake/folder-indexer'
import { deleteMemoryFact, loadMemoryFacts } from '@main/MemoryLake/memory-lake'
import { getRouterStats, resetRouterStats } from '@main/deepseek/router-telemetry'

export function registerInnovationHandlers(): void {
  // 1. 混合自愈技能编译
  ipcMain.handle('skills:compileHybrid', async (_event, skillId: string) => {
    const skills = await loadSkills()
    const idx = skills.findIndex((s) => s.id === skillId)
    if (idx === -1) return { success: false, error: '未找到目标技能' }

    const skill = skills[idx]
    const compiled = await compileRecordedSkill({
      name: skill.name,
      description: skill.description,
      startUrl: skill.startUrl,
      steps: skill.steps,
      capturedRequests: NetworkCaptureTool.requests,
    })

    skills[idx] = {
      ...skill,
      hybridSpec: compiled.spec,
      compiledSkillMd: compiled.skillMd,
      updatedAt: Date.now(),
    }
    await saveSkills(skills)
    return { success: true, skill: skills[idx], skillMarkdown: compiled.skillMd }
  })

  // 2. 本地智能体记忆湖：文件夹挂载与增量索引
  ipcMain.handle('memory-lake:folders:list', async () => {
    const settings = await loadSettings()
    const folders = settings.memoryLakeFolders ?? []
    const stats = await getMountedFolderStats()
    return { folders, stats }
  })

  ipcMain.handle('memory-lake:folders:add', async (_event, folderPath: string) => {
    const clean = folderPath.trim()
    if (!clean) return { success: false, error: '目录路径为空' }
    const settings = await loadSettings()
    const folders = Array.from(new Set([...(settings.memoryLakeFolders ?? []), clean]))
    await saveSettings({ ...settings, memoryLakeFolders: folders })
    const result = await indexMountedFolder(clean)
    const stats = await getMountedFolderStats()
    return { success: true, folders, stats, result }
  })

  ipcMain.handle('memory-lake:folders:remove', async (_event, folderPath: string) => {
    const settings = await loadSettings()
    const folders = (settings.memoryLakeFolders ?? []).filter((f) => f !== folderPath)
    await saveSettings({ ...settings, memoryLakeFolders: folders })
    await removeMountedFolderIndex(folderPath)
    const stats = await getMountedFolderStats()
    return { success: true, folders, stats }
  })

  ipcMain.handle('memory-lake:folders:reindex', async () => {
    const settings = await loadSettings()
    const folders = settings.memoryLakeFolders ?? []
    const summary = await reindexAllMountedFolders(folders)
    const stats = await getMountedFolderStats()
    return { success: true, folders, stats, summary }
  })

  ipcMain.handle('memory-lake:facts:list', async (_event, mode: Mode) => {
    return loadMemoryFacts(mode)
  })

  ipcMain.handle('memory-lake:facts:delete', async (_event, mode: Mode, id: string) => {
    return deleteMemoryFact(mode, id)
  })

  // 3. 国产多模型智能路由遥测
  ipcMain.handle('router:stats', () => getRouterStats())
  ipcMain.handle('router:resetStats', () => resetRouterStats())
}
