/**
 * ArtifactCard — 最终回答底部的交付产物操作卡（借鉴 Claude Artifacts / 扣子空间 / Kimi OK Computer）
 *
 * 自动从一轮已完成的工具调用（office_docs / file_write / ui_generate）提取交付文件：
 * - 独立呈现在最终回答正文下方，不藏在折叠过程区里
 * - 按文件类型显示语义图标（Word/Excel/PPT/HTML/代码/图片）+ 文件名 + 路径 + 复制路径/打开操作
 */

import { memo, useState } from 'react'
import { FileText, FileSpreadsheet, Presentation, FileCode2, Globe, Image as ImageIcon, Check, Copy, Sparkles } from 'lucide-react'
import type { TranscriptItem } from '@renderer/lib/transcriptTypes'

export interface TurnArtifact {
  id: string
  fileName: string
  filePath: string
  kind: 'doc' | 'sheet' | 'slide' | 'html' | 'image' | 'code'
  badge: string
}

const ARTIFACT_TOOLS = new Set(['file_write', 'office_docs', 'ui_generate'])

function classifyArtifact(filePath: string, toolName: string): { kind: TurnArtifact['kind']; badge: string } {
  const lower = filePath.toLowerCase()
  if (/\.(docx?|rtf|pdf|md)$/.test(lower)) return { kind: 'doc', badge: lower.endsWith('.pdf') ? 'PDF' : lower.endsWith('.md') ? 'MD' : 'WORD' }
  if (/\.(xlsx?|csv)$/.test(lower)) return { kind: 'sheet', badge: 'EXCEL' }
  if (/\.(pptx?)$/.test(lower)) return { kind: 'slide', badge: 'PPT' }
  if (/\.(html?|htm)$/.test(lower) || toolName === 'ui_generate') return { kind: 'html', badge: 'HTML' }
  if (/\.(png|jpe?g|webp|svg|gif)$/.test(lower)) return { kind: 'image', badge: 'IMG' }
  const ext = lower.split('.').pop()
  return { kind: 'code', badge: ext && ext.length <= 5 ? ext.toUpperCase() : 'FILE' }
}

/** 过滤模型执行过程中的临时探测脚本（如 .tmp_inspect_db.py / C:\temp\...），避免误判为交付产物 */
function isTempScratchFile(filePath: string, fileName: string): boolean {
  const lowerName = fileName.toLowerCase()
  const lowerPath = filePath.replace(/\\/g, '/').toLowerCase()
  if (lowerName.startsWith('.')) return true
  if (/^(?:tmp|temp|_tmp|_temp)[._-]/.test(lowerName)) return true
  if (/(?:^|\/)(?:tmp|temp|__pycache__|\.cache|node_modules)\//.test(lowerPath)) return true
  return false
}

/** 从一轮的 TranscriptItem 中提取去重后的最终交付文件列表 */
export function extractTurnArtifacts(turnItems: readonly TranscriptItem[]): TurnArtifact[] {
  const map = new Map<string, TurnArtifact>()
  for (const it of turnItems) {
    if (it.kind !== 'tool' || it.status !== 'done' || !ARTIFACT_TOOLS.has(it.name)) continue
    let filePath = ''
    try {
      const parsed = JSON.parse(it.args || '{}') as Record<string, unknown>
      filePath = String(parsed.path || parsed.filePath || parsed.outputPath || parsed.file || '').trim()
    } catch { /* ignore */ }
    if (!filePath) continue
    const normalized = filePath.replace(/\\/g, '/')
    const fileName = normalized.split('/').pop() || filePath
    if (isTempScratchFile(normalized, fileName)) continue
    const { kind, badge } = classifyArtifact(filePath, it.name)
    map.set(normalized.toLowerCase(), {
      id: it.id,
      fileName,
      filePath,
      kind,
      badge,
    })
  }
  return [...map.values()].slice(0, 6)
}

function ArtifactIcon({ kind }: { kind: TurnArtifact['kind'] }): React.ReactElement {
  switch (kind) {
    case 'sheet': return <FileSpreadsheet size={15} />
    case 'slide': return <Presentation size={15} />
    case 'html': return <Globe size={15} />
    case 'image': return <ImageIcon size={15} />
    case 'doc': return <FileText size={15} />
    default: return <FileCode2 size={15} />
  }
}

export const ArtifactBar = memo(function ArtifactBar({
  artifacts,
}: {
  artifacts: TurnArtifact[]
}): React.ReactElement | null {
  const [copiedId, setCopiedId] = useState<string | null>(null)

  if (artifacts.length === 0) return null

  const copyPath = (art: TurnArtifact): void => {
    void navigator.clipboard.writeText(art.filePath).then(() => {
      setCopiedId(art.id)
      window.setTimeout(() => setCopiedId((cur) => (cur === art.id ? null : cur)), 1500)
    })
  }

  return (
    <div className="ev-artifacts" aria-label="本轮交付产物">
      <div className="ev-artifacts__title">
        <Sparkles size={11.5} />
        <span>交付产物（{artifacts.length}）</span>
      </div>
      <div className="ev-artifacts__grid">
        {artifacts.map((art) => (
          <div key={art.id} className={`ev-artifact ev-artifact--${art.kind}`}>
            <span className="ev-artifact__icon" aria-hidden>
              <ArtifactIcon kind={art.kind} />
            </span>
            <div className="ev-artifact__meta">
              <div className="ev-artifact__name" title={art.filePath}>
                <span>{art.fileName}</span>
                <span className="ev-artifact__badge">{art.badge}</span>
              </div>
              <div className="ev-artifact__path" title={art.filePath}>{art.filePath}</div>
            </div>
            <button
              type="button"
              className="ev-mini-btn"
              onClick={() => copyPath(art)}
              title="复制文件路径"
            >
              {copiedId === art.id ? <Check size={11} /> : <Copy size={11} />}
              <span>{copiedId === art.id ? '已复制' : '路径'}</span>
            </button>
          </div>
        ))}
      </div>
    </div>
  )
})
