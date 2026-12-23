/**
 * evolution-handlers — Sleep-Time Compute 自进化记忆与技能蒸馏 IPC 处理器
 */
import { ipcMain } from 'electron'
import { sleepTimeEngine } from '@main/evolution/SleepTimeEngine'

export function registerEvolutionHandlers(): void {
  ipcMain.handle('evolution:status', () => sleepTimeEngine.getStatus())
  ipcMain.handle('evolution:runNow', () => sleepTimeEngine.runConsolidationNow(true))
  ipcMain.handle('evolution:listEpisodes', () => sleepTimeEngine.loadEpisodes())
  ipcMain.handle('evolution:listFacts', () => sleepTimeEngine.loadBiTemporalFacts())
}
