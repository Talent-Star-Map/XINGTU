import DirectJobs, { type DirectResults, type DirectVisit } from './DirectJobs'
import LiveSearchInput from '../LiveSearchInput'
import { useRef, useState } from 'react'
import { Search, SlidersHorizontal, X, MapPin, Target, ArrowUpDown, Check } from 'lucide-react'
import { recommendationOrder, visibleJobSkills } from '../../lib/recommendationOrder'
import { useLocations } from './regionData'

export interface JobSummary {
  id: number
  title: string
  company: string
  salary: string
  location: string
  skills: string[]
  search_skill?: string
  collected_at?: string
  has_source_link?: boolean
  source?: string
}

export interface JobFilters {
  keyword: string
  province: string
  city: string
  district: string
  period?: '' | '7d' | '30d'
}

export type SortKey = 'match' | 'salary-desc' | 'salary-asc'

export interface Recommendation {
  job_id: number
  job?: JobSummary
  overall: number
  matched_skills_full?: string[]
  missing_skills_full?: string[]
  matched_count: number
  job_skill_count: number
}

interface Props {
  jobs: JobSummary[]
  total: number | null
  direct?: DirectResults
  directVisit: DirectVisit
  directError?: boolean
  directPage: number
  onDirectPage: (page: number) => void
  recommendations: Recommendation[]
  recommended: boolean
  coverage?: { total: number; tagged: number }
  hasSkills: boolean
  loading: boolean
  error: string
  filters: JobFilters
  onFiltersChange: (f: JobFilters) => void
  sort: SortKey
  onSortChange: (s: SortKey) => void
  onSelectJob: (job: JobSummary) => void
  onDiagnose: (job: JobSummary) => void
  onRetry: () => void
  onExit: () => void
}

/** Only a complete recommendation set can be sorted locally. */
export function sortJobs(jobs: JobSummary[], sort: SortKey, recs: Recommendation[]): JobSummary[] {
  if (sort === 'match') {
    const rank = new Map(recommendationOrder(recs).map((r, i) => [r.job_id, i]))
    return [...jobs].sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity))
  }
  const min = (value: string) => Number(/^(\d+(?:\.\d+)?)K/i.exec(value)?.[1])
  return [...jobs].sort((a, b) => {
    const x = min(a.salary)
    const y = min(b.salary)
    if (isNaN(x) || isNaN(y)) return Number(isNaN(x)) - Number(isNaN(y))
    return sort === 'salary-desc' ? y - x : x - y
  })
}

