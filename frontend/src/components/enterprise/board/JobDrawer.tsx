import { useRef } from 'react'
import ActionDialog from '../../ActionDialog'
import { useTrendSource } from '../../../lib/useTrendRefresh'
import { BoardError } from './BoardPrimitives'
import { Building2, Loader2, MapPin, X } from 'lucide-react'

export interface DrawerQuery {
  city?: string
  field?: string
  experience?: string
  education?: string
  salary?: string
  skill?: string
  also_skill?: string
  cluster_id?: number
  reference_job?: number
}

interface JobItem {
  id: number
  title: string
  company: string
  city: string
  field: string
  salary_min: number | null
  salary_max: number | null
  salary_mid_k: number | null
  education: string
  experience: string
  skills: string[]
  source: string
}

export default function JobDrawer({
  onClose, title, subtitle, query,
}: {
  onClose: () => void
  title: string
  subtitle?: string
  query: DrawerQuery
}) {
  const close = useRef<HTMLButtonElement>(null)
  const params = new URLSearchParams({ limit: '30' })
  Object.entries(query).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') params.set(k, String(v))
  })
  const { data, loading, failed, retry } = useTrendSource<{items: JobItem[]; total: number}>(
    `/api/enterprise/data-board/jobs?${params}`, 0,
  )
  const { items, total } = data ?? { items: [], total: 0 }

  return (
    <ActionDialog label={title} className="xt-board-drawer" onClose={onClose}>
      <aside className="flex h-full flex-col">
        <header className="flex items-start justify-between gap-4 border-b px-5 py-4"
          style={{ borderColor: 'var(--color-outline-variant)' }}>
          <div className="min-w-0">
            <h2 className="text-base font-bold" style={{ color: 'var(--color-on-surface)' }}>{title}</h2>
            <p aria-live="polite" className="mt-1 text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>
              {subtitle && <span className="block">{subtitle}</span>}
              {data && `共 ${total} 个匹配岗位${items.length < total ? `，按月薪中点显示前 ${items.length} 个` : ''}`}
            </p>
          </div>
          <button ref={close} onClick={onClose} className="shrink-0 rounded-md p-3 transition-colors hover:bg-[var(--color-surface-container-high)]"
            style={{ color: 'var(--color-on-surface-variant)' }} aria-label="关闭">
            <X className="h-4 w-4" />
          </button>
        </header>

        <div tabIndex={items.length ? 0 : undefined} role="region" aria-label="匹配岗位列表" className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3">
          {loading && (
            <div role="status" className="flex h-40 items-center justify-center gap-2 text-xs"
              style={{ color: 'var(--color-on-surface-variant)' }}>
              <Loader2 className="h-4 w-4 animate-spin" /> 加载岗位…
            </div>
          )}
          {failed && <BoardError label="岗位明细" retry={() => {
            close.current?.focus({ preventScroll: true })
            retry()
          }} />}
          {data && items.length === 0 && (
            <div className="flex h-40 items-center justify-center text-xs"
              style={{ color: 'var(--color-on-surface-variant)' }}>
              当前筛选下没有可展示的岗位
            </div>
          )}
          {data && items.map(item => (
            <article key={item.id} className="mb-2 rounded-xl border px-3.5 py-3"
              style={{ borderColor: 'var(--color-outline-variant)' }}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold" style={{ color: 'var(--color-on-surface)' }}>{item.title}</h3>
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs"
                    style={{ color: 'var(--color-on-surface-variant)' }}>
                    <span className="inline-flex items-center gap-1"><Building2 className="h-3 w-3" />{item.company}</span>
                    <span className="inline-flex items-center gap-1"><MapPin className="h-3 w-3" />{item.city}</span>
                    <span>{item.experience}</span>
                    <span>{item.education}</span>
                  </div>
                </div>
                <span className="shrink-0 text-sm font-bold tabular-nums" style={{ color: 'var(--color-primary)' }}>
                  {item.salary_mid_k != null && item.salary_min != null && item.salary_max != null
                    ? item.salary_min === item.salary_max ? `${item.salary_min / 1000}K` : `${item.salary_min / 1000}–${item.salary_max / 1000}K`
                    : <span className="text-xs text-[var(--color-on-surface-variant)]">暂无可比月薪</span>}
                </span>
              </div>
              <div className="mt-2 flex flex-wrap gap-1">
                {item.skills.map(skill => (
                  <span key={skill} className="rounded px-1.5 py-0.5 text-xs" data-match={query.skill === skill || query.also_skill === skill}
                    style={{ background: 'var(--color-surface-container)', color: 'var(--color-on-surface-variant)' }}>
                    {skill}
                  </span>
                ))}
                <span className="ml-auto text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>
                  {item.source} · {item.field}
                </span>
              </div>
            </article>
          ))}
        </div>
      </aside>
    </ActionDialog>
  )
}
