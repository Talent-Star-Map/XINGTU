import { useState, useEffect, useRef, useMemo, useLayoutEffect } from 'react'
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react'
import { JSNav, type JSNavParams } from '../../lib/NavContext'
import { useLearning } from '../../lib/LearningContext'
import { useMatchVisit } from '../../lib/useMatchVisit'
import { selectedMatchSkills, useMatchSession, type MatchSession } from '../../lib/matchSession'
import JobSelector, { type JobSummary, type JobFilters, type SortKey, type Recommendation, sortJobs } from '../../components/match/JobSelector'
import type { DirectResults } from '../../components/match/DirectJobs'
import ResumeUploader from '../../components/match/ResumeUploader'

import '../../components/match/match.css'

const PAGE_SIZE = 20
const emptyFilters = { keyword: '', province: '', city: '', district: '' }

type Search = { filters: JobFilters; page: number; sort: SortKey; directPage?: number }
type Results = {
  jobs: JobSummary[]
  total: number
  direct?: DirectResults
  directError?: boolean
  recommendations: Recommendation[]
  coverage?: { total: number; tagged: number }
}

function restore(session: MatchSession, saved: string | null | undefined, mode?: JSNavParams['matchMode']) {
  const fallback: Search = { filters: emptyFilters, page: 1, sort: 'match' }
  const selected = selectedMatchSkills(session)
  let search = fallback
  let anchor = 0
  let recommended = mode === 'recommend'
  let recSort: SortKey = 'match'
  try {
    const previous = JSON.parse(saved || 'null')
    const q = previous?.search
    const validSort = (value: unknown) => value === 'match' || value === 'salary-asc' || value === 'salary-desc'
    if (!mode && q?.filters && Object.keys(emptyFilters).every(k => typeof q.filters[k] === 'string')
        && (q.filters.period == null || ['', '7d', '30d'].includes(q.filters.period))
        && Number.isSafeInteger(q.page) && q.page > 0 && validSort(q.sort)
        && (q.directPage == null || (Number.isSafeInteger(q.directPage) && q.directPage >= 1 && q.directPage <= 100000))
        && typeof previous.recommended === 'boolean' && Number.isSafeInteger(previous.anchor)) {
      search = previous.search
      anchor = previous.anchor
      recommended = previous.recommended
      recSort = validSort(previous.recSort) ? previous.recSort : 'match'
    }
  } catch { /* A malformed draft should never prevent browsing. */ }
  return { selected, search, anchor, recommended, recSort }
}

class FilterUnavailable extends Error {}

async function loadJobs(query: Search, skills: string[] | null, signal: AbortSignal): Promise<Results> {
  const { filters, page, sort } = query
  const scope: Record<string, string> = {}
  if (filters.keyword.trim()) scope.keyword = filters.keyword.trim()
  if (filters.province) scope.province = filters.province
  if (filters.city) scope.exact_city = filters.city
  if (filters.district) scope.district = filters.district
  if (filters.period) scope.period = filters.period
  if (skills) {
    const r = await fetch('/api/match/recommend?n=10', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ skills, n: 10, ...scope, smart: true }), signal,
    })
    const d = await r.json()
    if (!r.ok || !d.success || !Array.isArray(d.data)) throw new Error()
    if (Object.keys(scope).length && !d.filters_applied) {
      throw new FilterUnavailable('暂时无法按所选条件匹配，请返回岗位列表。')
    }
    const recommendations: Recommendation[] = d.data
    let jobs = recommendations.flatMap(rec => rec.job ? [rec.job] : [])
    // Retain compatibility while the API and web client roll out separately.
    if (jobs.length !== recommendations.length) {
      const ids = recommendations.map(item => item.job_id).join(',')
      const response = await fetch('/api/jobs?ids=' + encodeURIComponent(ids), { signal })
      const items = await response.json()
      if (!response.ok || !items.success || !Array.isArray(items.data)) throw new Error()
      jobs = items.data
    }
    return { jobs, total: jobs.length, recommendations, coverage: d.coverage }
  }

  const params = new URLSearchParams({ page: String(page), size: String(PAGE_SIZE), sort, ...scope, smart: 'true' })
  if (page === 1 && !filters.district) params.set('direct_page', String(query.directPage || 1))
  const r = await fetch('/api/jobs?' + params, { signal })
  const d = await r.json()
  if (!r.ok || !d.success || !Array.isArray(d.data)) throw new Error()
  if (filters.period && d.period !== filters.period) {
    throw new FilterUnavailable('时间筛选暂时不可用，请稍后重试或选择“时间不限”。')
  }
  return { jobs: d.data, total: d.total ?? d.data.length, recommendations: [],
    direct: Array.isArray(d.direct?.items) ? d.direct : undefined, directError: d.direct?.unavailable === true }
}

