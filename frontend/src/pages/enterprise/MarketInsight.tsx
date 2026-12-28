/**
 * MarketInsight — 企业端岗位图谱(画布优先)
 *
 * 图谱是页面的中心:整页只有一个头部条 + 全幅画布。
 * 其余 UI 全部悬浮在画布之上、按需出现:
 *   - 顶部居中:图例 + 适配视图/清除聚焦
 *   - 左侧:在招岗位导航(可收起)
 *   - 右侧:选中节点后才出现的诊断面板
 *   - 底部:一行可点击的市场结论(无选中时)/ 聚焦提示(有选中时)
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Briefcase, Maximize2, PanelLeft, X } from 'lucide-react'
import MarketGraph2D, { MarketGraphHandle, MarketNode } from '../../components/enterprise/MarketGraph2D'
import './market-insight.css'
import { EPNav } from '../../lib/NavContext'

interface TrendItem { name: string; net: number; added: number; removed: number }

interface GraphResp {
  nodes: MarketNode[]
  links: { source: string; target: string; type: string }[]
  stats: { jobs: number; skills: number; links: number; candidates: number }
  trends: { rising: TrendItem[]; declining: TrendItem[] }
}


/** 薪资区间条:同技能市场 P25-P75 + 中位线,叠加本岗位区间 */
function SalaryBand({ job }: { job: MarketNode }) {
  const p25 = job.market_p25_k
  const p50 = job.market_p50_k
  const p75 = job.market_p75_k
  const lo = job.salary_min_k
  const hi = job.salary_max_k
  const bench = job.bench_count ?? 0
  if (bench < 5 || p25 == null || p50 == null || p75 == null || !lo || !hi) {
    return (
      <div className="space-y-1">
        <p className="text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>
          {bench < 5 ? '相近岗位样本不足 5 个，暂不比较薪资。' : '薪资信息不完整，暂不比较。'}
        </p>
        <p className="text-xs" style={{ color: 'var(--color-on-surface)' }}>
          本岗位 {lo && hi ? `${lo}K – ${hi}K` : '面议'}
        </p>
      </div>
    )
  }
  const max = Math.max(p75, hi) * 1.1
  const pos = (v: number) => `${Math.min(100, Math.max(0, (v / max) * 100))}%`
  return (
    <div className="space-y-1.5">
      <div className="relative h-1.5 rounded-full" style={{ background: 'var(--color-surface-container)' }}>
        <div className="absolute inset-y-0 rounded-full" style={{ left: pos(p25), width: `${((p75 - p25) / max) * 100}%`, background: 'var(--color-outline-variant)' }} />
        <div className="absolute -inset-y-1 w-px" style={{ left: pos(p50), background: 'var(--color-on-surface-variant)' }} />
      </div>
      <div className="relative h-1.5 rounded-full" style={{ background: 'var(--color-surface-container)' }}>
        <div className="absolute inset-y-0 rounded-full" style={{ left: pos(lo), width: `${((hi - lo) / max) * 100}%`, background: 'var(--color-primary)' }} />
      </div>
      <div className="flex justify-between text-[11px] tabular-nums" style={{ color: 'var(--color-on-surface-variant)' }}>
        <span>本岗位 {lo}–{hi}K</span>
        <span>市场 P25/P50/P75:{p25}/{p50}/{p75}K</span>
      </div>
    </div>
  )
}

