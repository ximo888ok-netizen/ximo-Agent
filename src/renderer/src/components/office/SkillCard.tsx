import { ChevronDown, ChevronRight, FileText, Power, Trash2, Tag } from 'lucide-react'
import type { ImportedSkill } from '@shared/types'

interface SkillCardProps {
  skill: ImportedSkill
  expanded: boolean
  onToggleExpand: () => void
  onToggleEnabled: () => void
  onDelete: () => void
}

export function SkillCard({ skill, expanded, onToggleExpand, onToggleEnabled, onDelete }: SkillCardProps): React.ReactElement {
  return (
    <div
      className={`group rounded-card border transition-colors ${
        skill.enabled
          ? 'border-border-subtle bg-bg-surface-soft hover:border-border-DEFAULT hover:bg-bg-surface'
          : 'border-border-subtle bg-bg-surface-soft opacity-60'
      }`}
    >
      <div className="flex items-center gap-2.5 px-3.5 py-2.5">
        {/* 展开/折叠 */}
        <button
          type="button"
          onClick={onToggleExpand}
          className="text-text-muted transition-colors hover:text-text-primary"
        >
          {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>

        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-control bg-accent/10 text-accent">
          <FileText size={13} />
        </div>

        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-medium text-text-primary">{skill.name}</p>
          <p className="truncate text-caption text-text-muted">
            {skill.description || '无描述'}
          </p>
        </div>

        {/* 启用/禁用 */}
        <button
          type="button"
          aria-label={skill.enabled ? '已启用 — 点击禁用' : '已禁用 — 点击启用'}
          onClick={onToggleEnabled}
          className={`icon-btn rounded-control p-1.5 transition-colors ${
            skill.enabled
              ? 'text-state-success hover:bg-state-success/10'
              : 'text-text-muted hover:bg-bg-hover'
          }`}
          title={skill.enabled ? '已启用 — 点击禁用' : '已禁用 — 点击启用'}
        >
          <Power size={13} />
        </button>

        {/* 删除 */}
        <button
          type="button"
          aria-label="删除"
          onClick={onDelete}
          className="icon-btn rounded-control p-1.5 text-text-muted opacity-0 transition-opacity hover:text-state-error group-hover:opacity-100"
          title="删除"
        >
          <Trash2 size={13} />
        </button>
      </div>

      {/* 展开详情 */}
      {expanded && (
        <div className="border-t border-border-subtle px-3 py-2">
          {/* 触发词 */}
          {skill.triggers.length > 0 && (
            <div className="mb-2">
              <div className="flex items-center gap-1 mb-1">
                <Tag size={11} className="text-text-muted" />
                <span className="text-caption font-medium text-text-muted uppercase tracking-wider">触发词</span>
              </div>
              <div className="flex flex-wrap gap-1">
                {skill.triggers.map((t, i) => (
                  <span
                    key={i}
                    className="rounded-control bg-accent/10 px-1.5 py-0.5 text-caption text-accent"
                  >
                    {t}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* 正文预览 */}
          <div>
            <span className="text-caption font-medium text-text-muted uppercase tracking-wider mb-1 block">正文</span>
            <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded-control bg-bg-elevated-soft p-2 text-caption leading-relaxed text-text-secondary">
              {skill.body.slice(0, 500)}{skill.body.length > 500 ? '\n...' : ''}
            </pre>
          </div>

          {/* 元信息 */}
          <div className="mt-2 flex items-center gap-2 text-caption text-text-muted">
            <span>来源：{skill.source === 'file' ? skill.fileName || '文件' : '粘贴'}</span>
            <span>·</span>
            <span>{new Date(skill.importedAt).toLocaleDateString()}</span>
          </div>
        </div>
      )}
    </div>
  )
}
