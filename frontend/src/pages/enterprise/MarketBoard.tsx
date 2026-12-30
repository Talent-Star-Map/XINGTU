import { useEffect, useMemo, useRef, useState } from 'react'
import ActionDialog from '../../components/ActionDialog'
import { useTrendSource } from '../../lib/useTrendRefresh'
import './marketBoard.css'
import {
  ArrowDownRight, ArrowUpRight, BarChart3, Briefcase, Building2, ChevronRight,
  Database, Info, Layers, MapPin, Maximize2, Minimize2, Network, Sparkles,
  Target, TrendingUp, Users, X, Zap,
} from 'lucide-react'
import { useTheme } from '../../components/ThemeProvider'
import { EPNav } from '../../lib/NavContext'
import SkillNetwork, { fieldColor, type SkillLink, type SkillNode } from '../../components/enterprise/board/SkillNetwork'
import JobDrawer, { type DrawerQuery } from '../../components/enterprise/board/JobDrawer'
import {
  BoardCard, BoardError, DATA_COLORS, EmptyBlock, Heatmap, KpiCard, LoadingBlock, MiniBars,
  PercentBar, SampleRanks, SalaryBands, SalaryDistribution,
} from '../../components/enterprise/board/BoardPrimitives'

// ── API 类型 ────────────────────────────────────────────────

interface SalaryStats {
  sample: number
  p25: number | null
  p50: number | null
  p75: number | null
  avg: number | null
}

interface CityItem {
  city: string
  jobs: number
  share: number
  companies: number
  skills: number
  top_field: string
  salary: SalaryStats
}

interface FieldItem {
  field: string
  jobs: number
  share: number
  top_city: string
  salary: SalaryStats
}

interface OverviewData {
  kpis: {
    jobs: number
    companies: number
    cities: number
    salary_samples: number
    salary_coverage: number
    p25_salary_k: number | null
    median_salary_k: number | null
    p75_salary_k: number | null
    high_salary_ratio: number
    skills: number
  }
  cities: CityItem[]
  fields: FieldItem[]
  salary_hist: Array<{ label: string; count: number; share: number }>
  salary_by_experience: Array<{ label: string; jobs: number } & SalaryStats>
  salary_by_education: Array<{ label: string; jobs: number } & SalaryStats>
  field_city_heat: { cities: string[]; fields: string[]; values: number[][] }
  source_mix: Array<{ source: string; jobs: number; share: number; salary: SalaryStats }>
  completeness: Array<{ key: string; label: string; covered: number; total: number; pct: number }>
  salary_months: Array<{ label: string; count: number }>
  time_coverage: {
    publish_months: Array<{ month: string; count: number }>
    crawl_months: Array<{ month: string; count: number }>
    publish_samples: number
  }
  insights: string[]
  filters: {
    cities: string[]
    fields: string[]
    experiences: string[]
    educations: string[]
    salary_bands: Array<{ value: string; label: string }>
  }
  meta: {
    filtered_jobs: number
    all_jobs: number
    raw_jobs: number
    dedup_removed: number
    loaded_at: string
    is_filtered: boolean
  }
}

interface SkillItem {
  name: string
  demand: number
  share: number
  salary_sample: number
  median_salary_k: number | null
  premium_pct: number | null
  quadrant: string
  field: string
}

interface ClusterItem {
  id: number
  name: string
  tech_stack: string
  member_count: number
  global_member_count: number
  share: number
  top_city: string
  salary: SalaryStats
  top_skills: Array<{ name: string; count: number }>
}

interface SkillsData {
  filters: OverviewData['filters']
  top_skills: SkillItem[]
  network: { nodes: SkillNode[]; links: SkillLink[] }
  clusters: ClusterItem[]
  change_monitor: {
    records: number
    window: { start: string | null; end: string | null }
    added: Array<{ name: string; count: number }>
    removed: Array<{ name: string; count: number }>
    note: string
  }
  meta: {
    jobs: number
    all_jobs: number
    loaded_at: string
    salary_samples: number
    skills: number
    overall_median_salary_k: number | null
  }
}

interface BenchmarkJob {
  id: number
  title: string
  location: string
  salary_min_k: number | null
  salary_max_k: number | null
  own_mid_k: number | null
  salary_percentile: number | null
  market_salary: SalaryStats
  peer_count: number
  peer_basis: string
  salary_basis: string
  salary_sample: number
  skills: string[]
  field: string
  skill_coverage: number | null
  skill_heat: number | null
  experience_friendly: number | null
  radar: Array<{ axis: string; value: number | null }>
  competitiveness: number | null
  missing_skills: Array<{ name: string; demand: number; share: number; median_salary_k: number | null }>
  peer_top_skills: Array<{ name: string; count: number }>
}

interface BenchmarkData {
  has_jobs: boolean
  summary: {
    company_name: string
    own_jobs: number
    own_median_salary_k: number | null
    market_median_salary_k: number | null
    salary_gap_pct: number | null
    avg_competitiveness: number | null
    missing_skills: Array<{ name: string; jobs: number; median_salary_k: number | null }>
  }
  jobs: BenchmarkJob[]
  market: {
    median_salary_k: number | null
    salary_sample: number
    top_skills: Array<{ name: string; demand: number; share: number; median_salary_k: number | null }>
  }
  meta: { loaded_at: string; market_jobs: number }
}

// ── 常量与工具 ──────────────────────────────────────────────

const TABS = [
  { key: 'overview', label: '市场全景', icon: BarChart3 },
  { key: 'skills', label: '技能深潜', icon: Network },
  { key: 'benchmark', label: '招聘对标', icon: Target },
] as const
type TabKey = typeof TABS[number]['key']

const EMPTY_FILTERS = { city: '', field: '', experience: '', education: '', salary: '' }
type Filters = typeof EMPTY_FILTERS

const fmtK = (v: number | null | undefined) => (v == null ? '—' : `${v}K`)
const fmtPct = (v: number | null | undefined) => (v == null ? '—' : `${v}%`)
const signed = (v: number | null | undefined) => (v == null ? '—' : `${v > 0 ? '+' : ''}${v}%`)
const PEER_LABEL: Record<string, string> = { same_skill: '同技能', same_field: '同领域', market: '全市场' }
const peerLabel = (basis: string) => PEER_LABEL[basis] || '同技能'

const c = { primary: '#6d5efc', green: '#10b981', orange: '#f59e0b', red: '#ef4444', cyan: '#0ea5e9' }
const salaryGroupLabels: Record<string, string> = {
  高需求高溢价: '高频 · 月薪较高',
  市场标配: '高频 · 月薪持平或较低',
  小众溢价: '低频 · 月薪较高',
  长尾技能: '低频 · 月薪持平或较低',
  样本不足: '薪资样本不足',
}