export default function JobMatch() {
  const { setPage, params } = JSNav.use()
  const session = useMatchSession()
  const { initial: visit, remember } = useMatchVisit(session, 'match')
  const [initial] = useState(() => restore(session, visit?.jt_search, params.matchMode))
  const { masteredSkills, skillsLoading, skillsError, refreshSkills } = useLearning()
  const profile = useMemo(() => Array.from(masteredSkills), [masteredSkills])
  const [selected, setSelected] = useState(initial.selected)
  const skills = selected ?? profile
  const [recommended, setRecommended] = useState(initial.recommended)
  const [search, setSearch] = useState(initial.search)
  const [recSort, setRecSort] = useState(initial.recSort)
  const [inputPage, setInputPage] = useState('')
  const [retry, setRetry] = useState(0)
  const [error, setError] = useState('')
  const [storageError, setStorageError] = useState(false)
  const [loading, setLoading] = useState(true)
  const [result, setResult] = useState<Results>({ jobs: [], total: 0, recommendations: [] })
  const { filters, page, sort } = search
  const { jobs, total, recommendations, coverage } = result
  const anchor = useRef(initial.anchor)
  const jump = useRef(false)
  const list = useRef<HTMLDivElement>(null)
  const debounce = useRef(false)
  const waiting = recommended && !selected && skillsLoading
  // A profile refresh that resolves to the same skills must not restart a search.
  const requestSkills = recommended ? JSON.stringify(skills) : null

  useLayoutEffect(() => {
    remember('jt_search', JSON.stringify({ search, recommended, recSort, anchor: anchor.current }))
  }, [search, recommended, recSort, remember])

  useEffect(() => {
    if (waiting) return
    const requested = requestSkills ? JSON.parse(requestSkills) : null
    if (requested && !requested.length) { setRecommended(false); return }
    const op = new AbortController()
    let active = true
    setError('')
    setLoading(true)
    let timeout = 0
    const fetchResults = async () => {
      timeout = window.setTimeout(() => op.abort(), 15000)
      try {
        const value = await loadJobs(search, requested, op.signal)
        if (!active || !session.current()) return
        if (!requested && page > Math.max(1, Math.ceil(value.total / PAGE_SIZE))) {
          setSearch({ ...search, page: Math.max(1, Math.ceil(value.total / PAGE_SIZE)) })
          return
        }
        if (value.direct && (search.directPage || 1) > 1 && !value.direct.has_more && value.direct.items.length === 0) {
          setSearch({ ...search, directPage: 1 })
          return
        }
        setResult(value)
      } catch (cause) {
        if (active) setError(cause instanceof FilterUnavailable ? cause.message
          : requested ? '推荐暂时无法加载，已保留所选技能' : '暂时无法加载岗位，已保留筛选条件')
      } finally {
        window.clearTimeout(timeout)
        if (active) setLoading(false)
      }
    }
    const timer = window.setTimeout(fetchResults, debounce.current ? 230 : 0)
    debounce.current = false
    return () => { active = false; op.abort(); window.clearTimeout(timeout); window.clearTimeout(timer) }
  }, [search, requestSkills, waiting, retry, session, page])

  useLayoutEffect(() => {
    if (error || loading || !list.current) return
    const target = anchor.current ? list.current.querySelector<HTMLElement>(`[data-job-id="${anchor.current}"]`) : null
    if (target || jump.current) {
      const node = target || list.current
      node.focus({ preventScroll: true })
      node.scrollIntoView({ block: target ? 'center' : 'start', behavior: 'instant' })
    }
    jump.current = false
    anchor.current = 0
  }, [result, loading, error])

  function changeSearch(next: Search) {
    anchor.current = 0
    debounce.current = next.filters.keyword !== filters.keyword && !!next.filters.keyword
    setInputPage('')
    setSearch({ ...next, directPage: 1 })
  }

  function choose(next: string[] | null, match: boolean) {
    if (next) session.setItem('jt_selected_skills', JSON.stringify(next))
    else session.removeItem('jt_selected_skills')
    setSelected(next)
    setRecSort('match')
    setRecommended(match)
    if (match) setRetry(n => n + 1)
  }

  function open(job: JobSummary, diagnose: boolean) {
    if (loading || error) return
    const saved = session.setItem(diagnose ? 'jt_diagnosis_job' : 'jt_job_detail', JSON.stringify(job))
      && session.setItem('jt_diagnosis_skills', JSON.stringify(skills))
    if (!saved) { setStorageError(true); return }
    const back = JSON.stringify({ search, recommended, recSort, anchor: job.id })
    remember('jt_search', back)
    session.setItem('jt_search', back)
    if (diagnose) session.removeItem('jt_diagnosis_result')
    setPage(diagnose ? 'diagnosis' : 'job-detail')
  }

  const totalPages = recommended ? 1 : Math.max(1, Math.ceil(total / PAGE_SIZE))
  const displayJobs = recommended ? sortJobs(jobs, recSort, recommendations) : jobs
  const jumpToPage = (p: number) => {
    if (!Number.isSafeInteger(p)) return
    jump.current = true
    changeSearch({ ...search, page: Math.max(1, Math.min(p, totalPages)) })
  }

  const getPageNumbers = () => {
    if (totalPages <= 7) return Array.from({ length: totalPages }, (_, i) => i + 1)
    const pages: (number | '...')[] = [1]
    if (page > 3) pages.push('...')
    for (let i = Math.max(2, page - 1); i <= Math.min(totalPages - 1, page + 1); i++) pages.push(i)
    if (page < totalPages - 2) pages.push('...')
    pages.push(totalPages)
    return pages
  }

  const pageBtn = 'p-2 rounded-lg disabled:opacity-30 hover:bg-black/5 transition-colors'

  return (
    <div className="xt-match max-w-[1200px] mx-auto px-4 sm:px-6 py-5 sm:py-8 space-y-5">
      <h1 className="text-xl font-bold">岗位匹配</h1>
      <ResumeUploader skills={skills} custom={!!selected}
        loading={skillsLoading && !selected} error={skillsError}
        onRetry={refreshSkills} onChoose={choose} onGoToResume={() => setPage('resume')}
        recommended={recommended} analyzing={recommended && loading} />
      {storageError && <p role="alert">无法保存当前选择，请允许此站点使用浏览器存储后重试。</p>}
      <div ref={list} tabIndex={-1} className="scroll-mt-4 outline-none">
        <JobSelector jobs={displayJobs} total={total} recommendations={recommendations}
          direct={result.direct} directError={result.directError} directPage={search.directPage || 1}
          onDirectPage={next => { jump.current = true; setSearch({ ...search, directPage: next }) }}
          recommended={recommended} coverage={coverage} hasSkills={skills.length > 0}
          loading={loading} error={error} onRetry={() => setRetry(n => n + 1)}
          onExit={() => setRecommended(false)}
          filters={filters}
          onFiltersChange={next => changeSearch({ ...search, filters: next, page: 1 })}
          sort={recommended ? recSort : sort}
          onSortChange={next => recommended ? setRecSort(next) : changeSearch({ ...search, sort: next, page: 1 })}
          onSelectJob={job => open(job, false)}
          onDiagnose={job => open(job, true)} />
      </div>
      {!recommended && !error && totalPages > 1 && (
        <nav aria-label="岗位分页" className="flex items-center justify-center gap-1 pt-4 flex-wrap">
          <button disabled={page === 1} onClick={() => jumpToPage(1)} aria-label="第一页"
            className={pageBtn} style={{ color: 'var(--color-on-surface-variant)' }}>
            <ChevronsLeft className="h-4 w-4" />
          </button>
          <button disabled={page === 1} onClick={() => jumpToPage(page - 1)} aria-label="上一页"
            className={pageBtn} style={{ color: 'var(--color-on-surface-variant)' }}>
            <ChevronLeft className="h-4 w-4" />
          </button>
          {getPageNumbers().map((n, i) =>
            n === '...' ? (
              <span key={`e${i}`} className="px-1 text-sm" style={{ color: 'var(--color-on-surface-variant)' }}>...</span>
            ) : (
              <button key={n} aria-current={n === page ? 'page' : undefined} onClick={() => jumpToPage(n)}
                className="w-9 h-9 rounded-lg text-sm font-medium transition-all"
                style={{
                  background: n === page ? 'var(--color-primary)' : 'transparent',
                  color: n === page ? 'var(--color-on-primary)' : 'var(--color-on-surface-variant)',
                }}>{n}</button>
            )
          )}
          <button disabled={page === totalPages} onClick={() => jumpToPage(page + 1)} aria-label="下一页"
            className={pageBtn} style={{ color: 'var(--color-on-surface-variant)' }}>
            <ChevronRight className="h-4 w-4" />
          </button>
          <button disabled={page === totalPages} onClick={() => jumpToPage(totalPages)} aria-label="最后一页"
            className={pageBtn} style={{ color: 'var(--color-on-surface-variant)' }}>
            <ChevronsRight className="h-4 w-4" />
          </button>
          <span className="text-sm mx-3" style={{ color: 'var(--color-on-surface-variant)' }}>共 {total.toLocaleString()} 条</span>
          <span className="text-sm" style={{ color: 'var(--color-on-surface-variant)' }}>第</span>
          <input type="number" min={1} max={totalPages} value={inputPage} aria-label="跳转到页码"
            onChange={e => setInputPage(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && inputPage) jumpToPage(Number(inputPage)) }}
            className="w-12 h-8 rounded border text-center text-sm outline-none focus:border-[var(--color-primary)]"
            style={{ borderColor: 'var(--color-outline-variant)', color: 'var(--color-on-surface)' }} />
          <span className="text-sm" style={{ color: 'var(--color-on-surface-variant)' }}>/ {totalPages} 页</span>
          <button onClick={() => inputPage && jumpToPage(Number(inputPage))}
            className="h-8 px-3 ml-1 rounded-lg text-sm font-medium"
            style={{ background: 'var(--color-primary)', color: 'var(--color-on-primary)' }}>跳转</button>
        </nav>
      )}
    </div>
  )
}
