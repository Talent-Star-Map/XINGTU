type AnySection = {
  type?: string
  section_type?: string
  content?: any
  visible?: number | boolean
}

const sectionType = (s: AnySection) => s.type || s.section_type || ''
const items = (c: any): any[] => (Array.isArray(c?.items) ? c.items : [])

const filled = (value: unknown) => typeof value === 'string' && value.trim().length > 0
const visible = (section: AnySection) => section.visible !== 0 && section.visible !== false

/** 收集简历里的技能名：技能区块优先，为空时退回工作/项目的技术栈 */
export function collectResumeSkills(sections: AnySection[]): string[] {
  const byType: Record<string, AnySection> = {}
  for (const s of sections || []) {
    const t = sectionType(s)
    if (t && visible(s)) byType[t] = s
  }
  const out: string[] = []
  for (const cat of byType.skills?.content?.categories || []) {
    for (const s of cat?.skills || []) {
      const name = String(s).trim()
      if (name && !out.includes(name)) out.push(name)
    }
  }
  if (out.length) return out
  for (const key of ['work_experience', 'projects']) {
    for (const item of items(byType[key]?.content)) {
      for (const t of item?.technologies || []) {
        const name = String(t).trim()
        if (name && !out.includes(name)) out.push(name)
      }
    }
  }
  return out
}

export interface HealthItem {
  section: string
  label: string
  hint: string
  field?: string
  missing?: boolean
  hidden?: boolean
}
export interface HealthReport {
  issues: HealthItem[]
}

/** Check the information visible in the exported document. No score or minimum length. */
export function computeResumeHealth(sections: AnySection[]): HealthReport {
  const issues: HealthItem[] = []
  const find = (key: string) => sections.find(s => sectionType(s) === key && visible(s))
  function flag(section: string, label: string, hint: string, field?: string) {
    const match = sections.find(s => sectionType(s) === section)
    if (issues.some(i => i.section === section && i.field === field)) return
    if (match && !find(section)) {
      if (!issues.some(i => i.section === section)) issues.push({
        section, label: match.section_type === 'personal_info' ? '个人信息已隐藏' : label,
        hint: '这部分已隐藏，导出时不会显示。', hidden: true,
      })
    } else {
      issues.push({ section, label, hint, field, missing: !match })
    }
  }
  const basic = find('personal_info')?.content || {}
  if (!filled(basic.fullName)) flag('personal_info', '姓名', '填写你投递时使用的姓名。', 'fullName')
  if (!filled(basic.phone) && !filled(basic.email)) {
    flag('personal_info', '联系方式', '留一个能收到通知的邮箱或电话。', 'email')
  } else {
    if (filled(basic.email) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(basic.email.trim()))
      flag('personal_info', '核对邮箱', '邮箱格式可能有误，请检查地址。', 'email')
    if (filled(basic.phone) && basic.phone.replace(/\D/g, '').length < 6)
      flag('personal_info', '核对电话', '号码可能没写全，请确认。', 'phone')
  }
  const projects = items(find('projects')?.content)
  const work = items(find('work_experience')?.content)
  const hasProject = projects.some(p => filled(p?.name))
  const hasWork = work.some(w => filled(w?.company) || filled(w?.position))
  const hasDetails = (item: any) => filled(item?.description) || (Array.isArray(item?.highlights) && item.highlights.some(filled))
  if (!hasWork && !hasProject) {
    const hasJobSection = find('work_experience') && !find('projects')
    flag(hasJobSection ? 'work_experience' : 'projects', '项目或实践经历',
      '可以写课程项目、实习或社团实践，说明自己负责的部分。')
  } else {
    for (const p of projects) {
      if (!filled(p?.name) && hasDetails(p)) flag('projects', '补充项目名称', '为已有描述的项目加上名称。')
      else if (filled(p?.name) && !hasDetails(p)) flag('projects','补充个人贡献', '说明你在「' + p.name + '」中做了什么，以及结果如何。')
    }
    for (const w of work) {
      if (!filled(w?.company) && !filled(w?.position) && !hasDetails(w)) continue
      if (!filled(w?.company) || !filled(w?.position)) flag('work_experience', '核对实践经历', '补全所在单位和担任的岗位。')
      else if (!hasDetails(w)) flag('work_experience', '补充主要工作', '说明你在「' + w.company + '」负责的任务和成果。')
    }
  }
  if (!items(find('education')?.content).some(i => filled(i?.institution)))
    flag('education', '教育背景', '如与岗位相关，可补充学校、专业和在读情况。')
  if (!collectResumeSkills(sections).length)
    flag('skills', '相关技能', '列出你实际用过、能结合经历说明的技能。')
  if (String(find('summary')?.content?.text || '').trim().length > 300)
    flag('summary', '精简简介', '保留与目标岗位最相关的经历，把细节放到项目里。')
  return { issues }
}
