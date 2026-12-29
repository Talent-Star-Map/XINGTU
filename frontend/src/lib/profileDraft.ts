import type { ExtractedResume } from './resumeAttachments'

export const profileFields = {
  real_name: '姓名', target_position:'目标岗位', target_city:'目标城市', expected_salary:'期望薪资',
  education:'学历', school:'毕业院校', city:'所在城市', experience:'工作经验',
  gender:'性别', age:'年龄', phone:'手机号', skills:'技能', bio:'个人简介', projects:'项目经历',
}
export type Field = keyof typeof profileFields
export const keys = Object.keys(profileFields) as Field[]
export type Profile = Partial<Record<Exclude<Field,'age'>, string>> & {age?: number | string} & {id:number; email?:string; username?:string; avatar?:string}
export type Draft = Record<Field,string>
export type Project = {name:string; role:string; url:string; desc:string}

export function values(profile:Profile): Draft {
  return Object.fromEntries(keys.map(k => [k,String(profile[k] ?? '')])) as Draft
}

export function projectsOf(raw: string): Project[] {
  try {
    const items = JSON.parse(raw || '[]')
    return Array.isArray(items) ? items.filter(x => x && typeof x === 'object') : []
  } catch { return [] }
}

export function changes(base:Draft, draft:Draft) {
  const changed = keys.filter(k => draft[k] !== base[k] && draft[k].trim() !== base[k].trim())
  const value = (source: Draft, k:Field) => k === 'age' && source[k] ? Number(source[k]) : source[k]
  return {
    changed,
    payload: {
      expected_values: Object.fromEntries(changed.map(k => [k, value(base,k)])),
      ...Object.fromEntries(changed.map(k => [k, k === 'age' ? value(draft,k) || null : draft[k].trim()])),
    },
  }
}

export function suggestions(base:Draft, data?:ExtractedResume) {
  const initial = {...base}
  const options: Partial<Draft> = {}
  if (!data) return {initial,options}
  for (const key of ['real_name','target_position','school','education','experience','phone','bio'] as const) {
    const raw = key === 'real_name' ? data.name : data[key]
    if (typeof raw !== 'string' || !raw.trim() || raw.trim() === base[key].trim()) continue
    const value = raw.trim()
    options[key] = value
    // 账号手机号涉及登录，空白时也由本人选取。
    if (key !== 'phone' && !base[key].trim()) initial[key] = value
  }
  return {initial,options}
}

export function pendingSkills(current:string, result?:ExtractedResume) {
  const used = new Set(current.split(/[,，、;；\n]+/).map(word => word.trim().toLowerCase()))
  const candidates = []
  if (Array.isArray(result?.skills)) for (const raw of result.skills) {
    if (typeof raw !== 'string') continue
    const name = raw.trim()
    const key = name.toLowerCase()
    if (!name || used.has(key)) continue
    used.add(key)
    candidates.push(name)
  }
  return candidates
}

export async function getProfile(signal:AbortSignal): Promise<Profile> {
  const r = await fetch('/api/auth/profile', {cache:'no-store',signal})
  const d = await r.json()
  if (!r.ok || !d.success || !d.data?.id || d.data.role !== 'jobseeker') throw Error()
  return d.data
}
