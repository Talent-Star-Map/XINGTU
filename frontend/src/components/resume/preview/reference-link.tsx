import type { PersonalInfoContent } from '../../../types/resume'
import { portfolioLink, profileLink } from './utils'

/** Keep a readable address beside its own project, credential or repository in print. */
export function EntryName({ name, url }: { name?: string; url?: string }) {
  const link = portfolioLink(url)
  if (!link) return <>{name}</>
  return <>
    {name && String(name).trim() !== link.href && <>{name} · </>}
    <a className="resume-url resume-proof" href={link.href} target="_blank" rel="noopener noreferrer">{link.href}</a>
  </>
}

const chineseLabels = {
  Age: '年龄', Political: '政治面貌', Gender: '性别', Ethnicity: '民族', Hometown: '籍贯',
  Marital: '婚姻状况', Experience: '工作年限', Education: '学历', Email: '邮箱',
  Phone: '电话', WeChat: '微信', Address: '所在地', Location: '所在地', Web: '主页', Website: '主页',
}

export function contactLabel(text: keyof typeof chineseLabels, language?: string) {
  return language === 'en' ? text : chineseLabels[text]
}

// Some two-line headers place social profiles under the other contact details.
export function contactLine(info: PersonalInfoContent, separateProfiles = false) {
  return [
    info.age, info.politicalStatus, info.gender, info.ethnicity, info.hometown,
    info.maritalStatus, info.yearsOfExperience, info.educationLevel,
    info.email, info.phone, info.wechat, info.location,
    info.website && <ContactLink value={info.website} />,
    !separateProfiles && info.github && <>GitHub: <ContactLink value={info.github} /></>,
    !separateProfiles && info.linkedin && <>LinkedIn: <ContactLink value={info.linkedin} /></>,
  ].filter(Boolean)
}

export function ContactLink({ value }: { value: string }) {
  const link = portfolioLink(value)
  if (!link) return <>{profileLink(value)}</>
  return <a className="resume-url" href={link.href} target="_blank" rel="noopener noreferrer">{link.href}</a>
}
