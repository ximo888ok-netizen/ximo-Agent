import { ipcRenderer } from 'electron'
import type { Mode, Skill } from '../types'

export interface MountedFolderStat {
  indexedAt: number
  fileCount: number
  chunkCount: number
}

export interface RouterTelemetryStats {
  totalRouted: number
  flashOffloaded: number
  proEscalated: number
  privacyLocal: number
  failoverCount: number
  estimatedSavedCny: number
  recent: Array<{
    timestamp: number
    category: string
    fromModel: string
    toModel: string
    providerName: string
    reason: string
    estimatedSavedCny: number
  }>
}

/** 2026 创新能力 API（混合技能编译 / 本地记忆湖 / 智能路由遥测） */
export const innovationsApi = {
  compileHybridSkill: (skillId: string): Promise<{ success: boolean; skill?: Skill; skillMarkdown?: string; error?: string }> =>
    ipcRenderer.invoke('skills:compileHybrid', skillId),

  memoryLake: {
    listFolders: (): Promise<{ folders: string[]; stats: Record<string, MountedFolderStat> }> =>
      ipcRenderer.invoke('memory-lake:folders:list'),
    addFolder: (folderPath: string): Promise<{ success: boolean; folders: string[]; stats: Record<string, MountedFolderStat>; error?: string }> =>
      ipcRenderer.invoke('memory-lake:folders:add', folderPath),
    removeFolder: (folderPath: string): Promise<{ success: boolean; folders: string[]; stats: Record<string, MountedFolderStat> }> =>
      ipcRenderer.invoke('memory-lake:folders:remove', folderPath),
    reindexFolders: (): Promise<{ success: boolean; folders: string[]; stats: Record<string, MountedFolderStat> }> =>
      ipcRenderer.invoke('memory-lake:folders:reindex'),
    listFacts: (mode: Mode): Promise<Array<{ id: string; layer: string; content: string; hits: number; updatedAt: number }>> =>
      ipcRenderer.invoke('memory-lake:facts:list', mode),
    deleteFact: (mode: Mode, id: string): Promise<boolean> =>
      ipcRenderer.invoke('memory-lake:facts:delete', mode, id),
  },

  router: {
    getStats: (): Promise<RouterTelemetryStats> => ipcRenderer.invoke('router:stats'),
    resetStats: (): Promise<RouterTelemetryStats> => ipcRenderer.invoke('router:resetStats'),
  },

  evolution: {
    status: (): Promise<{
      totalEpisodes: number
      pendingEpisodes: number
      activeFacts: number
      distilledSkills: number
      lastRunAt: number | null
      running: boolean
    }> => ipcRenderer.invoke('evolution:status'),
    runNow: (): Promise<{
      ran: boolean
      distilledSkillsAdded: number
      factsAdded: number
      factsSuperseded: number
      reason?: string
    }> => ipcRenderer.invoke('evolution:runNow'),
    listEpisodes: (): Promise<Array<{
      id: string
      timestamp: number
      mode: Mode
      task: string
      rounds: number
      toolsUsed: string[]
      errorsRecovered: string[]
      outcomeSummary: string
      consolidated?: boolean
    }>> => ipcRenderer.invoke('evolution:listEpisodes'),
    listFacts: (): Promise<Array<{
      id: string
      mode: Mode
      subject: string
      content: string
      validFrom: number
      supersededAt?: number
      confidence: number
    }>> => ipcRenderer.invoke('evolution:listFacts'),
  },
}