function SalaryCompare({ job }: { job: BenchmarkJob }) {
  const stats = job.market_salary
  const ownMin = job.salary_min_k
  const ownMax = job.salary_max_k
  const max = Math.max(stats.p75 || 0, ownMax || 0, 10) * 1.15
  const pos = (v: number) => `${Math.min(100, Math.max(0, (v / max) * 100))}%`
  const basisLabel = job.salary_basis === 'same_skill'
    ? '市场同技能基准'
    : job.salary_basis === 'same_field'
      ? '同领域市场基准（同技能样本不足）'
      : '全市场基准（对标样本不足）'
  return (
    <div className="space-y-4">
      <div>
        <div className="mb-1.5 flex items-center justify-between text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>
          <span>{basisLabel} P25–P75</span>
          <span className="tabular-nums">
            {stats.p25 != null && stats.p75 != null ? `${stats.p25}K – ${stats.p75}K` : '样本不足'}
          </span>
        </div>
        <div className="relative h-3 rounded-full" style={{ background: 'var(--color-surface-container)' }}>
          {stats.p25 != null && stats.p75 != null && (
            <div className="absolute inset-y-1 rounded-full"
              style={{ left: pos(stats.p25), width: `${Math.max(1, ((stats.p75 - stats.p25) / max) * 100)}%`, background: 'rgba(109,94,252,0.32)' }} />
          )}
          {stats.p50 != null && (
            <div className="absolute -inset-y-0.5 w-[2px] rounded-full" style={{ left: pos(stats.p50), background: '#6d5efc' }} />
          )}
        </div>
        <div className="mt-1 flex justify-between text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>
          <span>中位 {fmtK(stats.p50)}</span>
          <span>样本 n={stats.sample}</span>
        </div>
      </div>
      <div>
        <div className="mb-1.5 flex items-center justify-between text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>
          <span>本岗位薪资区间</span>
          <span className="tabular-nums">{ownMin != null && ownMax != null ? `${ownMin}K – ${ownMax}K` : '未填写'}</span>
        </div>
        <div className="relative h-3 rounded-full" style={{ background: 'var(--color-surface-container)' }}>
          {ownMin != null && ownMax != null && (
            <div className="absolute inset-y-1 rounded-full"
              style={{ left: pos(ownMin), width: `${Math.max(2, ((ownMax - ownMin) / max) * 100)}%`, background: '#10b981' }} />
          )}
        </div>
        <div className="mt-1 flex justify-between text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>
          <span>薪资分位 {fmtPct(job.salary_percentile)}</span>
          <span>{job.salary_percentile == null ? '缺少可比薪资' : '按区间中点比较，含同薪岗位'}</span>
        </div>
      </div>
      {stats.sample < 10 && (
        <p className="rounded-md px-2 py-1 text-xs" style={{ background: 'rgba(245,158,11,0.12)', color: 'var(--color-on-surface)' }}>
          对标薪资样本不足 10 条，分位仅作参考
        </p>
      )}
    </div>
  )
}

// ── 页面 ────────────────────────────────────────────────────

