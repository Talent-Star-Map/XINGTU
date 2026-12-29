/** 三个个人页面共用的技能口径，不按岗位分别统计同一个技能。 */
export interface UserSkillCategory { name: string; skills: string[] }
export interface ResolvedSkillCategory extends UserSkillCategory {
  source: 'resume' | 'account' | 'learning'
}
export interface SkillMark { skill_name: string; mastered: boolean | number; job_id?: number | null }
export const skillKey = (skill: string) => skill.trim().toLocaleLowerCase()

// Match services.skill_claims.split_labels for free-form input.
const compoundSkills = new Set(['ci/cd', 'tcp/ip', 'ui/ux', 'ux/ui', 'ar/vr', 'a/b', 'pl/sql', 'i/o', 'ids/ips', 'a/b testing', 'a/b测试'])
export function splitSkillLabels(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.flatMap(s => typeof s === 'string' && s.trim() ? [s.trim()] : [])
  if (typeof raw !== 'string') return []
  const parts = raw.split(/([,，、;；\n\r\t|｜/]+)/)
  const tags: string[] = []
  for (let i = 0; i < parts.length; i += 2) {
    const value = parts[i].trim()
    if (!value) continue
    if (parts[i - 1] === '/' && tags.length) {
      const pair = tags[tags.length - 1] + '/' + value
      if (compoundSkills.has(pair.toLowerCase())) {
        tags[tags.length - 1] = pair
        continue
      }
    }
    tags.push(value)
  }
  return tags
}

export function latestResume<T extends { id: number | string; updated_at?: string; created_at?: string }>(rows: T[]): T | undefined {
  return [...rows].sort((a, b) =>
    (b.updated_at || b.created_at || '').localeCompare(a.updated_at || a.created_at || '') || Number(b.id) - Number(a.id))[0]
}

/** Entries arrive newest first. The latest global choice overrides all older job-specific marks. */
export function effectiveMarks(marks: SkillMark[]): Map<string, SkillMark> {
  const result = new Map<string, SkillMark>()
  for (const mark of marks) {
    if (typeof mark?.skill_name !== 'string' || !mark.skill_name.trim()) continue
    const key = skillKey(mark.skill_name)
    const prior = result.get(key)
    if (!prior || (prior.job_id != null && (mark.job_id == null || (!prior.mastered && mark.mastered)))) {
      result.set(key, mark)
    }
  }
  return result
}

export function resolveUserSkills(profileSkills: string | string[] | undefined, sections: any[], marks: SkillMark[] | Map<string, SkillMark>): ResolvedSkillCategory[] {
  const content = sections.find(s => (s.section_type || s.type) === 'skills' && s.visible !== 0 && s.visible !== false)?.content
  const groupsFromResume = Array.isArray(content?.categories) ? content.categories : []
  const categories: UserSkillCategory[] = groupsFromResume.filter(Boolean).map((c: any) => ({
    name: String(c.name || '其他技能'), skills: splitSkillLabels(c.skills),
  }))
  const fromResume = categories.some(c => c.skills.some(s => s.trim()))
  const source = fromResume ? categories : [{
    name: '技能特长', skills: splitSkillLabels(profileSkills),
  }]
  const selected = Array.isArray(marks) ? effectiveMarks(marks) : marks
  const groups = new Map<string, ResolvedSkillCategory>()
  const seen = new Set<string>()
  for (const category of source) for (const raw of category.skills) {
    const name = typeof raw === 'string' ? raw.trim() : ''
    const key = skillKey(name)
    const mark = selected.get(key)
    if (!name || seen.has(key) || (mark && mark.job_id == null && !mark.mastered)) continue
    seen.add(key)
    const group: ResolvedSkillCategory = groups.get(category.name) || {
      name: category.name, source: fromResume ? 'resume' : 'account', skills: [],
    }
    group.skills.push(name)
    groups.set(category.name, group)
  }
  const learned: string[] = []
  for (const [key, mark] of selected) {
    if (mark.mastered && !seen.has(key)) learned.push(mark.skill_name.trim())
  }
  const result = Array.from(groups.values())
  if (learned.length) result.push({ name: '学习标记', skills: learned, source: 'learning' })
  return result
}
