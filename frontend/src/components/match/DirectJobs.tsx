import { Suspense, lazy, useId, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'

const ApplyJobCard = lazy(() => import('../apply/ApplyJobCard').catch(() => ({
  default: () => <p role="alert">暂时无法打开联系窗口。请检查网络后刷新页面。</p>,
})))

type Opening = {
  reference: string
  title: string
  company: string
  location: string
  salary: string
  education: string
  experience: string
  skills: string[]
  description: string
  published_at: string
}

export type DirectResults = {items: Opening[]; has_more: boolean}

export type DirectVisit = { initial: string; remember: (reference: string) => void }

function OpeningRow({ job, visit, reload }: {job: Opening; visit: DirectVisit; reload: () => void}) {
  const restore = visit.initial === job.reference
  const [open, setOpen] = useState(restore)
  const id = useId()
  return <article className="xt-direct">
    <h3>
      <button data-restored-opening={restore || undefined} aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={() => { visit.remember(open ? '' : job.reference); setOpen(!open) }}>
        <span className="min-w-0 space-y-1">
          <span className="flex items-baseline flex-wrap gap-x-3 font-semibold">
            {job.title}
            <span className="text-sm text-[var(--color-primary)]">{job.salary}</span>
          </span>
          <span className="block text-sm xt-muted">
            {[job.company, job.location, job.experience, job.education].filter(Boolean).join(' · ')}
          </span>
        </span>
        <span className="xt-link text-sm shrink-0">{open ? '收起' : '查看并咨询'}<ChevronRight className="xt-disclosure" size={16}/></span>
      </button>
    </h3>
    {open && <div id={id} className="xt-pop space-y-3 pb-4">
      <p className="xt-muted text-xs">企业发布于 {job.published_at}</p>
      {!!job.skills.length && <div className="flex flex-wrap gap-1">
        {job.skills.map(s => <span key={s} className="xt-tag">{s}</span>)}
      </div>}
      <p className="whitespace-pre-wrap text-sm leading-relaxed">{job.description}</p>
      <div className="xt-inquiry" onClickCapture={() => visit.remember(job.reference)}>
        <Suspense fallback={<p className="xt-muted text-sm" role="status">正在确认联系渠道…</p>}>
          <ApplyJobCard job={job} onRefresh={reload} />
        </Suspense>
      </div>
    </div>}
  </article>
}

export default function DirectJobs({ result, page, visit, onPage, reload }: {
  visit: DirectVisit
  result: DirectResults; page: number; onPage: (page: number) => void; reload: () => void
}) {
  return <section className="xt-card px-4 sm:px-5" aria-label="认证企业直招">
    <header className="flex flex-wrap gap-2 py-3 items-center justify-between">
      <h2 className="text-sm font-semibold">认证企业直招</h2>
      {(page > 1 || result.has_more) && <div className="flex gap-2 items-center text-sm tabular-nums">
        <button className="xt-link size-9" onClick={() => onPage(page-1)} disabled={page <= 1} aria-label="上一组直招岗位"><ChevronLeft size={18}/></button>
        <span role="status">第 {page} 组</span>
        <button className="xt-link size-9" onClick={() => onPage(page+1)} disabled={!result.has_more} aria-label="下一组直招岗位"><ChevronRight size={18}/></button>
      </div>}
    </header>
    {!result.items.length && <p className="text-sm xt-muted pb-3">这组岗位已更新，可继续翻页。</p>}
    {result.items.map(job => <OpeningRow key={job.reference} job={job} visit={visit} reload={reload} />)}
  </section>
}