export default function MarketBoard() {
  const { setPage } = EPNav.use()
  const { theme } = useTheme()
  const boardRef = useRef<HTMLDivElement>(null)

  const [tab, setTab] = useState<TabKey>('overview')
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS)
  const [selectedJobId, setSelectedJobId] = useState<number | null>(null)
  const [selection, setSelectedSkill] = useState('')
  const [drawer, setDrawer] = useState<{ title: string; subtitle?: string; query: DrawerQuery } | null>(null)
  const [noteOpen, setNoteOpen] = useState(false)
  const [present, setPresent] = useState(false)
  const query = new URLSearchParams(Object.entries(filters).filter(([, v]) => v)).toString()
  const prefix = '/api/enterprise/data-board/'
  const market = useTrendSource<OverviewData>(tab === 'overview' ? `${prefix}overview?${query}` : null, 0)
  const deep = useTrendSource<SkillsData>(tab === 'skills' ? `${prefix}skills?${query}` : null, 0)
  const comparison = useTrendSource<BenchmarkData>(tab === 'benchmark' ? `${prefix}benchmark` : null, 0)
  const current = tab === 'skills' ? deep : tab === 'benchmark' ? comparison : market
  const overview = market.data
  const skills = deep.data
  const benchmark = comparison.data
  const options = overview?.filters ?? skills?.filters ?? market.previous?.filters ?? deep.previous?.filters
  const count = overview?.meta.filtered_jobs ?? skills?.meta.jobs ?? benchmark?.meta.market_jobs
  const total = overview?.meta.all_jobs ?? skills?.meta.all_jobs
  const reportTime = current.data?.meta.loaded_at
  const scope = [
    filters.city, filters.field, filters.experience, filters.education,
    options?.salary_bands.find(x => x.value === filters.salary)?.label,
  ].filter(Boolean).join(' · ')

  useEffect(() => {
    const onFs = () => {
      if (!document.fullscreenElement) setPresent(false)
    }
    document.addEventListener('fullscreenchange', onFs)
    return () => document.removeEventListener('fullscreenchange', onFs)
  }, [])

  const setFilter = (key: keyof Filters, value: string) => {
    setSelectedSkill('')
    setFilters(f => ({ ...f, [key]: value }))
  }
  const resetFilters = () => { setSelectedSkill(''); setFilters(EMPTY_FILTERS) }
  const openJobs = (title: string, query: DrawerQuery, subtitle?: string) => setDrawer({
    title,
    query: tab === 'benchmark' ? query : { ...filters, ...query },
    subtitle: tab === 'benchmark' ? subtitle : scope || undefined,
  })

  const togglePresent = async () => {
    if (present) {
      setPresent(false)
      if (document.fullscreenElement) {
        try { await document.exitFullscreen() } catch { /* 忽略退出失败 */ }
      }
      return
    }
    // 先进入页面内演示层；全屏只是增强，被浏览器/嵌入容器拦截也不影响演示
    setPresent(true)
    try {
      if (!document.fullscreenElement) await boardRef.current?.requestFullscreen?.()
    } catch { /* 全屏不可用时保持页面内演示层 */ }
  }

  const selectedJob = useMemo(
    () => benchmark?.jobs.find(j => j.id === selectedJobId) || benchmark?.jobs[0] || null,
    [benchmark, selectedJobId],
  )

  const sourceBars = useMemo(() => {
    const list = (overview?.source_mix || []).slice(0, 6).map((s, i) => ({
      name: s.source,
      value: s.jobs,
      share: s.share,
      color: DATA_COLORS[i % DATA_COLORS.length],
    }))
    const rest = (overview?.source_mix || []).slice(6)
    if (rest.length) {
      const value = rest.reduce((s, x) => s + x.jobs, 0)
      const share = rest.reduce((s, x) => s + x.share, 0)
      list.push({ name: '其他来源', value, share: Math.round(share * 10) / 10, color: '#94a3b8' })
    }
    return list
  }, [overview])

  const selectedSkill = skills?.network.nodes.find(node => node.name === selection)?.name
    ?? skills?.network.nodes[0]?.name ?? skills?.top_skills[0]?.name ?? ''
  const selectedSkillInfo = useMemo(
    () => skills?.top_skills.find(s => s.name === selectedSkill) || null,
    [skills, selectedSkill],
  )

  const relatedSkills = useMemo(() => {
    if (!skills || !selectedSkill) return []
    return skills.network.links
      .filter(l => (typeof l.source === 'string' ? l.source : l.source.id) === selectedSkill || l.target === selectedSkill || (typeof l.target === 'object' && l.target.id === selectedSkill))
      .map(l => {
        const sourceId = typeof l.source === 'string' ? l.source : l.source.id
        const targetId = typeof l.target === 'string' ? l.target : l.target.id
        const other = sourceId === selectedSkill ? targetId : sourceId
        return { name: other, weight: l.weight, lift: l.lift }
      })
      .sort((a, b) => b.weight - a.weight)
      .slice(0, 8)
  }, [skills, selectedSkill])

  const expBands = useMemo(
    () => (overview?.salary_by_experience || []).filter(x => x.label !== '未知' && x.label !== '其他'),
    [overview],
  )
  const eduBands = useMemo(
    () => (overview?.salary_by_education || []).filter(x => x.label !== '未知' && x.label !== '其他'),
    [overview],
  )


  return (
    <div ref={boardRef}
      className={`xt-board ${present ? 'fixed inset-0 z-[95] overflow-y-auto' : 'min-h-full'}`}
      style={{
        background: theme === 'dark'
          ? 'radial-gradient(1200px 420px at 18% -10%, rgba(109,94,252,0.16), transparent), radial-gradient(900px 380px at 92% 0%, rgba(14,165,233,0.10), transparent), var(--color-background)'
          : 'radial-gradient(1200px 420px at 18% -10%, rgba(109,94,252,0.10), transparent), radial-gradient(900px 380px at 92% 0%, rgba(14,165,233,0.08), transparent), var(--color-background)',
      }}>
      <div className={`mx-auto space-y-4 px-3 py-4 sm:px-6 lg:py-6 ${present ? 'pb-24' : 'max-w-[1500px] lg:px-8'}`}>
        {/* 头部 */}
        <header className="relative overflow-hidden rounded-2xl border p-4 md:p-6"
          style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}>
          <div className="absolute -right-10 -top-16 h-56 w-56 rounded-full opacity-20 blur-3xl" style={{ background: '#6d5efc' }} />
          <div className="absolute -bottom-24 left-1/3 h-52 w-52 rounded-full opacity-10 blur-3xl" style={{ background: '#0ea5e9' }} />
          <div className="relative flex flex-wrap items-start justify-between gap-4">
            <div>
              <div className="mb-2 flex items-center gap-2 text-xs font-semibold" style={{ color: 'var(--color-primary)' }}>
                <Sparkles className="h-3.5 w-3.5" /> 企业招聘决策 · 市场洞察
              </div>
              <h1 tabIndex={-1} className="text-lg md:text-2xl font-extrabold tracking-tight" style={{ color: 'var(--color-on-surface)' }}>
                人才市场全景与技能洞察
              </h1>
              <p className="mt-1 max-w-2xl text-xs leading-relaxed" style={{ color: 'var(--color-on-surface-variant)' }}>
                按城市、领域和经验查看岗位需求，也可将本企业在招岗位与市场样本对比。
              </p>
              <div className="xt-board-stamp mt-3 flex flex-wrap items-center gap-2 text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>
                <span className="rounded-full px-2 py-0.5" style={{ background: 'var(--color-surface-container)' }}>
                  {current.failed ? '样本暂不可用' : count == null ? '正在汇总样本…' : `${tab === 'benchmark' ? '市场样本' : '样本'} ${count} 个岗位`}
                </span>
                <span className="rounded-full px-2 py-0.5" style={{ background: 'var(--color-surface-container)' }}>
                  汇总时间 {current.failed ? '—' : reportTime?.slice(5, 16) ?? '—'}
                </span>
                {present && (
                  <span className="rounded-full px-2 py-0.5 font-semibold"
                    style={{ background: 'rgba(109,94,252,0.14)', color: 'var(--color-primary)' }}>
                    {tab === 'benchmark' ? '全市场对标' : scope || '全部岗位'}
                  </span>
                )}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button onClick={() => setNoteOpen(true)}
                className="flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors hover:bg-[var(--color-surface-container-low)]"
                style={{ borderColor: 'var(--color-outline-variant)', color: 'var(--color-on-surface)' }}>
                <Info className="h-3.5 w-3.5" /> 数据说明
              </button>
              <button onClick={togglePresent}
                className="flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold text-white shadow-sm"
                style={{ background: 'linear-gradient(135deg, #6d5efc, #4f46e5)' }}>
                {present ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
                {present ? '退出演示' : '演示模式'}
              </button>
            </div>
          </div>
        </header>

        {/* Tabs */}
        <div className="xt-board-tabs flex items-center gap-1 sm:gap-2" role="group" aria-label="市场视图">
          {TABS.map(t => {
            const active = tab === t.key
            const Icon = t.icon
            return (
              <button key={t.key} aria-pressed={active} onClick={() => setTab(t.key)}
                className="relative flex flex-1 sm:flex-none justify-center items-center gap-1 rounded-lg px-1 sm:px-4 py-2 text-xs font-semibold transition-colors"
                style={{ color: active ? 'var(--color-primary)' : 'var(--color-on-surface-variant)', background: active ? 'var(--color-primary-fixed)' : 'transparent' }}>
                <Icon className="h-3.5 w-3.5" /> {t.label}
                {active && <span aria-hidden="true" className="absolute inset-x-2 -bottom-[1px] h-[2px] rounded-full" style={{ background: 'var(--color-primary)' }} />}
              </button>
            )
          })}
        </div>

        {/* 筛选 */}
        {!present && (tab === 'benchmark' ? (
          <div className="flex items-center gap-2 rounded-xl border px-3 py-2.5 text-xs"
            style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)', color: 'var(--color-on-surface-variant)' }}>
            <Target className="h-3.5 w-3.5" />
            对标使用本企业在招岗位和全部市场样本。切回市场全景或技能深潜可继续之前的筛选。
          </div>
        ) : (
          <div className="xt-board-filters flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2.5"
            style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}>
            <span className="mr-1 flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--color-on-surface-variant)' }}>
              <Layers className="h-3.5 w-3.5" /> 筛选
            </span>
            <FilterSelect value={filters.city} onChange={v => setFilter('city', v)} placeholder="全部城市"
              options={options?.cities || []} />
            <FilterSelect value={filters.field} onChange={v => setFilter('field', v)} placeholder="全部领域"
              options={options?.fields || []} />
            <FilterSelect value={filters.experience} onChange={v => setFilter('experience', v)} placeholder="全部经验"
              options={options?.experiences || []} />
            <FilterSelect value={filters.education} onChange={v => setFilter('education', v)} placeholder="全部学历"
              options={options?.educations || []} />
            <select aria-label="月薪" disabled={!options} value={filters.salary} onChange={e => setFilter('salary', e.target.value)}
              className="rounded-md border px-2 py-1.5 text-xs outline-none"
              style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface)', color: 'var(--color-on-surface)' }}>
              <option value="">全部薪资</option>
              {(options?.salary_bands || []).map(x => <option key={x.value} value={x.value}>{x.label}</option>)}
            </select>
            <button disabled={!query} onClick={resetFilters}
              className="rounded-md px-2 py-1.5 text-xs transition-colors hover:bg-[var(--color-surface-container)]"
              style={{ color: 'var(--color-on-surface-variant)' }}>
              重置
            </button>
            <span role="status" className="ml-auto min-w-[130px] text-right text-xs tabular-nums" style={{ color: 'var(--color-on-surface-variant)' }}>
              {current.failed ? '暂时无法统计' : count == null ? '正在筛选…' : `已选 ${count} / ${total ?? '—'} 个岗位`}
            </span>
          </div>
        ))}

        {/* 视图 */}
        {current.failed && <BoardError label={TABS.find(item => item.key === tab)!.label} retry={() => {
            boardRef.current?.querySelector('h1')?.focus({ preventScroll: true })
            current.retry()
          }} />}
        {current.loading && current.data && <p role="status" className="sr-only">正在更新当前样本…</p>}
        {!current.failed && tab !== 'benchmark' && count === 0 && (
          <div className="text-center py-6" role="status">
            <p className="text-sm">当前条件下没有岗位</p>
            {!!query && <button className="mt-2 rounded-lg px-3 py-2 text-sm text-[var(--color-primary)]"
              onClick={() => { if (present) void togglePresent(); resetFilters() }}>清除筛选</button>}
          </div>
        )}
        {!market.failed && count !== 0 && tab === 'overview' && (
          !overview ? <LoadingBlock label="正在汇总市场数据…" /> : (
            <div className="space-y-5">
              <div className="grid grid-cols-2 gap-2 sm:gap-3 md:grid-cols-3 xl:grid-cols-6">
                <KpiCard label="岗位样本" value={overview.kpis.jobs.toLocaleString()} suffix="个" hint={`全部样本 ${overview.meta.all_jobs} 条`} accent="#6d5efc" icon={<Briefcase className="h-4 w-4" />} />
                <KpiCard label="覆盖企业" value={overview.kpis.companies.toLocaleString()} suffix="家" hint={`${overview.kpis.cities} 个城市`} accent="#0ea5e9" icon={<Building2 className="h-4 w-4" />} />
                <KpiCard label="薪资中位数" value={fmtK(overview.kpis.median_salary_k)} suffix="" hint={`P75 ${fmtK(overview.kpis.p75_salary_k)} · 样本 ${overview.kpis.salary_samples}`} accent="#10b981" icon={<TrendingUp className="h-4 w-4" />} />
                <KpiCard label="高薪岗位占比" value={overview.kpis.salary_samples ? fmtPct(overview.kpis.high_salary_ratio) : '—'} suffix="" hint="月薪中点 ≥ 20K，占有效薪资样本" accent="#f59e0b" icon={<Zap className="h-4 w-4" />} />
                <KpiCard label="技能标签" value={overview.kpis.skills.toLocaleString()} suffix="个" hint="标准化后去重" accent="#8b5cf6" icon={<Network className="h-4 w-4" />} />
                <KpiCard label="薪资覆盖率" value={`${overview.kpis.salary_coverage}%`} suffix="" hint="仅带有效薪资的岗位" accent="#ef4444" icon={<Database className="h-4 w-4" />} />
              </div>

              {/* 结论条 */}
              {!market.failed && overview?.insights?.length ? (
                <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
                  {overview.insights.slice(0, 4).map((text, i) => (
                    <div key={text}
                      className="flex items-start gap-2 rounded-xl border px-3 py-2.5"
                      style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}>
                      <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: DATA_COLORS[i % DATA_COLORS.length] }} />
                      <p className="text-xs leading-relaxed" style={{ color: 'var(--color-on-surface)' }}>{text}</p>
                    </div>
                  ))}
                </div>
              ) : null}

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
                <BoardCard index="01" title="城市招聘需求" subtitle="按岗位数排列，选择城市查看岗位明细。"
                  className="xl:col-span-6">
                  <SampleRanks label="城市" items={overview.cities.map(city => ({
                    name: city.city, count: city.jobs, share: city.share, salary: city.salary,
                    note: <>{city.companies} 家企业<span className="hidden sm:inline"> · {city.top_field}为主</span></>,
                    show: () => openJobs(`${city.city} 岗位`, { city: city.city }),
                  }))} />
                </BoardCard>
                <BoardCard index="02" title="技术领域结构" subtitle="按标题和技能归类，选择领域可查看明细。"
                  className="xl:col-span-6">
                  <SampleRanks label="领域" items={overview.fields.map(field => ({
                    name: field.field, count: field.jobs, share: field.share, salary: field.salary,
                    note: field.top_city === '未知' ? '城市未标注' : `${field.top_city}岗位最多`,
                    show: () => openJobs(`${field.field} 岗位`, { field: field.field }),
                  }))} />
                </BoardCard>
              </div>

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
                <BoardCard index="03" title="薪资分布与累计占比" subtitle={`有效薪资样本 ${overview.kpis.salary_samples} 条，P25 ${fmtK(overview.kpis.p25_salary_k)} · P50 ${fmtK(overview.kpis.median_salary_k)} · 仅统计月薪`}
                  className="xt-board-later xl:col-span-6">
                  <SalaryDistribution bands={overview.salary_hist} />
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    {overview.salary_months.map(m => (
                      <span key={m.label} className="rounded-full px-2 py-0.5 text-xs"
                        style={{ background: 'var(--color-surface-container)', color: 'var(--color-on-surface-variant)' }}>
                        {m.label} · {m.count}
                      </span>
                    ))}
                    <span className="ml-auto text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>月数按来源标注统计</span>
                  </div>
                </BoardCard>

                <BoardCard index="04" title="经验与学历薪资带" subtitle="展示中间一半岗位的月薪区间。n 为有效样本数。"
                  className="xt-board-later xl:col-span-6">
                  <div className="grid gap-6 md:grid-cols-2">
                    <div>
                      <h3 className="mb-2 text-xs font-bold" style={{ color: 'var(--color-on-surface)' }}>按经验</h3>
                      <SalaryBands items={expBands} accent={c.primary} />
                    </div>
                    <div>
                      <h3 className="mb-2 text-xs font-bold" style={{ color: 'var(--color-on-surface)' }}>按学历</h3>
                      <SalaryBands items={eduBands} accent={c.cyan} />
                    </div>
                  </div>
                </BoardCard>
              </div>

              <BoardCard index="05" className="xt-board-later" title="各城市的招聘领域" subtitle="颜色越深，岗位越多。点选数字查看对应岗位。"
                right={<span className="text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>{overview.field_city_heat.cities.length} 城市 × {overview.field_city_heat.fields.length} 领域</span>}>
                <Heatmap cities={overview.field_city_heat.cities} fields={overview.field_city_heat.fields}
                  values={overview.field_city_heat.values}
                  onCell={(city, field, value) => {
                    if (!value) return
                    openJobs(`${city} · ${field}`, { city, field })
                  }} />
              </BoardCard>

              <details className="xt-board-sources">
                <summary>样本来源与完整性 <small>有发布日期 {overview.time_coverage.publish_samples} 条，月薪可比 {overview.kpis.salary_samples} 条</small></summary>
                <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
                  <BoardCard index="06" title="数据来源结构" subtitle="单一来源占比过高时，结果可能偏向该招聘渠道。" className="xl:col-span-4">
                    <div aria-hidden="true" className="mb-4 flex h-4 overflow-hidden rounded-lg">
                      {sourceBars.map(s => <span key={s.name} style={{ flex: s.value, background: s.color }} />)}
                    </div>
                    <div className="mt-2 space-y-1.5">
                      {sourceBars.map(s => (
                        <div key={s.name} className="flex items-center gap-2 text-xs">
                          <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: s.color }} />
                          <span className="min-w-0 flex-1 truncate" style={{ color: 'var(--color-on-surface-variant)' }}>{s.name}</span>
                          <span className="tabular-nums" style={{ color: 'var(--color-on-surface)' }}>{s.value}</span>
                          <span className="w-10 text-right tabular-nums" style={{ color: 'var(--color-on-surface-variant)' }}>{s.share}%</span>
                        </div>
                      ))}
                    </div>
                  </BoardCard>

                  <BoardCard index="07" title="字段完整率" subtitle="按当前筛选结果统计有记录的岗位比例。" className="xl:col-span-4">
                    <div className="space-y-3">
                      {overview.completeness.map(item => (
                        <div key={item.key}>
                          <div className="mb-1 flex items-center justify-between text-xs">
                            <span style={{ color: 'var(--color-on-surface-variant)' }}>{item.label}</span>
                            <span className="tabular-nums" style={{ color: 'var(--color-on-surface)' }}>{item.covered} / {item.total}</span>
                          </div>
                          <PercentBar pct={item.pct} color={item.pct >= 80 ? c.green : item.pct >= 50 ? c.orange : c.red} />
                        </div>
                      ))}
                    </div>
                  </BoardCard>

                  <BoardCard index="08" title="岗位去重与时间分布" subtitle="采集日期和招聘发布日期分别统计。" className="xl:col-span-4">
                    <div className="mb-4 space-y-2">
                      {[
                        { label: '原始岗位', value: overview.meta.raw_jobs, color: '#94a3b8' },
                        { label: '去重后样本', value: overview.meta.all_jobs, color: c.primary },
                        { label: '符合当前条件', value: overview.kpis.jobs, color: c.cyan },
                        { label: '其中月薪可比', value: overview.kpis.salary_samples, color: c.green },
                      ].map(item => (
                        <div key={item.label}>
                          <div className="mb-1 flex justify-between text-xs">
                            <span style={{ color: 'var(--color-on-surface-variant)' }}>{item.label}</span>
                            <span className="tabular-nums" style={{ color: 'var(--color-on-surface)' }}>{item.value}</span>
                          </div>
                          <div className="h-1.5 overflow-hidden rounded-full" style={{ background: 'var(--color-surface-container)' }}>
                            <div className="h-full rounded-full" style={{ width: `${(item.value / Math.max(1, overview.meta.raw_jobs)) * 100}%`, background: item.color }} />
                          </div>
                        </div>
                      ))}
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <p className="mb-1 text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>采集批次（月）</p>
                        <MiniBars items={overview.time_coverage.crawl_months.map(x => ({ label: x.month, value: x.count }))} color={c.cyan} />
                      </div>
                      <div>
                        <p className="mb-1 text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>发布时间覆盖（月）</p>
                        <MiniBars items={overview.time_coverage.publish_months.slice(-9).map(x => ({ label: x.month, value: x.count }))} color={c.orange} />
                      </div>
                    </div>
                    <p className="mt-2 text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>
                      去重移除 {overview.meta.dedup_removed} 条，有发布时间 {overview.time_coverage.publish_samples} 条
                    </p>
                  </BoardCard>
                </div>
              </details>
            </div>
          )
        )}

        {!deep.failed && count !== 0 && tab === 'skills' && (
          !skills ? <LoadingBlock label="正在计算技能共现与岗位簇…" /> : (
            <div className="space-y-5">
              <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
                <SkillBreakdown data={skills} open={skill => openJobs(`${skill.name} 相关岗位`, { skill: skill.name })} />
              </div>

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
                <BoardCard index="03" title="技能共现网络" subtitle="组合按同时提及两项技能的岗位数排序，最多显示八组。点选数字查看岗位。"
                  className="xl:col-span-8">
                  <SkillNetwork nodes={skills.network.nodes} links={skills.network.links}
                    selected={selectedSkill} onSelect={setSelectedSkill} related={relatedSkills}
                    onPair={name => openJobs(`同时要求 ${selectedSkill} 和 ${name} 的岗位`, { skill: selectedSkill, also_skill: name })}
                    theme={theme} height={present ? 560 : 450} />
                </BoardCard>

                <BoardCard index="04" title="技能详情"
                  subtitle="切换技能查看月薪和需求占比"
                  className="xl:col-span-4">
                  {selectedSkillInfo ? (
                    <div className="space-y-4">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <h3 className="text-lg font-extrabold" style={{ color: 'var(--color-on-surface)' }}>{selectedSkillInfo.name}</h3>
                          <p className="mt-0.5 flex items-center gap-1.5 text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>
                            <span className="h-2 w-2 rounded-full" style={{ background: fieldColor(selectedSkillInfo.field) }} />
                            {selectedSkillInfo.field} · {salaryGroupLabels[selectedSkillInfo.quadrant] ?? '样本不足'}
                          </p>
                        </div>
                        <span className="rounded-full px-2 py-1 text-xs font-semibold"
                          style={{ background: 'var(--color-surface-container)', color: 'var(--color-on-surface)' }}>
                          {signed(selectedSkillInfo.premium_pct)}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <MetricBox label="需求岗位" value={`${selectedSkillInfo.demand}`} hint={`覆盖 ${selectedSkillInfo.share}%`} />
                        <MetricBox label="薪资中位" value={fmtK(selectedSkillInfo.median_salary_k)} hint={`样本 ${selectedSkillInfo.salary_sample}`} />
                      </div>
                      <div>
                        <p className="mb-1.5 text-xs font-semibold" style={{ color: 'var(--color-on-surface-variant)' }}>切换到关联技能</p>
                        <div className="flex flex-wrap gap-1.5">
                          {relatedSkills.length ? relatedSkills.map(r => (
                            <button key={r.name} onClick={() => setSelectedSkill(r.name)}
                              className="rounded-full px-3 py-2 text-xs hover:underline"
                              style={{ background: 'var(--color-surface-container)', color: 'var(--color-on-surface)' }}>
                              {r.name} <span className="text-[var(--color-on-surface-variant)]">×{r.weight}</span>
                            </button>
                          )) : <span className="text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>暂无强关联</span>}
                        </div>
                      </div>
                      <button onClick={() => openJobs(`${selectedSkillInfo.name} 相关岗位`, { skill: selectedSkillInfo.name })}
                        className="flex w-full items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold text-white"
                        style={{ background: 'linear-gradient(135deg, #6d5efc, #4f46e5)' }}>
                        查看相关岗位 <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ) : (
                    <EmptyBlock title="暂无技能详情" hint="当前样本中没有可比较的技能标签。" />
                  )}
                </BoardCard>
              </div>

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
                <BoardCard index="05" title="相似岗位分组" subtitle="按当前筛选范围内的岗位数排序，点选可查看组内岗位。"
                  className="xl:col-span-8">
                  <SampleRanks label="岗位簇" items={skills.clusters.map(group => ({
                    name: group.name, count: group.member_count, share: group.share, salary: group.salary,
                    note: group.top_skills.slice(0, 3).map(tag => tag.name).join(' · ') || group.tech_stack,
                    show: () => openJobs(`岗位簇 · ${group.name}`, { cluster_id: group.id }),
                  }))} />
                </BoardCard>

                <BoardCard index="06" title="岗位技能变化" subtitle="仅统计当前筛选内的技能标签变更记录"
                  className="xl:col-span-4">
                  <div className="mb-3 flex items-center justify-between text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>
                    <span>{skills.change_monitor.window.start || '—'} ~ {skills.change_monitor.window.end || '—'}</span>
                    <span className="tabular-nums">{skills.change_monitor.records} 条记录</span>
                  </div>
                  <ChangeList title="新增提及" items={skills.change_monitor.added} color={c.green} />
                  <div className="my-3 border-t" style={{ borderColor: 'var(--color-outline-variant)' }} />
                  <ChangeList title="不再提及" items={skills.change_monitor.removed} color={c.red} />
                  <p className="mt-3 rounded-md px-2 py-1.5 text-xs leading-relaxed"
                    style={{ background: 'rgba(245,158,11,0.1)', color: 'var(--color-on-surface)' }}>
                    {skills.change_monitor.note}
                  </p>
                </BoardCard>
              </div>
            </div>
          )
        )}

        {!comparison.failed && tab === 'benchmark' && (
          !benchmark ? <LoadingBlock label="正在计算岗位竞争力…" /> : (
            !benchmark.has_jobs ? (
              <BoardCard title="还没有在招岗位" subtitle="发布岗位后，系统会用同技能市场岗位做薪资与技能对标">
                <EmptyBlock title="暂无对标数据" hint="先到「岗位管理」发布或启用一个岗位，再回到这里查看竞争力诊断。" />
                <div className="flex justify-center">
                  <button onClick={() => setPage('jobs')}
                    className="rounded-lg px-4 py-2 text-xs font-semibold text-white"
                    style={{ background: 'linear-gradient(135deg, #6d5efc, #4f46e5)' }}>
                    去岗位管理
                  </button>
                </div>
              </BoardCard>
            ) : (
              <div className="space-y-5">
                <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                  <KpiCard label="在招岗位" value={benchmark.summary.own_jobs} suffix="个" hint={benchmark.summary.company_name || '本企业'} accent="#6d5efc" icon={<Briefcase className="h-4 w-4" />} />
                  <KpiCard label="本企业薪资中位" value={fmtK(benchmark.summary.own_median_salary_k)} suffix="" hint={`市场 ${fmtK(benchmark.summary.market_median_salary_k)}`} accent="#10b981" icon={<TrendingUp className="h-4 w-4" />} />
                  <KpiCard label="相对市场差距" value={signed(benchmark.summary.salary_gap_pct)} suffix="" hint="正数=高于市场中位" accent={((benchmark.summary.salary_gap_pct ?? 0) >= 0) ? '#10b981' : '#ef4444'} icon={(benchmark.summary.salary_gap_pct ?? 0) >= 0 ? <ArrowUpRight className="h-4 w-4" /> : <ArrowDownRight className="h-4 w-4" />} />
                  <KpiCard label="平均竞争力" value={benchmark.summary.avg_competitiveness ?? '—'} suffix="/100" hint="按有数据的维度计算，仅供对照" accent="#f59e0b" icon={<Target className="h-4 w-4" />} />
                </div>

                <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
                  <BoardCard index="01" title="本企业在招岗位" subtitle="按可用指标的平均分排序，选择岗位查看比较依据" className="xl:col-span-4">
                    <div className="max-h-[590px] space-y-2 overflow-y-auto pr-1">
                      {benchmark.jobs.map(job => {
                        const active = selectedJob?.id === job.id
                        return (
                          <button key={job.id} aria-pressed={active} onClick={() => setSelectedJobId(job.id)}
                            className="w-full rounded-xl border px-3 py-2.5 text-left transition-all"
                            style={{
                              borderColor: active ? 'var(--color-primary)' : 'var(--color-outline-variant)',
                              background: active ? 'var(--color-primary-fixed)' : 'transparent',
                            }}>
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <p className="truncate text-xs font-semibold" style={{ color: 'var(--color-on-surface)' }}>{job.title}</p>
                                <p className="mt-1 flex items-center gap-2 text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>
                                  <span>{job.field}</span><span>·</span><span>{job.location || '城市未填'}</span>
                                </p>
                              </div>
                              <span className="shrink-0 rounded-md px-1.5 py-0.5 text-xs font-bold tabular-nums"
                                style={{ background: 'var(--color-surface-container)', color: 'var(--color-primary)' }}>
                                {job.competitiveness ?? '—'}
                              </span>
                            </div>
                            <div className="mt-2 flex items-center justify-between text-xs">
                              <span className="tabular-nums" style={{ color: 'var(--color-on-surface-variant)' }}>
                                {job.salary_min_k != null && job.salary_max_k != null ? `${job.salary_min_k}-${job.salary_max_k}K` : '薪资未填'}
                              </span>
                              <span className="tabular-nums" style={{ color: 'var(--color-on-surface-variant)' }}>
                                {peerLabel(job.peer_basis)}对标 {job.peer_count} 个岗位
                              </span>
                            </div>
                          </button>
                        )
                      })}
                    </div>
                  </BoardCard>

                  <div className="space-y-5 xl:col-span-8">
                    {selectedJob && (
                      <>
                        <BoardCard index="02" title={selectedJob.title}
                          subtitle={`${selectedJob.field} · ${selectedJob.location || '城市未填'} · ${peerLabel(selectedJob.peer_basis)}对标 ${selectedJob.peer_count} 个市场岗位`}
                          right={<span className="rounded-full px-2.5 py-1 text-xs font-bold"
                            style={{ background: 'var(--color-primary-fixed)', color: 'var(--color-primary)' }}>
                            竞争力 {selectedJob.competitiveness ?? '—'} / 100
                          </span>}>
                          <div className="grid gap-6 md:grid-cols-2" aria-live="polite" aria-atomic="true">
                            <div>
                              <h3 className="mb-3 text-xs font-bold" style={{ color: 'var(--color-on-surface)' }}>薪资对标</h3>
                              <SalaryCompare job={selectedJob} />
                            </div>
                            <div>
                              <h3 className="mb-1 text-xs font-bold">分项比较</h3>
                              <dl className="xt-board-dimensions">
                                {selectedJob.radar.map(item => (
                                  <div key={item.axis}>
                                    <dt>{item.axis}</dt>
                                    <dd>
                                      <span className="xt-board-scale" aria-hidden="true">
                                        {item.value != null && <span style={{ width: `${item.value}%` }} />}
                                      </span>
                                      {item.value ?? '样本不足'}
                                    </dd>
                                  </div>
                                ))}
                              </dl>
                            </div>
                          </div>
                        </BoardCard>

                        <div className="grid gap-5 md:grid-cols-2">
                          <BoardCard index="03" title="对标岗位常见、本岗位未列的技能" subtitle="按出现频次排序，点选查看岗位样本">
                            <div className="space-y-2">
                              {selectedJob.missing_skills.length ? selectedJob.missing_skills.map(skill => (
                                <button key={skill.name} onClick={() => openJobs(`${skill.name} 相关岗位`, { skill: skill.name, reference_job: selectedJob.id }, `对标岗位 · ${selectedJob.title}`)}
                                  className="w-full rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-[var(--color-surface-container-low)]">
                                  <div className="flex items-center justify-between text-xs">
                                    <span className="font-medium" style={{ color: 'var(--color-on-surface)' }}>{skill.name}</span>
                                    <span className="tabular-nums" style={{ color: 'var(--color-on-surface-variant)' }}>
                                      {skill.median_salary_k != null ? `${skill.median_salary_k}K` : '样本不足'}
                                    </span>
                                  </div>
                                  <div className="mt-1 flex items-center gap-2">
                                    <PercentBar pct={skill.share} color={c.orange} />
                                    <span className="w-12 shrink-0 text-right text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>
                                      {skill.demand} 个岗位
                                    </span>
                                  </div>
                                </button>
                              )) : selectedJob.peer_top_skills.length
                                ? <EmptyBlock title="已列出对标岗位的高频技能" />
                                : <EmptyBlock title="缺少可比较的技能样本" />}
                            </div>
                          </BoardCard>

                          <BoardCard index="04" title={`${peerLabel(selectedJob.peer_basis)}市场画像`} subtitle="✓ 表示本岗位已列出，+ 表示对标岗位常见但本岗位未列出">
                            <div className="mb-3 flex flex-wrap gap-1.5">
                              {selectedJob.peer_top_skills.map(skill => {
                                const has = selectedJob.skills.some(s => s.toLowerCase() === skill.name.toLowerCase())
                                return (
                                  <span key={skill.name} className="rounded-full px-2 py-1 text-xs"
                                    style={{
                                      background: has ? 'rgba(16,185,129,0.12)' : 'rgba(245,158,11,0.12)',
                                      color: has ? 'var(--accent-green)' : 'var(--accent-orange)',
                                    }}>
                                    {has ? '✓' : '+'} {skill.name} ×{skill.count}
                                  </span>
                                )
                              })}
                            </div>
                            <div className="rounded-lg border px-3 py-2" style={{ borderColor: 'var(--color-outline-variant)' }}>
                              <p className="text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>市场薪资中位</p>
                              <p className="mt-1 text-lg font-extrabold tabular-nums" style={{ color: 'var(--color-primary)' }}>
                                {fmtK(benchmark.market.median_salary_k)}
                              </p>
                              <p className="text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>
                                全市场有效薪资样本 {benchmark.market.salary_sample} 条
                              </p>
                            </div>
                            {selectedJob.peer_count > 0 && <button onClick={() => openJobs('对标市场岗位', { reference_job: selectedJob.id }, selectedJob.title)}
                              className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-lg border py-2 text-xs font-semibold transition-colors hover:bg-[var(--color-surface-container-low)]"
                              style={{ borderColor: 'var(--color-outline-variant)', color: 'var(--color-on-surface)' }}>
                              查看对标市场岗位 <ChevronRight className="h-3.5 w-3.5" />
                            </button>}
                          </BoardCard>
                        </div>
                      </>
                    )}
                  </div>
                </div>
              </div>
            )
          )
        )}
      </div>

      {present && (
        <button onClick={togglePresent}
          className="fixed bottom-6 right-6 z-[100] flex items-center gap-2 rounded-full px-4 py-2.5 text-xs font-semibold text-white shadow-2xl"
          style={{ background: 'linear-gradient(135deg, #6d5efc, #4f46e5)' }}>
          <Minimize2 className="h-4 w-4" /> 退出演示
        </button>
      )}
      {drawer && <JobDrawer {...drawer} onClose={() => setDrawer(null)} />}
      {noteOpen && <DataNote onClose={() => setNoteOpen(false)} />}
    </div>
  )
}

