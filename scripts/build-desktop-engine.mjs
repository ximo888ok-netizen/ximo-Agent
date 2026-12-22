/**
 * 构建 Ximo-Agent 原生 Rust 桌面操控引擎（纯电脑操控，零语音依赖）
 * 输出到 prebuilt/win-x64/ximo-desktop-engine.exe，供 DesktopEngineBridge 自动部署使用。
 */
import { execFileSync } from 'child_process'
import { copyFileSync, existsSync, mkdirSync } from 'fs'
import { dirname, join, resolve } from 'path'
import { fileURLToPath } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const rootDir = resolve(__dirname, '..')
const crateDir = join(rootDir, 'native', 'ximo-desktop-engine')
const outDir = join(rootDir, 'prebuilt', 'win-x64')
const targetExe = join(crateDir, 'target', 'release', 'ximo-desktop-engine.exe')
const destExe = join(outDir, 'ximo-desktop-engine.exe')

if (process.platform !== 'win32') {
  console.log('[engine:build] 非 Windows 平台，跳过 ximo-desktop-engine.exe 编译。')
  process.exit(0)
}

console.log('[engine:build] 正在编译 native/ximo-desktop-engine (release)...')
execFileSync('cargo', ['build', '--release'], {
  cwd: crateDir,
  stdio: 'inherit',
})

if (!existsSync(targetExe)) {
  throw new Error(`编译产物不存在: ${targetExe}`)
}

mkdirSync(outDir, { recursive: true })
copyFileSync(targetExe, destExe)
console.log(`[engine:build] ✅ 已输出至 ${destExe}`)
