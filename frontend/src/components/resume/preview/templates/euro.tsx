
import type { Resume, PersonalInfoContent, SummaryContent, WorkExperienceContent, EducationContent, SkillsContent, ProjectsContent, CertificationsContent, LanguagesContent, CustomContent, GitHubContent } from '../../../../types/resume';
import { AvatarImage } from '../avatar-image';
import { dateRange, repoStars, degreeField, isSectionEmpty, md } from '../utils';
import { QrCodesPreview } from '../qr-codes-preview';
import { ContactLink, EntryName, contactLabel } from '../reference-link';

const BLUE = '#1e40af';

export function EuroTemplate({ resume }: { resume: Resume }) {
  const personalInfo = resume.sections.find((s) => s.type === 'personal_info');
  const pi = (personalInfo?.content || {}) as PersonalInfoContent;

  return (
    <div className="mx-auto max-w-[210mm] bg-white shadow-lg" style={{ fontFamily: 'Inter, sans-serif' }}>
      {/* Header - EU CV style with photo on right */}
      <div className="mb-6 flex items-start gap-6">
        <div className="flex-1">
          <h1 className="text-3xl font-bold" style={{ color: BLUE }}>{pi.fullName}</h1>
          {pi.jobTitle && <p className="mt-1 text-base text-zinc-500">{pi.jobTitle}</p>}
          <div className="mt-3 space-y-0.5 text-sm text-zinc-600">
            {pi.age && <div><span className="inline-block w-20 text-xs font-semibold uppercase text-zinc-600">{contactLabel('Age', resume.language)}</span>{pi.age}</div>}
            {pi.politicalStatus && <div><span className="inline-block w-20 text-xs font-semibold uppercase text-zinc-600">{contactLabel('Political', resume.language)}</span>{pi.politicalStatus}</div>}
            {pi.gender && <div><span className="inline-block w-20 text-xs font-semibold uppercase text-zinc-600">{contactLabel('Gender', resume.language)}</span>{pi.gender}</div>}
            {pi.ethnicity && <div><span className="inline-block w-20 text-xs font-semibold uppercase text-zinc-600">{contactLabel('Ethnicity', resume.language)}</span>{pi.ethnicity}</div>}
            {pi.hometown && <div><span className="inline-block w-20 text-xs font-semibold uppercase text-zinc-600">{contactLabel('Hometown', resume.language)}</span>{pi.hometown}</div>}
            {pi.maritalStatus && <div><span className="inline-block w-20 text-xs font-semibold uppercase text-zinc-600">{contactLabel('Marital', resume.language)}</span>{pi.maritalStatus}</div>}
            {pi.yearsOfExperience && <div><span className="inline-block w-20 text-xs font-semibold uppercase text-zinc-600">{contactLabel('Experience', resume.language)}</span>{pi.yearsOfExperience}</div>}
            {pi.educationLevel && <div><span className="inline-block w-20 text-xs font-semibold uppercase text-zinc-600">{contactLabel('Education', resume.language)}</span>{pi.educationLevel}</div>}
            {pi.email && <div><span className="inline-block w-20 text-xs font-semibold uppercase text-zinc-600">{contactLabel('Email', resume.language)}</span>{pi.email}</div>}
            {pi.phone && <div><span className="inline-block w-20 text-xs font-semibold uppercase text-zinc-600">{contactLabel('Phone', resume.language)}</span>{pi.phone}</div>}
            {pi.wechat && <div><span className="inline-block w-20 text-xs font-semibold uppercase text-zinc-600">{contactLabel('WeChat', resume.language)}</span>{pi.wechat}</div>}
            {pi.location && <div><span className="inline-block w-20 text-xs font-semibold uppercase text-zinc-600">{contactLabel('Address', resume.language)}</span>{pi.location}</div>}
            {pi.website && <div><span className="inline-block w-20 text-xs font-semibold uppercase text-zinc-600">{contactLabel('Website', resume.language)}</span><ContactLink value={pi.website} /></div>}
            {pi.linkedin && <div><span className="inline-block w-20 text-xs font-semibold uppercase text-zinc-600">LinkedIn</span><ContactLink value={pi.linkedin} /></div>}
            {pi.github && <div><span className="inline-block w-20 text-xs font-semibold uppercase text-zinc-600">GitHub</span><ContactLink value={pi.github} /></div>}
          </div>
        </div>
        {pi.avatar && (
          <AvatarImage src={pi.avatar} avatarStyle={resume.themeConfig?.avatarStyle} size={88} className="shrink-0 border-2" style={{ borderColor: BLUE }} />
        )}
      </div>

      <div className="h-1 w-full rounded" style={{ background: BLUE }} />

      {/* Sections */}
      <div className="mt-6">
        {resume.sections
          .filter((s) => s.visible && s.type !== 'personal_info' && !isSectionEmpty(s))
          .map((section) => (
            <div key={section.id} className="mb-5 flex gap-4" data-section>
              <div className="w-28 shrink-0 pt-0.5 text-right">
                <h2 className="text-xs font-bold uppercase tracking-wider" style={{ color: BLUE }}>{section.title}</h2>
              </div>
              <div className="flex-1 border-l-2 pl-4" style={{ borderColor: '#dbeafe' }}>
                <EuroSectionContent section={section} resume={resume} />
              </div>
            </div>
          ))}
      </div>
    </div>
  );
}