export default function MarketInsight() {
  const { setPage } = EPNav.use()
  const graphRef = useRef<MarketGraphHandle>(null)
  const [data, setData] = useState<GraphResp | null>(null)
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')
  const [selectedId, setSelectedId] = useState<string | undefined>()
  const [navOpen, setNavOpen] = useState(() => matchMedia('(min-width: 1024px)').matches)
  const [attempt, setAttempt] = useState(0)
  const openButton = useRef<HTMLButtonElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const abort = new AbortController()
    setLoading(true)
    setErr('')
    fetch('/api/enterprise/market-graph', { signal: abort.signal })
      .then(r => r.json())
      .then(j => {
        if (!j.success || !j.data?.stats || !Array.isArray(j.data.nodes) || !Array.isArray(j.data.links)) throw new Error()
        if (!abort.signal.aborted) setData(j.data)
      })
      .catch(() => { if (!abort.signal.aborted) setErr('岗位图谱暂时无法加载。') })
      .finally(() => { if (!abort.signal.aborted) setLoading(false) })
    return () => abort.abort()
  }, [attempt])

  useEffect(() => {
    const wide = matchMedia('(min-width: 1024px)')
    const change = () => setNavOpen(wide.matches)
    wide.addEventListener('change', change)
    return () => wide.removeEventListener('change', change)
  }, [])

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented ||
          (event.target instanceof HTMLElement && event.target.closest('header, dialog'))) return
      if (selectedId) setSelectedId(undefined)
      else if (navOpen) setNavOpen(false)
      else return
      openButton.current?.focus({ preventScroll: true })
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [navOpen, selectedId])

  useEffect(() => {
    if (!selectedId) return
    closeButton.current?.focus({ preventScroll: true })
  }, [selectedId])

  const select = (id?: string) => {
    if (id && matchMedia('(max-width: 1023px)').matches) setNavOpen(false)
    setSelectedId(id)
  }

  const jobs = useMemo(() => (data?.nodes || []).filter((n) => n.type === 'OwnJob'), [data])
  const skills = useMemo(() => (data?.nodes || []).filter((n) => n.type === 'Skill'), [data])
  const skillsByDemand = useMemo(
    () => [...skills].sort((a, b) => (b.demand || 0) - (a.demand || 0)),
    [skills],
  )
  const skillByKey = useMemo(() => {
    const m = new Map<string, MarketNode>()
    skills.forEach((s) => m.set(s.id.replace('skill:', ''), s))
    return m
  }, [skills])
  const graphData = useMemo(
    () => ({ nodes: data?.nodes || [], links: data?.links || [] }),
    [data],
  )

  const selected = useMemo(
    () => (data?.nodes || []).find((n) => n.id === selectedId),
    [data, selectedId],
  )
  const selectedJobId = selected?.type === 'OwnJob' ? Number(selected.id.split(':')[1]) : undefined

  const eligibleJobs = useMemo(() => jobs.filter((j) => j.market_percentile != null), [jobs])
  const aboveMedian = useMemo(
    () => eligibleJobs.filter((j) => (j.market_percentile ?? 0) >= 50).length,
    [eligibleJobs],
  )
  const worstJob = useMemo(
    () => [...jobs].filter((j) => j.market_percentile != null)
      .sort((a, b) => (a.market_percentile || 0) - (b.market_percentile || 0))[0],
    [jobs],
  )
  // 紧俏度 = 需求 / (供给 + 1)
  const tightest = useMemo(
    () => [...skills].filter((s) => (s.demand || 0) >= 10)
      .sort((a, b) => (b.demand || 0) / ((b.supply || 0) + 1) - (a.demand || 0) / ((a.supply || 0) + 1)),
    [skills],
  )
  const topRise = data?.trends?.rising?.[0]
  const topRiseSkill = useMemo(
    () => (topRise ? skills.find((s) => s.label.toLowerCase() === topRise.name.toLowerCase()) : undefined),
    [topRise, skills],
  )

  const jobSkillRows = useMemo(() => {
    if (selected?.type !== 'OwnJob') return []
    return (selected.skills || [])
      .map((s) => skillByKey.get(s.toLowerCase()))
      .filter((s): s is MarketNode => Boolean(s))
      .sort((a, b) => (b.demand || 0) - (a.demand || 0))
  }, [selected, skillByKey])

  return (
    <div className="market-view h-full flex flex-col" style={{ background: 'transparent' }}>
      {/* ── 单行头部 ── */}
      <header className="flex items-center px-3 py-2 shrink-0">
        <div className="flex items-center gap-2.5">
          <h1 className="text-sm font-semibold tracking-tight" style={{ color: 'var(--color-on-surface)' }}>岗位图谱</h1>
          {data && <span className="text-xs tabular-nums" style={{ color: 'var(--color-on-surface-variant)' }}>
            在招 {data.stats.jobs} · 技能 {data.stats.skills} · 匹配候选人 {data.stats.candidates}
          </span>}
        </div>
      </header>

      {loading ? (
        <div className="flex-1 flex items-center justify-center text-sm" style={{ color: 'var(--color-on-surface-variant)' }} role="status">正在加载岗位图谱…</div>
      ) : err ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-2 text-sm" style={{ color: 'var(--accent-red)' }}>
          <AlertTriangle className="w-6 h-6" />
          <span role="alert">{err}</span>
          <button onClick={() => setAttempt(x => x + 1)} className="px-4 py-2 border rounded-lg">重试</button>
        </div>
      ) : jobs.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-2 text-sm" style={{ color: 'var(--color-on-surface-variant)' }}>
          <Briefcase className="w-8 h-8" />
          <span>发布岗位后，这里会显示所需技能和匹配的候选人数。</span>
          <button onClick={() => setPage('jobs')} className="px-3 py-1.5 rounded-lg text-xs border"
                  style={{ borderColor: 'var(--color-primary)', color: 'var(--color-primary)' }}>
            去岗位管理
          </button>
        </div>
      ) : (
        <div className="market-layout">
          <div className="market-map">
            <MarketGraph2D ref={graphRef} data={graphData} selectedId={selectedId} onSelect={select} />
          </div>
          <div className="market-tools">
            <button ref={openButton} onClick={() => {
              if (!navOpen && matchMedia('(max-width: 1023px)').matches) setSelectedId(undefined)
              setNavOpen(!navOpen)
            }} title={navOpen ? '收起导航' : '展开导航'} aria-expanded={navOpen}>
              <PanelLeft size={16} />列表
            </button>
            <div className="market-legend">
              <span><i style={{ background: 'var(--ent-job)' }} />岗位</span>
              <span title="技能圆点越大，市场需求越高"><i style={{ background: 'var(--ent-skill)' }} />技能</span>
              <span><i style={{ border: '1px solid var(--accent-green)' }} />涨</span>
              <span><i style={{ border: '1px solid var(--accent-red)' }} />跌</span>
            </div>
            <button onClick={() => {
              setSelectedId(undefined)
              setNavOpen(open => open && matchMedia('(min-width: 1024px)').matches)
              graphRef.current?.fit()
            }} title="适配视图"><Maximize2 size={15} />全图</button>
          </div>

          {/* 左:岗位导航(可收起) */}
          {navOpen && (
            <aside className="market-list rounded-xl ent-panel flex flex-col overflow-hidden">
              <div className="flex items-center justify-between px-3 py-2 border-b shrink-0"
                   style={{ borderColor: 'var(--color-outline-variant)' }}>
                <h2 className="text-xs font-medium">在招岗位</h2>
                <button onClick={() => { setNavOpen(false); openButton.current?.focus() }} title="关闭列表"><X size={17}/></button>
              </div>
              <div className="flex-1 overflow-y-auto">
                {jobs.map((j) => (
                  <button key={j.id}
                          onClick={() => select(selectedId === j.id ? undefined : j.id)}
                          className="text-left px-3 py-2 text-sm w-full border-l-2 transition-colors"
                          style={{
                            borderLeftColor: selectedId === j.id ? 'var(--color-primary)' : 'transparent',
                            background: selectedId === j.id ? 'var(--color-surface-container)' : 'transparent',
                            color: 'var(--color-on-surface)',
                          }}>
                    <div className="truncate font-medium">{j.label}</div>
                    <div className="text-[11px] mt-0.5 flex flex-wrap gap-x-2 tabular-nums" style={{ color: 'var(--color-on-surface-variant)' }}>
                      <span>{j.salary_min_k && j.salary_max_k ? `${j.salary_min_k}-${j.salary_max_k}K` : '面议'}</span>
                      <span>候选 {j.candidate_count ?? 0}</span>
                      <span>{j.market_percentile != null ? `分位 ${j.market_percentile}%` : '样本不足'}</span>
                      {(j.shortage_skills ?? 0) > 0 && (
                        <span style={{ color: 'var(--accent-orange)' }}>缺 {j.shortage_skills} 项</span>
                      )}
                    </div>
                  </button>
                ))}
                <div className="px-3 pt-3 pb-1.5 text-xs font-medium" style={{ color: 'var(--color-on-surface-variant)' }}>要求技能</div>
                <div className="px-3 pb-3 flex flex-wrap gap-1.5">
                  {skillsByDemand.map((s) => (
                    <button key={s.id}
                            onClick={() => select(selectedId === s.id ? undefined : s.id)}
                            title={`市场需求 ${s.demand ?? 0} · 人才池供给 ${s.supply ?? 0}`}
                            className="px-2 py-0.5 rounded-full border text-xs"
                            style={{
                              borderColor: selectedId === s.id ? 'var(--color-primary)' : 'var(--color-outline-variant)',
                              color: selectedId === s.id ? 'var(--color-primary)' : 'var(--color-on-surface-variant)',
                            }}>
                      {s.label}
                    </button>
                  ))}
                </div>
              </div>
            </aside>
          )}

          {selected && (
            <aside className="market-detail rounded-xl ent-panel overflow-y-auto px-3 pb-3" key={selected.id}>
              <div className="market-detail-title">
                <h3 className="text-sm font-semibold">{selected.label}</h3>
                <button ref={closeButton} title="关闭详情" onClick={() => {
                  setSelectedId(undefined)
                  openButton.current?.focus({ preventScroll: true })
                }}><X size={17}/></button>
              </div>
              {selected.type === 'OwnJob' ? (
                <div className="space-y-4">
                  <div>
                    <p className="text-xs mt-0.5 tabular-nums" style={{ color: 'var(--color-on-surface-variant)' }}>
                      候选 {selected.candidate_count ?? 0}
                      {(selected.shortage_skills ?? 0) > 0 && (
                        <span style={{ color: 'var(--accent-orange)' }}> · 缺 {selected.shortage_skills} 项紧俏技能</span>
                      )}
                    </p>
                  </div>
                  <div>
                    <div className="flex items-center justify-between text-xs mb-1.5">
                      <span style={{ color: 'var(--color-on-surface-variant)' }}>薪资对标</span>
                      <span className="tabular-nums font-semibold" style={{ color: 'var(--color-on-surface)' }}>
                        {selected.market_percentile != null ? `分位 ${selected.market_percentile}%` : '样本不足'}
                      </span>
                    </div>
                    <SalaryBand job={selected} />
                  </div>
                  <table className="w-full text-xs">
                    <thead>
                      <tr style={{ color: 'var(--color-on-surface-variant)' }}>
                        <th className="text-left font-normal pb-1">技能</th>
                        <th className="text-right font-normal pb-1">需求</th>
                        <th className="text-right font-normal pb-1">供给</th>
                        <th className="text-right font-normal pb-1">均价</th>
                        <th className="text-right font-normal pb-1">涨跌</th>
                      </tr>
                    </thead>
                    <tbody>
                      {jobSkillRows.map((s) => (
                        <tr key={s.id} className="border-t" style={{ borderColor: 'var(--color-outline-variant)', color: 'var(--color-on-surface)' }}>
                          <td className="py-1.5">{s.label}</td>
                          <td className="py-1.5 text-right tabular-nums">{s.demand ?? 0}</td>
                          <td className="py-1.5 text-right tabular-nums" style={{ color: (s.supply || 0) === 0 ? 'var(--accent-red)' : undefined }}>{s.supply ?? 0}</td>
                          <td className="py-1.5 text-right tabular-nums">{s.market_avg_salary_k != null ? `${s.market_avg_salary_k}K` : '—'}</td>
                          <td className="py-1.5 text-right tabular-nums"
                              style={{ color: (s.net || 0) > 0 ? 'var(--accent-green)' : (s.net || 0) < 0 ? 'var(--accent-red)' : undefined }}>
                            {(s.net || 0) > 0 ? '+' : ''}{s.net || 0}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div className="flex gap-2">
                    <button onClick={() => selectedJobId && setPage('talent', { filterJobId: selectedJobId })}
                            className="flex-1 px-3 py-2 rounded-lg text-xs font-medium"
                            style={{ background: 'var(--color-primary)', color: 'var(--color-on-primary)' }}>
                      找候选人
                    </button>
                    <button onClick={() => selectedJobId && setPage('jobs', { selectedJobId })}
                            className="px-3 py-2 rounded-lg text-xs border"
                            style={{ borderColor: 'var(--color-outline-variant)', color: 'var(--color-on-surface)' }}>
                      调整岗位
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div className="rounded-lg px-2.5 py-2" style={{ background: 'var(--color-surface-container-low)' }}>
                      <div style={{ color: 'var(--color-on-surface-variant)' }}>市场需求</div>
                      <div className="text-base font-semibold tabular-nums mt-0.5" style={{ color: 'var(--color-on-surface)' }}>{selected.demand ?? 0}</div>
                    </div>
                    <div className="rounded-lg px-2.5 py-2" style={{ background: 'var(--color-surface-container-low)' }}>
                      <div style={{ color: 'var(--color-on-surface-variant)' }}>人才池供给</div>
                      <div className="text-base font-semibold tabular-nums mt-0.5"
                           style={{ color: (selected.supply ?? 0) === 0 ? 'var(--accent-red)' : 'var(--color-on-surface)' }}>
                        {selected.supply ?? 0}
                      </div>
                    </div>
                    <div className="rounded-lg px-2.5 py-2" style={{ background: 'var(--color-surface-container-low)' }}>
                      <div style={{ color: 'var(--color-on-surface-variant)' }}>市场均价</div>
                      <div className="text-base font-semibold tabular-nums mt-0.5" style={{ color: 'var(--color-on-surface)' }}>
                        {selected.market_avg_salary_k != null ? `${selected.market_avg_salary_k}K` : '—'}
                      </div>
                    </div>
                    <div className="rounded-lg px-2.5 py-2" style={{ background: 'var(--color-surface-container-low)' }}>
                      <div style={{ color: 'var(--color-on-surface-variant)' }}>近半年变化</div>
                      <div className="text-base font-semibold tabular-nums mt-0.5"
                           style={{ color: (selected.net || 0) > 0 ? 'var(--accent-green)' : (selected.net || 0) < 0 ? 'var(--accent-red)' : 'var(--color-on-surface)' }}>
                        {(selected.net || 0) > 0 ? '+' : ''}{selected.net || 0}
                      </div>
                    </div>
                  </div>
                  {(selected.supply || 0) === 0 && (selected.demand || 0) >= 10 && (
                    <p className="text-xs flex items-start gap-1.5" style={{ color: 'var(--accent-red)' }}>
                      <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                      人才池暂未匹配到这项技能，可考虑把它列为入职后培养项。
                    </p>
                  )}
                </div>
              )}
            </aside>
          )}

          {!selected && (worstJob || tightest[0] || topRiseSkill) && (
            <div className="market-highlights">
              {worstJob && <button onClick={() => select(worstJob.id)} title="查看薪资分位最低的岗位">
                {aboveMedian}/{eligibleJobs.length} 个岗位薪资达到市场中位
              </button>}
              {tightest[0] && <button onClick={() => select(tightest[0].id)}>
                {tightest[0].label} · 需求 {tightest[0].demand ?? 0} 岗 · 匹配 {tightest[0].supply ?? 0} 人
              </button>}
              {topRiseSkill && topRise && <button onClick={() => select(topRiseSkill.id)}>
                {topRise.name} · 需求净增 {topRise.net}
              </button>}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
