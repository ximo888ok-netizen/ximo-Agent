import { useState } from 'react'
import { Sparkles, Copy, Check, Zap } from 'lucide-react'
import type { Skill } from '@shared/types'

interface RecordedSkillsSectionProps {
  skills: Skill[]
  onUpdated: (updated: Skill) => void
}

/** 已录制技能区块 — 支持一键编译为三层自愈混合技能（API/DOM/视觉）与导出 SKILL.md */
export function RecordedSkillsSection({ skills, onUpdated }: RecordedSkillsSectionProps): React.ReactElement | null {
  const [compilingId, setCompilingId] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)

  if (skills.length === 0) return null

  const handleCompile = async (id: string): Promise<void> => {
    setCompilingId(id)
    try {
      const res = await window.api.compileHybridSkill(id)
      if (res.success && res.skill) onUpdated(res.skill)
    } finally {
      setCompilingId(null)
    }
  }

  const handleCopyMd = async (skill: Skill): Promise<void> => {
    if (!skill.compiledSkillMd) return
    await navigator.clipboard.writeText(skill.compiledSkillMd)
    setCopiedId(skill.id)
    setTimeout(() => setCopiedId(null), 1800)
  }

  return (
    <div className="border-b border-border-subtle bg-bg-surface-soft px-3 py-2 shrink-0">
      <div className="mb-1.5 flex items-center justify-between">
        <span className="text-caption font-semibold text-text-secondary">
          录制技能 · 混合自愈编译器（{skills.length}）
        </span>
        <span className="text-caption text-text-muted">Tier1 API 极速 → Tier2 DOM → Tier3 视觉自愈</span>
      </div>
      <div className="max-h-36 space-y-1.5 overflow-y-auto">
        {skills.map((skill) => {
          const isCompiled = Boolean(skill.hybridSpec)
          const apiCount = skill.hybridSpec?.apiSteps.length ?? 0
          return (
            <div
              key={skill.id}
              className="flex items-center justify-between gap-2 rounded-control border border-border-subtle bg-bg-surface px-2.5 py-1.5"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-xs font-medium text-text-primary">{skill.name}</span>
                  {isCompiled && (
                    <span className="inline-flex shrink-0 items-center gap-0.5 rounded-control bg-accent/15 px-1.5 py-0.5 text-caption font-medium text-accent">
                      <Zap size={10} />
                      混合自愈{apiCount > 0 ? ` · ${apiCount} API` : ''}
                    </span>
                  )}
                </div>
                <p className="truncate text-caption text-text-muted">
                  {skill.steps.length} 步录制{skill.hybridSpec?.params.length ? ` · ${skill.hybridSpec.params.length} 参数` : ''}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => void handleCompile(skill.id)}
                  disabled={compilingId === skill.id}
                  className="flex items-center gap-1 rounded-control border border-border-subtle bg-bg-surface-soft px-2 py-1 text-caption font-medium text-text-secondary hover:border-accent/40 hover:text-accent disabled:opacity-40"
                >
                  <Sparkles size={11} />
                  {compilingId === skill.id ? '编译中…' : isCompiled ? '重新编译' : '编译混合技能'}
                </button>
                {skill.compiledSkillMd && (
                  <button
                    type="button"
                    onClick={() => void handleCopyMd(skill)}
                    className="flex items-center gap-1 rounded-control border border-border-subtle bg-bg-surface-soft px-2 py-1 text-caption text-text-secondary hover:text-text-primary"
                    title="复制标准 SKILL.md"
                  >
                    {copiedId === skill.id ? <Check size={11} className="text-state-success" /> : <Copy size={11} />}
                    SKILL.md
                  </button>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
