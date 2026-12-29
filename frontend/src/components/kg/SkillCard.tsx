import { useState } from 'react'
import { Check, Plus } from 'lucide-react'
import { SkillSaveErrors, useLearning } from '../../lib/LearningContext'
import type { ResolvedSkillCategory } from '../../lib/userSkills'

const origin = { resume: '最近更新的简历', account: '个人资料', learning: '学习标记' }
const previewLimit = 12

function Group({ group }: { group: ResolvedSkillCategory }) {
  const [expanded, setExpanded] = useState(false)
  const { source, name, skills } = group
  const label = source === 'resume' ? origin.resume + ' · ' + name : origin[source]
  return (
    <div className="min-w-0 [overflow-wrap:anywhere]">
      <div className="mb-2 flex flex-wrap items-center gap-x-4">
        <h4 className="text-sm font-semibold">{label}</h4>
        {skills.length > previewLimit && (
          <button type="button" aria-expanded={expanded} onClick={() => setExpanded(v => !v)}
            className="min-h-10 text-xs font-medium text-[var(--color-primary)]">
            {expanded ? '收起' : `查看全部 ${skills.length} 项`}
          </button>
        )}
      </div>
      <ul className="flex flex-wrap gap-2" aria-label={label}>
        {(expanded ? skills : skills.slice(0, previewLimit)).map(skill => (
          <li key={skill} className="max-w-full rounded-lg bg-[var(--color-surface-container)] px-3 py-1.5 text-sm">{skill}</li>
        ))}
      </ul>
    </div>
  )
}

export function SkillCardGrid() {
  const { skillCategories, learningMarks, pendingMarks, setMastery } = useLearning()
  // A saved mark may replace a previous one. Sort by name to keep the control under the pointer.
  const marks = [...learningMarks].sort(([a], [b]) => a.localeCompare(b, 'zh-CN'))
  return (
    <div className="space-y-4">
      {!!marks.length && (
        <details className="border-y border-[var(--color-outline-variant)]">
          <summary className="cursor-pointer py-3 text-sm font-medium text-[var(--color-primary)]">调整学习标记</summary>
          <p className="mb-3 text-xs text-[var(--color-on-surface-variant)]">
            取消掌握后，个人匹配和学习进度会忽略该技能。简历原文保持不变。
          </p>
          <div className="flex flex-wrap gap-2">
            {marks.map(([key, mark]) => {
              const name = mark.skill_name.trim()
              const active = pendingMarks.get(key)?.mastered ?? !!mark.mastered
              return (
                <button type="button" key={key} aria-pressed={active}
                  aria-label={`${active ? '取消掌握' : '标记已掌握'} ${name}`}
                  onClick={() => void setMastery(name, !active)}
                  className="flex min-h-11 max-w-full items-center gap-1.5 rounded-xl border px-3 py-2 text-sm text-left [overflow-wrap:anywhere]"
                  style={{ borderColor: active ? 'var(--color-primary)' : 'var(--color-outline-variant)',
                    color: active ? 'var(--color-on-surface)' : 'var(--color-on-surface-variant)',
                    background: active ? 'var(--color-primary-fixed)' : 'transparent' }}>
                  {active ? <Check aria-hidden size={16} className="shrink-0 xt-check-icon" /> : <Plus aria-hidden size={16} className="shrink-0" />}
                  <span>{name}</span>
                </button>
              )
            })}
          </div>
        </details>
      )}
      {pendingMarks.size > 0 && <p role="status" className="text-xs">正在保存学习标记…</p>}
      <SkillSaveErrors />
      <p className="text-sm text-[var(--color-on-surface-variant)]">
        {skillCategories.length ? '岗位匹配默认使用以下技能，也可以在匹配时临时调整。'
          : '暂无用于匹配的技能。可以补充个人资料、导入简历或在学习时标记掌握。'}
      </p>
      {skillCategories.map(group => <Group key={group.source + ':' + group.name} group={group} />)}
    </div>
  )
}