// ── 内部小组件 ──────────────────────────────────────────────

function SkillBreakdown({ data, open }: { data: SkillsData; open: (skill: SkillItem) => void }) {
  const [group, setGroup] = useState('')
  const { top_skills: items, meta } = data
  const ordered = items.map(item => item.demand).sort((a, b) => a - b)
  const half = Math.floor(ordered.length / 2)
  const mid = (ordered[half] + ordered[Math.floor((ordered.length - 1) / 2)]) / 2
  const categories = Object.entries(salaryGroupLabels).map(([key, label]) => ({
    key, label, skills: items.filter(item => item.quadrant === key),
  }))
  const selected = categories.find(item => item.key === group && item.skills.length)
  const filtered = selected?.skills ?? items
  return (
    <>
      <BoardCard index="01" title="技能需求与月薪中位差" className="xl:col-span-5"
        subtitle={items.length ? `本次选取 ${items.length} 项技能，至少 ${Math.ceil(mid)} 个岗位提及算高频。月薪与当前样本中位数（${fmtK(meta.overall_median_salary_k)}）比较。` : '按技能提及频次和有效薪资分组'}>
        {!items.length ? <EmptyBlock title="当前样本未标注技能" /> : !meta.salary_samples ? <EmptyBlock title="没有可比较的月薪" hint="仍可按岗位数查看技能需求榜。" />
          : <div className="xt-pay-groups">
            {categories.map(({ key, label, skills }) => (
              key === '样本不足' && !skills.length ? null :
              <button key={key} disabled={!skills.length} aria-pressed={group === key && !!skills.length}
                onClick={() => setGroup(group === key ? '' : key)}>
                <span>{label}</span><strong>{skills.length} 项</strong>
                <small>{skills.slice(0, 3).map(item => item.name).join(' · ') || '暂无技能'}</small>
              </button>
            ))}
            <p>点选分组筛选需求榜，再次点选可查看全部。</p>
          </div>}
      </BoardCard>
      <BoardCard index="02" title="技能需求榜" subtitle="点选查看岗位。与当前样本相比，月薪中位差为正表示较高。少于三条薪资时不计算差值。"
        className="xl:col-span-7">
        {!items.length ? <EmptyBlock title="当前样本未标注技能" /> :
          <div className="xt-board-ranks xt-skill-ranking">
            {selected && <button type="button" className="mb-2 flex min-h-10 w-full items-center justify-between gap-2 text-xs text-[var(--color-primary)]"
              onClick={() => setGroup('')}>
              <span role="status">{selected.label} · {filtered.length} 项</span><span className="shrink-0">查看全部</span>
            </button>}
            <div className="xt-board-row xt-board-labels">
              <span>技能</span><span>岗位数 · 占比</span><span>月薪中位差</span>
            </div>
            <div className="max-h-[346px] overflow-y-auto" key={group}>
              {filtered.map(skill => (
                <button key={skill.name} onClick={() => open(skill)} className="xt-board-row">
                  <span><strong>{skill.name}</strong><small>{skill.field}</small></span>
                  <span>{skill.demand} <small>{skill.share}%</small>
                    <span className="xt-board-scale" aria-hidden="true"><span style={{
                      width: `${100 * skill.demand / Math.max(1, items[0].demand)}%`, background: fieldColor(skill.field),
                    }} /></span>
                  </span>
                  <span>
                    <strong style={{ color: !skill.premium_pct ? 'inherit' : skill.premium_pct > 0 ? 'var(--accent-green)' : 'var(--accent-red)' }}>
                      {signed(skill.premium_pct)}
                    </strong>
                    <small>{fmtK(skill.median_salary_k)} · {skill.salary_sample} 条</small>
                  </span>
                  <ChevronRight size={14} aria-hidden="true" />
                </button>
              ))}
            </div>
          </div>}
      </BoardCard>
    </>
  )
}

