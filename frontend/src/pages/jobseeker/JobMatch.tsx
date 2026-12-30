import { useState, useEffect, useRef, useMemo, useLayoutEffect } from 'react'
import JobPager from '../../components/match/JobPager'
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
  total: number | null
  market?: Search
  direct?: DirectResults
  directError?: boolean
  recommendations: Recommendation[]
  coverage?: { total: number; tagged: number }
}

function restore(session: MatchSession, saved: string | null | undefined, workspaceId: string | undefined, mode?: JSNavParams['matchMode']) {
  const fallback: Search = { filters: emptyFilters, page: 1, sort: 'match' }
  const selected = selectedMatchSkills(session)
  let search = fallback
  let anchor = 0
  let opening = ''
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
      if (workspaceId && previous.workspaceId === workspaceId && typeof previous.opening === 'string' && /^[0-9a-f]{32}$/.test(previous.opening)) opening = previous.opening
      recommended = previous.recommended
      recSort = validSort(previous.recSort) ? previous.recSort : 'match'
    }
  } catch { /* A malformed draft should never prevent browsing. */ }
  return { selected, search, anchor, opening, recommended, recSort }
}

class FilterUnavailable extends Error {}

function marketFilters(filters: JobFilters) {
  const scope: Record<string, string> = {}
  if (filters.keyword.trim()) scope.keyword = filters.keyword.trim()
  if (filters.province) scope.province = filters.province
  if (filters.city) scope.exact_city = filters.city
  if (filters.district) scope.district = filters.district
  if (filters.period) scope.period = filters.period
  return scope
}

async function loadJobs(query: Search, skills: string[] | null, signal: AbortSignal): Promise<Results> {
  const { filters, page, sort } = query
  const scope = marketFilters(filters)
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

  const params = new URLSearchParams({ page: String(page), size: String(PAGE_SIZE), sort, ...scope, smart: 'true', count: 'page' })
  if (page === 1 && !filters.district) params.set('direct_page', String(query.directPage || 1))
  const r = await fetch('/api/jobs?' + params, { signal })
  const d = await r.json()
  if (!r.ok || !d.success || !Array.isArray(d.data)) throw new Error()
  if (filters.period && d.period !== filters.period) {
    throw new FilterUnavailable('时间筛选暂时不可用，请稍后重试或选择“时间不限”。')
  }
  return { jobs: d.data, market: query, total: d.total === null && d.has_more === true ? null : d.total ?? d.data.length, recommendations: [],
    direct: Array.isArray(d.direct?.items) ? d.direct : undefined, directError: d.direct?.unavailable === true }
}

export default function JobMatch() {
  const { setPage, params, workspaceId } = JSNav.use()
  const session = useMatchSession()
  const { initial: visit, remember, restored } = useMatchVisit(session, 'match')
  const [initial] = useState(() => restore(session, visit?.jt_search, workspaceId, params.matchMode))
  const { masteredSkills, skillsLoading, skillsError, refreshSkills } = useLearning()
  const profile = useMemo(() => Array.from(masteredSkills), [masteredSkills])
  const [selected, setSelected] = useState(initial.selected)
  const skills = selected ?? profile
  const [recommended, setRecommended] = useState(initial.recommended)
  const [search, setSearch] = useState(initial.search)
  const [recSort, setRecSort] = useState(initial.recSort)
  const [retry, setRetry] = useState(0)
  const [error, setError] = useState('')
  const [storageError, setStorageError] = useState(false)
  const [loading, setLoading] = useState(true)
  const [result, setResult] = useState<Results>({ jobs: [], total: 0, recommendations: [] })
  const { filters, page, sort } = search
  const { jobs, total, recommendations, coverage } = result
  const anchor = useRef(initial.anchor)
  const returnOpening = useRef(restored ? initial.opening : '')
  const [changedOpening, setChangedOpening] = useState(false)
  const jump = useRef(false)
  const list = useRef<HTMLDivElement>(null)
  const debounce = useRef(false)
  const waiting = recommended && !selected && skillsLoading
  // A profile refresh that resolves to the same skills must not restart a search.
  const requestSkills = recommended ? JSON.stringify(skills) : null

  useLayoutEffect(() => {
    remember('jt_search', JSON.stringify({ search, recommended, recSort, anchor: anchor.current, workspaceId, opening: returnOpening.current }))
  }, [search, recommended, recSort, remember, workspaceId])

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
        if (!requested && value.total !== null && page > Math.max(1, Math.ceil(value.total / PAGE_SIZE))) {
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
    const opening = returnOpening.current
    const target = opening ? list.current.querySelector<HTMLElement>('[data-restored-opening]')
      : anchor.current ? list.current.querySelector<HTMLElement>(`[data-job-id="${anchor.current}"]`) : null
    if (opening && !result.directError) {
      returnOpening.current = ''
      if (!target) setChangedOpening(true)
    }
    if (target || jump.current) {
      const node = target || list.current
      node.focus({ preventScroll: true })
      node.scrollIntoView({ block: target ? 'center' : 'start', behavior: 'instant' })
    }
    jump.current = false
    anchor.current = 0
  }, [result, loading, error])

  function changeSearch(next: Search) {
    returnOpening.current = ''
    setChangedOpening(false)
    anchor.current = 0
    debounce.current = next.filters.keyword !== filters.keyword && !!next.filters.keyword
    setSearch({ ...next, directPage: 1 })
  }

  function choose(next: string[] | null, match: boolean) {
    returnOpening.current = ''
    setChangedOpening(false)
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

  const displayJobs = recommended ? sortJobs(jobs, recSort, recommendations) : jobs
  const scope = new URLSearchParams({ ...marketFilters(filters), smart: 'true' }).toString()

  return (
    <div className="xt-match max-w-[1200px] mx-auto px-4 sm:px-6 py-5 sm:py-8 space-y-5">
      <h1 className="text-xl font-bold">岗位匹配</h1>
      <ResumeUploader skills={skills} custom={!!selected}
        loading={skillsLoading && !selected} error={skillsError}
        onRetry={refreshSkills} onChoose={choose} onGoToResume={() => setPage('resume')}
        recommended={recommended} analyzing={recommended && loading} />
      {storageError && <p role="alert">无法保存当前选择，请允许此站点使用浏览器存储后重试。</p>}
      <div ref={list} tabIndex={-1} className="scroll-mt-4 outline-none">
        {changedOpening && <p role="status" className="text-sm mb-3">上次查看的直招岗位已不在本页，请确认企业最新发布的信息。</p>}
        <JobSelector jobs={displayJobs} total={total} recommendations={recommendations}
          direct={result.direct} directError={result.directError} directPage={search.directPage || 1}
          directVisit={{ initial: returnOpening.current,
            remember: opening => remember('jt_search', JSON.stringify({ search, recommended, recSort, anchor: 0, workspaceId, opening })) }}
          onDirectPage={next => { returnOpening.current = ''; setChangedOpening(false); jump.current = true; setSearch({ ...search, directPage: next }) }}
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
      {!recommended && !error && result.market?.filters === filters && (total === null || total > PAGE_SIZE) && (
        <JobPager key={scope} scope={scope} page={result.market.page} total={total} size={PAGE_SIZE}
          onPage={next => { jump.current = true; changeSearch({ ...search, page: next }) }} />
      )}
    </div>
  )
}
