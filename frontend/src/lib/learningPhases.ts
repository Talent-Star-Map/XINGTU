/**
 * 学习路径阶段计算 — 诊断页与学习中心共用同一份算法，
 * 避免两处各写一遍导致阶段划分/预计周期对不上。
 */

import type { DiagnosisRecord } from './LearningContext'

export type Priority = 'high' | 'medium' | 'low'

export interface MissingSkill {
  learning_name?: string
  skill?: string
  name?: string
  priority?: string
  is_core?: boolean
}

export interface SkillGroups {
  high: string[]
  medium: string[]
  low: string[]
}

export const PHASE_TITLES: Record<Priority, string> = {
  high: '优先核对的技能',
  medium: '结合已有基础练习',
  low: '其他岗位要求',
}

/** 每个阶段的最低周数下限 */
const BASE_WEEKS: Record<Priority, number> = { high: 2, medium: 3, low: 2 }
/** 每项技能的预估周数系数 */
const ETA_PER_SKILL: Record<Priority, number> = { high: 1, medium: 0.5, low: 0.3 }

const ORDER: Priority[] = ['high', 'medium', 'low']

const normalizePriority = (p?: string): Priority =>
  p === 'high' ? 'high' : p === 'medium' ? 'medium' : 'low'

/** 把缺失技能按优先级分组，组内保持原顺序并去重 */
export function groupMissingSkills(miss: MissingSkill[] | undefined | null): SkillGroups {
  const groups: SkillGroups = { high: [], medium: [], low: [] }
  const names = new Map<string, { name: string; priority: Priority }>()
  for (const item of Array.isArray(miss) ? miss : []) {
    const value = typeof item === 'string' ? item : item?.learning_name || item?.skill || item?.name
    if (typeof value !== 'string' || !value.trim()) continue
    const name = value.trim()
    const key = name.toLowerCase()
    const priority = normalizePriority(item?.priority)
    const previous = names.get(key)
    if (!previous || ORDER.indexOf(priority) < ORDER.indexOf(previous.priority)) names.set(key, { name, priority })
  }
  for (const { name, priority } of names.values()) groups[priority].push(name)
  return groups
}

export function targetFromHistory(item?: DiagnosisRecord) {
  if (!item || !(item.skills?.have?.length || item.skills?.miss?.length || item.phases?.length)) return null
  return {
    job: { id: item.job_id, title: item.job_title, company: item.job_company,
      location: item.job_location, salary: item.job_salary, skills: [] },
    result: { overall: item.overall, grade: item.grade, skills: item.skills,
      recommendations: item.recommendations || [], phases: item.phases || [] },
    timestamp: Date.parse(item.created_at) || 0, openedAt: Date.now(),
  }
}

export function remainingSkills(miss: MissingSkill[] | null, mastered: Set<string>) {
  const known = new Set([...mastered].map(s => s.trim().toLowerCase()))
  const groups = groupMissingSkills(miss)
  return ORDER.flatMap(priority => groups[priority].filter(skill => !known.has(skill.toLowerCase()))
    .map(skill => ({ skill, priority })))
}

/** 单个阶段的预计周数 */
export function estimateWeeks(priority: Priority, count: number): number {
  if (count <= 0) return 0
  return Math.max(BASE_WEEKS[priority], Math.ceil(count * ETA_PER_SKILL[priority]))
}

/** 有内容的阶段列表（按 high → medium → low 顺序） */
export function activePhases(groups: SkillGroups): Priority[] {
  return ORDER.filter(p => groups[p].length > 0)
}

/** 全部阶段预计周数之和 */
export function totalWeeksOf(groups: SkillGroups): number {
  return activePhases(groups).reduce((sum, p) => sum + estimateWeeks(p, groups[p].length), 0)
}