function EuroSectionContent({ section, resume }: { section: any; resume: Resume }) {
  const content = section.content;
  if (!content) return null;

  if (section.type === 'summary') {
    return <p className="text-sm leading-relaxed text-zinc-600" dangerouslySetInnerHTML={{ __html: md((content as SummaryContent).text) }} />;
  }

  if (section.type === 'work_experience') {
    return (
      <div className="space-y-3">
        {(content.items || []).map((item: any) => (
          <div key={item.id}>
            <div className="flex items-baseline justify-between">
              <div>
                <span className="text-sm font-bold text-zinc-800">{item.position}</span>
                {(item.company || item.location) && <span className="text-sm text-zinc-500"> — {[item.company, item.location].filter(Boolean).join(' · ')}</span>}
              </div>
              <span className="shrink-0 text-xs text-zinc-600">{dateRange(item, resume.language)}</span>
            </div>
            {item.description && <p className="mt-1 text-sm text-zinc-600" dangerouslySetInnerHTML={{ __html: md(item.description) }} />}
            {item.technologies?.length > 0 && <p className="mt-0.5 text-xs text-zinc-600">{resume.language === 'zh' ? '技术栈' : 'Tech'}: {item.technologies.join(', ')}</p>}
            {item.highlights?.length > 0 && (
              <ul className="mt-1 list-disc pl-4">
                {item.highlights.map((h: string, i: number) => <li key={i} className="text-sm text-zinc-600" dangerouslySetInnerHTML={{ __html: md(h) }} />)}
              </ul>
            )}
          </div>
        ))}
      </div>
    );
  }

  if (section.type === 'education') {
    return (
      <div className="space-y-3">
        {(content.items || []).map((item: any) => (
          <div key={item.id}>
            <div className="flex items-baseline justify-between">
              <div>
                <span className="text-sm font-bold text-zinc-800">{degreeField(item.degree, item.field)}</span>
                {(item.institution || item.location) && <span className="text-sm text-zinc-500"> — {[item.institution, item.location].filter(Boolean).join(' · ')}</span>}
              </div>
              <span className="shrink-0 text-xs text-zinc-600">{dateRange(item)}</span>
            </div>
            {item.gpa && <p className="text-sm text-zinc-500">GPA: {item.gpa}</p>}
            {item.highlights?.length > 0 && (
              <ul className="mt-1 list-disc pl-4">
                {item.highlights.map((h: string, i: number) => <li key={i} className="text-sm text-zinc-600" dangerouslySetInnerHTML={{ __html: md(h) }} />)}
              </ul>
            )}
          </div>
        ))}
      </div>
    );
  }

  if (section.type === 'skills') {
    return (
      <div className="space-y-1">
        {(content.categories || []).map((cat: any) => (
          <div key={cat.id} className="flex text-sm">
            <span className="w-28 shrink-0 font-medium" style={{ color: BLUE }}>{cat.name}:</span>
            <span className="text-zinc-600">{(cat.skills || []).join(', ')}</span>
          </div>
        ))}
      </div>
    );
  }

  if (section.type === 'projects') {
    const items = (content as ProjectsContent).items || [];
    return (
      <div className="space-y-3">
        {items.map((item: any) => (
          <div key={item.id}>
            <div className="flex items-baseline justify-between">
              <span className="text-sm font-bold text-zinc-800"><EntryName name={item.name} url={item.url} /></span>
              {(item.startDate || item.endDate) && <span className="shrink-0 text-xs text-zinc-600">{dateRange(item)}</span>}
            </div>
            {item.description && <p className="mt-1 text-sm text-zinc-600" dangerouslySetInnerHTML={{ __html: md(item.description) }} />}
            {item.technologies?.length > 0 && <p className="mt-0.5 text-xs text-zinc-600">{resume.language === 'zh' ? '技术栈' : 'Tech'}: {item.technologies.join(', ')}</p>}
            {item.highlights?.length > 0 && (
              <ul className="mt-1 list-disc pl-4">
                {item.highlights.map((h: string, i: number) => <li key={i} className="text-sm text-zinc-600" dangerouslySetInnerHTML={{ __html: md(h) }} />)}
              </ul>
            )}
          </div>
        ))}
      </div>
    );
  }

  if (section.type === 'certifications') {
    const items = (content as CertificationsContent).items || [];
    return (
      <div className="space-y-1.5">
        {items.map((item: any) => (
          <div key={item.id} className="flex items-baseline justify-between text-sm">
            <div>
              <span className="font-semibold text-zinc-800"><EntryName name={item.name} url={item.url} /></span>
              {item.issuer && <span className="text-zinc-500"> — {item.issuer}</span>}
            </div>
            {item.date && <span className="shrink-0 text-xs text-zinc-600">{item.date}</span>}
          </div>
        ))}
      </div>
    );
  }

  if (section.type === 'languages') {
    const items = (content as LanguagesContent).items || [];
    return (
      <div className="space-y-1">
        {items.map((item: any) => (
          <div key={item.id} className="flex text-sm">
            <span className="w-28 shrink-0 font-medium" style={{ color: BLUE }}>{item.language}:</span>
            <span className="text-zinc-600">{item.proficiency}</span>
          </div>
        ))}
      </div>
    );
  }

  if (section.type === 'github') {
    const items = (content as GitHubContent).items || [];
    return (
      <div className="space-y-3">
        {items.map((item: any) => (
          <div key={item.id}>
            <div className="flex items-baseline justify-between">
              <span className="text-sm font-bold text-zinc-800"><EntryName name={item.name} url={item.repoUrl} /></span>
              <span className="shrink-0 text-xs text-zinc-600">{repoStars(item.stars)}</span>
            </div>
            {item.language && <span className="text-xs text-zinc-500">{item.language}</span>}
            {item.description && <p className="mt-1 text-sm text-zinc-600" dangerouslySetInnerHTML={{ __html: md(item.description) }} />}
          </div>
        ))}
      </div>
    );
  }

  if (section.type === 'custom') {
    const items = (content as CustomContent).items || [];
    return (
      <div className="space-y-3">
        {items.map((item: any) => (
          <div key={item.id}>
            <div className="flex items-baseline justify-between">
              <div>
                <span className="text-sm font-semibold text-zinc-800">{item.title}</span>
                {item.subtitle && <span className="text-sm text-zinc-500"> — {item.subtitle}</span>}
              </div>
              {item.date && <span className="shrink-0 text-xs text-zinc-600">{item.date}</span>}
            </div>
            {item.description && <p className="mt-0.5 text-sm text-zinc-600" dangerouslySetInnerHTML={{ __html: md(item.description) }} />}
          </div>
        ))}
      </div>
    );
  }

  if (section.type === 'qr_codes') {
    return <QrCodesPreview items={(content as any).items || []} />;
  }

  if (content?.items) {
    return (
      <div className="space-y-2">
        {content.items.map((item: any) => (
          <div key={item.id}>
            <span className="text-sm font-medium text-zinc-700">{item.name || item.title || item.language}</span>
            {item.description && <p className="text-sm text-zinc-600" dangerouslySetInnerHTML={{ __html: md(item.description) }} />}
          </div>
        ))}
      </div>
    );
  }

  return null;
}
