import { isCompositionKey } from '../../lib/textInput'
import { memo, useRef, useState, type RefObject } from 'react'
import { ArrowUpRight, ChevronDown, FileCheck2, Search, Sparkles } from 'lucide-react'
import type { CareerSession, Message } from './useCareerSession'
import type { CareerEvent } from '../../lib/careerApi'

import { draftUrl, resumeUrl } from '../../lib/resumeLinks'
type Props = { disabled: boolean; session: RefObject<CareerSession>; latest?: boolean }

function Jobs({ event, session, disabled }: Props & { event: CareerEvent }) {
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState(false)
  const opener = useRef<HTMLButtonElement>(null)
  const jobs = event.jobs || []
  return <div className="career-jobs">
    {jobs.map((j: any) => <article key={j.job_key}>
      <h3>{j.title}</h3>
      <p>{[j.company, j.location || j.city, j.salary].filter(Boolean).join(' · ')}</p>
      {event.changed?.length > 0 && <>
        <p>已更新的内容有{event.changed.join('、')}。</p>
        <p>{[j.education, j.experience, j.skills?.join('、')].filter(Boolean).join(' · ')}</p>
      </>}
      {j.skills?.length === 1 && <p>岗位只标注了 1 项技能，请结合招聘原文核对其他要求。</p>}
      {j.matched_skills?.length > 0
        ? <div className="career-skills">资料已体现{j.matched_skills.map((s: string) => <span key={s}>{s}</span>)}</div>
        : j.skills?.length === 0
          ? <p>暂无技能标签，请查看招聘原文。</p>
          : !j.skill_gaps?.length && j.recommendation_basis && <p>{j.recommendation_basis}</p>}
      {j.skill_gaps?.length > 0 && <p>资料未体现 · {j.skill_gaps.join('、')}</p>}
      <div className="career-row">
        <button className="career-button" disabled={disabled}
          onClick={() => session.current.send({ text: '请针对这个岗位制作简历', job: j.job_key })}>
          <Sparkles size={15} aria-hidden="true"/>为此岗位制作简历
        </button>
        {event.making && <a href={disabled ? undefined : draftUrl(j.title)} aria-disabled={disabled}
          title="按此岗位起草，保留原文，不调用 AI">用原文起草</a>}
        <details><summary>匹配依据<ChevronDown size={14}/></summary>
          {typeof j.fit_score === 'number' && <p>适配参考 {j.fit_score} 分，不代表录用概率。{j.missing_information?.length ? '部分资料未填写。' : ''}</p>}
          {!event.changed?.length && j.skills?.length > 0 && <p>岗位标注 · {j.skills.join('、')}</p>}
          {!event.changed?.length && (j.education || j.experience) && <p>{[j.education, j.experience].filter(Boolean).join(' · ')}</p>}
          <p>{[j.source, j.collected_at, j.status_label].filter(Boolean).join(' · ')}</p>
          {j.source_url?.startsWith('https://') && <a href={j.source_url} target="_blank" rel="noreferrer">查看原始招聘 <ArrowUpRight size={14}/></a>}
        </details>
      </div>
    </article>)}
    {jobs.length > 0 && <button ref={opener} className="career-link" aria-expanded={search} onClick={() => setSearch(!search)}>{search ? '收起搜索' : '换个岗位'}</button>}
    {(search || !jobs.length) && <form className="career-search" onSubmit={e => {
      e.preventDefault()
      if (!query.trim() || disabled) return
      void session.current.send({ text: '查找岗位：' + query.trim(), query: query.trim() })
    }}>
      <input aria-label="搜索岗位" value={query} maxLength={80} autoFocus={search} placeholder="例如 郑州 Java" onChange={e => setQuery(e.target.value)}
        onKeyDown={e => {
          if (isCompositionKey(e.nativeEvent) || e.repeat) {
            if (e.key === 'Enter') e.preventDefault()
          } else if (search && e.key === 'Escape') {
            e.stopPropagation()
            setSearch(false)
            opener.current?.focus()
          }
        }}/>
      <button className="career-button" disabled={disabled || !query.trim()}><Search size={15}/>搜索</button>
    </form>}
    {!jobs.length && <a href={draftUrl(event.query || '')}>用已有资料起草</a>}
  </div>
}

export function Results({ items, session, disabled, latest = false }: Props & {items: CareerEvent[]}) {
  const confirm = items.some(e => e.event === 'questions' && e.confirm_memory)
  return <>{items.map((event, i) => {
    switch (event.event) {
      case 'jobs':
        return <Jobs key={i} event={event} session={session} disabled={disabled}/>
      case 'questions': {
        const questions = event.questions || []
        const text = questions.map((q: any) => q.question).join(' ')
        const review = event.confirm_memory || /个人记忆|记忆中|待确认的资料|上传材料/.test(text)
        return <div className="career-response" key={i}>
          <strong>{questions.length || review ? '还有信息需要确认' : '这份简历暂时未通过自动核对'}</strong>
          {questions.map((q: any) => q.summary
            ? <details key={q.id} className="career-check">
                <summary>{q.summary}<ChevronDown size={16}/></summary>
                <p>{q.question}</p>
              </details>
            : <p key={q.id}>{q.question}</p>)}
          {latest && <div className="career-row">
            {/个人中心|姓名/.test(text) && <a href="#/profile-home">完善个人资料</a>}
            {review && <button className="career-link" onClick={() => void session.current.loadMemory()}>核对个人记忆</button>}
            {!review && event.job_title && !!questions.length &&
              <button className="career-link" disabled={disabled} onClick={() => session.current.send({ text: '继续制作' })}>继续制作</button>}
            {event.job_title && <a className="career-button" href={draftUrl(event.job_title)}>用已有资料起草</a>}
          </div>}
        </div>
      }
      case 'stopped':
        return latest && <div className="career-row" key={i}>
          <a href={draftUrl(event.job_title)} className="career-button">用已有资料起草</a>
        </div>
      case 'resume_ready':
        return <div key={i} className="career-ready">
          <FileCheck2 size={24}/><div><strong>{event.title}</strong>
            <a className="career-button" href={resumeUrl(event.resume_id)}>打开这份简历 <ArrowUpRight size={16}/></a>
          </div>
        </div>
      case 'memory_candidates':
        if (confirm) return null
        return <div key={i} className="career-response">已整理 {event.facts?.length || 0} 条资料，确认后才能用于简历。
          <button className="career-link" onClick={() => void session.current.loadMemory()}>核对个人记忆</button>
        </div>
      case 'repository_evidence':
        return <div key={i} className="career-response">
          <strong>{event.repository}</strong>
          <p>仅阅读部分文件，未执行代码。需要你确认个人贡献。</p>
          {event.findings.map((f: any, j: number) => <div key={j}>
            <p>{f.description}</p><blockquote>{f.quote}</blockquote>
            <a href={f.url} target="_blank" rel="noreferrer">查看 {f.path}</a>
          </div>)}
        </div>
      case 'answer': return <p key={i}>{event.answer}</p>
      default: return null
    }
  })}</>
}

// Typing a follow-up does not have to rebuild the conversation or its job cards.
export const MessageRow = memo(function MessageRow({ item, session, disabled, latest }: Props & {item: Message}) {
  return <article className={'career-message ' + (item.role === 'user' ? 'from-me' : 'from-assistant')}>
    {!!item.content && <p>{item.content}</p>}
    {!!item.metadata?.events?.length && <Results session={session} items={item.metadata.events} disabled={disabled} latest={latest}/>}
  </article>
})