export default function JobSelector({
  jobs, total, recommendations, recommended, coverage, hasSkills,
  direct, directVisit, directPage, directError, onDirectPage, loading, error, onRetry, onExit,
  filters, onFiltersChange, sort, onSortChange, onSelectJob, onDiagnose,
}: Props) {
  const [showFilters, setShowFilters] = useState(false)
  const toggle = useRef<HTMLButtonElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const { keyword, province, city, district, period } = filters
  const { places, error: unavailable, refresh } = useLocations(showFilters)
  const provinces = Array.from(new Set(places?.map(p => p.province).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'zh'))
  const cities = places?.filter(p => !province || p.province === province) || []
  const districts = cities.find(p => p.city === city)?.districts || []
  const region = [province, city, district].filter(Boolean).join(' · ')
  const hasDirect = !!(direct?.items.length || direct?.has_more)
  const neutral = { province: '', city: '', district: '' }
  const filtered = !!(keyword.trim() || region || period)
  const clear = () => onFiltersChange({ keyword: '', ...neutral })
  const byId = new Map(recommendations.map(r => [r.job_id, r]))
  const compared = recommended && sort === 'match' && jobs.length === recommendations.length &&
    jobs.length > 3 && jobs[1].id !== recommendations[1].job_id

  return (
    <div className="space-y-3">
      <div className="xt-search flex items-center gap-2 sm:gap-3 flex-wrap">
        <div className="relative flex-1 min-w-0">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 pointer-events-none" />
          <LiveSearchInput ref={input} value={keyword} onValueChange={term => onFiltersChange({ ...filters, keyword: term })}
            placeholder="搜索职位、技能或公司" maxLength={256}
            aria-label="搜索职位、技能或公司" className="w-full pl-10 pr-10" />
          {keyword && <button onClick={() => { onFiltersChange({ ...filters, keyword: '' }); input.current?.focus() }}
            aria-label="清空搜索" className="absolute right-1 top-1/2 -translate-y-1/2 p-2">
            <X className="size-4" />
          </button>}
        </div>
        <button ref={toggle} onClick={() => setShowFilters(v => !v)}
          className="xt-secondary" aria-expanded={showFilters} aria-controls={showFilters ? 'xt-place-options' : undefined}>
          <SlidersHorizontal className="size-4" /> 地区
        </button>
        <select className="xt-period pl-2 pr-1" aria-label="时间范围" value={period || ''}
          onChange={e => onFiltersChange({ ...filters, period: e.target.value as JobFilters['period'] })}>
          <option value="">时间不限</option>
          <option value="7d">近 7 天</option>
          <option value="30d">近 30 天</option>
        </select>
        <div className="relative">
          <ArrowUpDown className="absolute left-3 top-1/2 -translate-y-1/2 size-4 pointer-events-none" />
          <select value={sort} onChange={e => onSortChange(e.target.value as SortKey)}
            aria-label="排序方式" className="pl-9 pr-3 appearance-none">
            <option value="match">{recommended ? '推荐排序' : hasDirect ? '最新优先' : '最近采集'}</option>
            <option value="salary-desc">薪资从高到低</option>
            <option value="salary-asc">薪资从低到高</option>
          </select>
        </div>
      </div>

      {showFilters && <div id="xt-place-options" className="xt-pop xt-search flex flex-wrap gap-2"
        onKeyDown={e => { if (e.key === 'Escape') { setShowFilters(false); toggle.current?.focus() } }}>
        {unavailable ? <button className="xt-link" onClick={refresh}>地区加载失败，重新加载</button>
          : !places ? <span role="status">正在获取可选地区…</span>
          : !places.length ? <span>暂无标注地区的岗位</span>
          : <>
            {!!provinces.length && <select className="px-3" value={province} aria-label="省份"
              onChange={e => onFiltersChange({ ...filters, ...neutral, province: e.target.value })}>
              <option value="">全部省份</option>
              {provinces.map(v => <option key={v}>{v}</option>)}
            </select>}
            <select className="px-3" value={city} aria-label="城市"
              onChange={e => onFiltersChange({ ...filters, city: e.target.value, district: '' })}>
              <option value="">全部城市</option>
              {cities.map(p => <option key={p.city}>{p.city}</option>)}
            </select>
            {!!districts.length && <select className="px-3" value={district} aria-label="区县"
              onChange={e => onFiltersChange({ ...filters, district: e.target.value })}>
              <option value="">全部区县</option>
              {districts.map(v => <option key={v}>{v}</option>)}
            </select>}
          </>}
      </div>}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm min-h-8">
        <p role="status" className="xt-muted tabular-nums min-w-32">
          {loading ? (recommended ? '正在匹配技能…' : '正在查找岗位…') : error ? '' : recommended
            ? `推荐 ${total} 个岗位${coverage ? ' · 有技能标签的市场岗位 ' + coverage.tagged.toLocaleString() + ' 个' : ''}`
            : total === null ? `${hasDirect ? '含企业直招 · ' : ''}本页 ${jobs.length} 个市场岗位`
            : hasDirect ? (total ? `含企业直招 · 市场岗位 ${total.toLocaleString()} 个` : '来自认证企业的直招岗位')
            : `共 ${total.toLocaleString()} 个岗位`}
        </p>
        {region && <button className="xt-tag" onClick={() => onFiltersChange({ ...filters, ...neutral })}>{region}<X className="size-3" /></button>}
        {recommended && <button onClick={onExit} className="ml-auto xt-link">返回岗位列表</button>}
      </div>
      {period && <p className="text-xs xt-muted">
        {recommended || district ? '按最近采集日期筛选。' : '市场岗位按最近采集日期，企业直招按发布或更新日期筛选。'}
        是否在招以原文为准。
      </p>}
      {error ? <div role="alert" className="xt-pop xt-card p-5 text-sm">
        {error}<button className="xt-link ml-3" onClick={onRetry}>重试</button>
      </div> : <div className="xt-results space-y-3" aria-busy={loading} inert={loading}>
        {directError && !loading && <p role="status" className="text-sm xt-muted">
          企业直招暂时无法加载。<button className="xt-link" onClick={onRetry}>重试</button>
        </p>}
        {direct && hasDirect && <>
          <DirectJobs result={direct} visit={directVisit} page={directPage} onPage={onDirectPage} reload={onRetry}/>
          {!!jobs.length && <h2 className="text-sm font-semibold pt-2">市场岗位</h2>}
        </>}
        {loading && !jobs.length && !direct?.items.length && [0, 1, 2].map(i => (
          <div key={i} className="xt-card p-5 min-h-44" aria-hidden="true">
            <div className="h-4 w-1/3 rounded bg-[var(--color-surface-container)]" />
            <div className="h-3 w-1/4 rounded mt-3 bg-[var(--color-surface-container)]" />
          </div>
        ))}

        {/* A changed sort replaces result slots. Reusing a card at a new
            position otherwise moves focus and can shift the viewport. */}
        {jobs.map((job, slot) => {
          const rec = byId.get(job.id)
          const matched = new Set(rec?.matched_skills_full)
          const tags = rec?.missing_skills_full && rec.matched_skills_full
            ? [...rec.matched_skills_full, ...rec.missing_skills_full]
            : Array.from(new Set(job.skills))
          return (
            <article key={`${slot}:${job.id}`} className="xt-card xt-vacancy relative px-4 py-4 sm:px-5">
              <div className="flex gap-2 items-start justify-between flex-wrap">
                <h3 className="font-bold">
                  <button className="text-left after:absolute after:inset-0 after:rounded-xl" data-job-id={job.id}
                    aria-label={`${job.title} ${job.company}`} onClick={() => onSelectJob(job)}>
                    {job.title || '查看职位'}
                  </button>
                </h3>
                <span className="font-bold text-[var(--color-primary)] tabular-nums">{job.salary}</span>
              </div>
              <div className="xt-muted mt-1 text-sm flex flex-wrap items-center gap-x-3 gap-y-1">
                <span>{job.company || '企业名称暂未公开'}</span>
                {job.location && <span className="flex items-center gap-1"><MapPin className="size-3.5" />{job.location}</span>}
              </div>
              <div className="flex items-center gap-1.5 my-3 flex-wrap">
                {compared && slot === 1 && <span className="text-xs xt-muted">可对照多项技能</span>}
                {visibleJobSkills(tags, job.search_skill).map(s => (
                  <span className="xt-tag" data-hit={matched.has(s)} key={s}>
                    {matched.has(s) && <Check className="size-3" aria-label="已匹配" />}{s}
                  </span>
                ))}
                {tags.length > 6 && <span className="text-xs xt-muted">+{tags.length - 6}</span>}
                {!tags.length && <span className="text-xs xt-muted">尚未标注技能，可查看岗位描述</span>}
              </div>
              <div className="flex flex-wrap items-center gap-y-1 gap-x-3 text-xs">
                <span className="xt-muted mr-auto">
                  {job.collected_at ? `${job.collected_at} 采集` : (job.source || '采集时间未标注')}
                  {job.has_source_link === false && ' · 无原链接'}
                </span>
                {rec && <span className="font-medium text-[var(--color-primary)] tabular-nums">
                  匹配 {Math.round(rec.overall)} 分 · {rec.job_skill_count === 1
                    ? '仅 1 项技能标签，需核对岗位要求'
                    : `资料覆盖 ${rec.matched_count}/${rec.job_skill_count} 项技能`}
                </span>}
                {!!tags.length && hasSkills && <button className="relative xt-link flex items-center gap-1 ml-auto"
                  onClick={() => onDiagnose(job)}>
                  <Target className="size-3.5" /> 匹配诊断
                </button>}
              </div>
            </article>
          )
        })}
        {!loading && !jobs.length && !hasDirect && (
          <div className="text-center py-10 text-sm xt-muted">
            {recommended ? (filtered ? '当前条件下暂无技能匹配的市场岗位。' : '暂时没有技能匹配的岗位，可调整技能或浏览全部岗位。')
              : directError ? '市场岗位中暂无符合条件的结果。'
              : filtered ? '没有符合条件的岗位。' : '暂无岗位数据'}
            {filtered && <button className="xt-link" onClick={clear}>清空筛选</button>}
          </div>
        )}
      </div>}
    </div>
  )
}