function FilterSelect({
  value, onChange, placeholder, options,
}: {
  value: string
  onChange: (v: string) => void
  placeholder: string
  options: string[]
}) {
  return (
    <select aria-label={placeholder.replace('全部', '')} value={value} disabled={!options.length} onChange={e => onChange(e.target.value)}
      className="max-w-[140px] rounded-md border px-2 py-1.5 text-xs outline-none"
      style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface)', color: 'var(--color-on-surface)' }}>
      <option value="">{placeholder}</option>
      {value && !options.includes(value) && <option value={value}>{value}</option>}
      {options.map(option => <option key={option} value={option}>{option}</option>)}
    </select>
  )
}

function MetricBox({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg px-2.5 py-2" style={{ background: 'var(--color-surface-container-low)' }}>
      <p className="text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>{label}</p>
      <p className="mt-0.5 text-sm font-extrabold tabular-nums" style={{ color: 'var(--color-on-surface)' }}>{value}</p>
      {hint && <p className="text-[8px]" style={{ color: 'var(--color-on-surface-variant)' }}>{hint}</p>}
    </div>
  )
}

function ChangeList({ title, items, color }: { title: string; items: Array<{ name: string; count: number }>; color: string }) {
  const max = Math.max(1, ...items.map(x => x.count))
  return (
    <div>
      <p className="mb-1.5 text-xs font-semibold" style={{ color: 'var(--color-on-surface-variant)' }}>{title}</p>
      <div className="space-y-1.5">
        {items.length ? items.map(item => (
          <div key={item.name} className="grid grid-cols-[92px_1fr_26px] items-center gap-2">
            <span className="truncate text-xs" style={{ color: 'var(--color-on-surface)' }}>{item.name}</span>
            <div className="h-1.5 overflow-hidden rounded-full" style={{ background: 'var(--color-surface-container)' }}>
              <div className="h-full rounded-full" style={{ width: `${(item.count / max) * 100}%`, background: color }} />
            </div>
            <span className="text-right text-xs tabular-nums" style={{ color: 'var(--color-on-surface-variant)' }}>{item.count}</span>
          </div>
        )) : <p className="text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>无记录</p>}
      </div>
    </div>
  )
}

function DataNote({ onClose }: { onClose: () => void }) {
  return (
    <ActionDialog label="数据说明" onClose={onClose} className="xt-board-note">
      <div className="max-h-[86dvh] overflow-y-auto overscroll-contain">
        <header className="sticky top-0 z-10 flex items-center justify-between gap-4 border-b border-[var(--color-outline-variant)] bg-[var(--color-surface)] px-5 py-3">
          <h2 className="text-base font-bold">数据说明</h2>
          <button aria-label="关闭" onClick={onClose} className="rounded-md p-3 hover:bg-[var(--color-surface-container-high)]">
            <X className="h-4 w-4" />
          </button>
        </header>
        <dl className="space-y-4 p-5 text-sm leading-6">
          <div>
            <dt className="font-bold">样本范围</dt>
            <dd>汇总公开招聘信息，排除文章、政策和模型推测的岗位。标题、企业、城市和薪资范围相同的记录只计一次。汇总时间按北京时间显示，已有结果可复用五分钟。样本受平台覆盖范围影响。</dd>
          </div>
          <div>
            <dt className="font-bold">薪资和技能</dt>
            <dd>只比较上下限完整、月薪在 2,000 至 100,000 元之间的岗位，按区间中点计算，额外薪资月数单独列出。技能月薪差比较的是提及该技能的岗位和所选范围内全部有效样本的中位数。有效薪资不足三条时不计算差值。城市和经验等因素也会影响结果。</dd>
          </div>
          <div>
            <dt className="font-bold">技能关联</dt>
            <dd>每条岗位中的同义技能只计一次。共现图取前 30 个高频技能，显示共同出现至少三次、相对独立出现的预期频次达到 1.05 倍的主要关联。岗位簇按相似性分组，技能标签的变化也可能来自描述调整。</dd>
          </div>
          <div>
            <dt className="font-bold">招聘对标</dt>
            <dd>先在全部样本中找至少两项技能相同的岗位。少于八条时，优先选不少于八条的同领域岗位，再考虑任一技能相同的岗位，最后参考全部样本。薪资不足十条时再按领域、全部样本依次扩大范围。</dd>
          </div>
          <div>
            <dt className="font-bold">分数的含义</dt>
            <dd>薪资分位按月薪不超过本岗位的样本占比计算。技能覆盖比较对标岗位最常见的十项技能，热度比较本岗位技能与全样本最高频技能的出现次数。门槛友好度取经验要求高于本岗位的占比。综合分只平均有数据的指标，供调整岗位描述时参考。</dd>
          </div>
        </dl>
      </div>
    </ActionDialog>
  )
}
