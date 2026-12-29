import { Check, CircleDashed } from 'lucide-react'

export interface SkillEvidence {
  skill: string
  matched_as?: string
  priority?: string
  reason?: string
  related_as?: string | null
  check_version?: boolean
}

export interface ComparedSkills {
  have: SkillEvidence[]
  miss: SkillEvidence[]
  extra: string[]
}

const sortOrder: Record<string, number> = { high: 0, medium: 1, low: 2 }
const preview = 5
const muted = { color: 'var(--color-on-surface-variant)' }

function SkillList({ skills, covered }: { skills: SkillEvidence[]; covered: boolean }) {
  const title = covered ? '资料已覆盖' : '待核对或补充'
  const list = (items: SkillEvidence[]) => (
    <ul className="space-y-1.5 text-sm">
      {items.map(item => {
        const { skill, matched_as, related_as } = item
        const evidence = covered
          ? matched_as && matched_as.toLowerCase() !== skill.toLowerCase() && '资料中写作 ' + matched_as
          : related_as
            ? item.check_version ? '资料写的是 ' + related_as + '，请核对版本' : '资料中有 ' + related_as
            : item.priority !== 'low' && item.reason
        return (
          <li key={skill} className="rounded-lg px-3 py-2 leading-relaxed" style={{
            background: covered ? 'var(--accent-green-dim)' : 'var(--color-surface-container-low)',
          }}>
            <span className="font-medium">{skill}</span>
            {evidence && <span className="block text-xs leading-relaxed" style={muted}>{evidence}</span>}
          </li>
        )
      })}
    </ul>
  )
  return (
    <div className="min-w-0 space-y-2">
      <h3 className="text-sm font-semibold flex items-center gap-1.5">
        {covered
          ? <Check size={16} aria-hidden="true" style={{ color: 'var(--accent-green)' }} />
          : <CircleDashed size={16} aria-hidden="true" style={{ color: 'var(--color-primary)' }} />}
        {title} <span className="tabular-nums">{skills.length}</span>
      </h3>
      {list(skills.slice(0, preview))}
      {skills.length > preview && (
        <details className="text-sm">
          <summary className="cursor-pointer py-2" style={{ color: 'var(--color-primary)' }}>
            其余 {skills.length - preview} 项{covered ? '已覆盖技能' : '待核对技能'}
          </summary>
          {list(skills.slice(preview))}
        </details>
      )}
    </div>
  )
}

export default function SkillGapCards({ have, miss, extra }: ComparedSkills) {
  const ordered = [...miss].sort((a, b) => (sortOrder[a.priority || ''] ?? 2) - (sortOrder[b.priority || ''] ?? 2))
  return (
    <section aria-label="技能对照" className="rounded-2xl border p-4 sm:p-6 [overflow-wrap:anywhere]"
      style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}>
      <div className={have.length && miss.length ? 'grid grid-cols-1 sm:grid-cols-2 gap-5' : ''}>
        {!!ordered.length && <SkillList skills={ordered} covered={false} />}
        {!!have.length && <SkillList skills={have} covered />}
        {!ordered.length && !have.length && <p className="text-sm">岗位暂时没有可比较的技能。</p>}
      </div>
      {!!extra?.length && (
        <details className="mt-3 text-sm border-t pt-1" style={{ borderColor: 'var(--color-outline-variant)' }}>
          <summary className="cursor-pointer pt-2" style={muted}>岗位未列出的其他技能（{extra.length} 项，不计分）</summary>
          <p className="leading-loose mt-2">{extra.join('、')}</p>
        </details>
      )}
    </section>
  )
}
