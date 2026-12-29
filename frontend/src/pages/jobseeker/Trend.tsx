import { useEffect, useState } from 'react'
import ActionDialog from '../../components/ActionDialog'
import { TrendingUp, Plus, Minus, Edit3, Zap, BarChart3, LineChart, Activity, Database, Clock, AlertCircle, History } from 'lucide-react'
import JobseekerInsights from '../../components/visuals/JobseekerInsights'
import SkillChangeRiver from '../../components/visuals/SkillChangeRiver'
import { sourceTime, useTrendRefresh, useTrendSource } from '../../lib/useTrendRefresh'

type TrendSkill = { name: string; type: string; hot_score: number; mention_count: number; aliases: string[]; latest_collection?: string; sample_count?: number }
type TrendConcept = { name: string; hot_score: number; mention_count: number }
type SalaryRow = { title: string; avg_salary_k: number; count: number }
type NewJob = {
  id: number
  title: string
  skills: string[]
  summary: string
  salary_min_k: number
  salary_max_k: number
  crawl_time: string
}
type SkillChangeSource = { source: string; company: string; job_id: number }
type SkillChange = {
  id: number
  job_id: number
  added: string[]
  removed: string[]
  modified: Array<{ skill?: string; from?: string; to?: string }>
  data_sources: SkillChangeSource[]
  run_id: string
  created_at: string
  job_title: string
  company: string
  source: string
  current_skills: string[]
  source_count: number
  current_size: number
}
type GrowthRow = { month: string; count: number; cum_count: number; has_observations?: boolean }

const views = {
  visuals: '招聘样本', trend: '热度与薪资', discovery: '潜在新岗位', update: '技能变化', github: '开源观察',
}

// Keep the recruiting sample view usable if a later chart chunk fails.
function Evolution({ jobId, jobTitle, revision }: { jobId: number; jobTitle: string; revision: number }) {
  const [Timeline, setTimeline] = useState<typeof import('../../components/kg/JobEvolutionTimeline').default>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (failed) return
    let open = true
    import('../../components/kg/JobEvolutionTimeline').then(
      module => { if (open) setTimeline(() => module.default) },
      () => { if (open) setFailed(true) },
    )
    return () => { open = false }
  }, [failed])
  if (failed) return <div role="alert">暂时无法加载演化图。
    <button className="underline px-3 py-2" onClick={() => setFailed(false)}>重试</button>
  </div>
  if (!Timeline) return <p role="status">正在加载演化图…</p>
  return <Timeline jobId={jobId} refreshKey={revision} jobTitle={jobTitle} height={420}/>
}

export default function Trend() {
  const { revision, refresh } = useTrendRefresh()
  const [tab, setTab] = useState<keyof typeof views>('visuals')
  const [selectedId, setSelectedId] = useState<number>()
  const [historyFor, setHistoryFor] = useState<{ jobId: number; jobTitle: string } | null>(null)
  const [evolutionFor, setEvolutionFor] = useState<{ jobId: number; jobTitle: string } | null>(null)
  const overview = tab === 'visuals' || tab === 'github'
  const trends = tab === 'trend'
  const status = useTrendSource<Record<string, string | null>>(!overview ? '/api/trend/status' : null, revision)
  const sourceStatus = status.data || {}
  const heat = useTrendSource<TrendSkill[]>(trends ? '/api/trend/skills?limit=5' : null, revision)
  const topics = useTrendSource<TrendConcept[]>(trends ? '/api/trend/concepts?limit=8' : null, revision)
  const pay = useTrendSource<SalaryRow[]>(trends ? '/api/trend/salary?limit=6' : null, revision)
  const growthSeries = useTrendSource<GrowthRow[]>(trends ? '/api/trend/growth?months=6' : null, revision)
  const candidates = useTrendSource<NewJob[]>(tab === 'discovery' ? '/api/trend/new-jobs?limit=20' : null, revision)
  const changes = useTrendSource<SkillChange[]>(tab === 'update' ? '/api/trend/skill-changes?limit=30' : null, revision)
  const snapshots = useTrendSource<SkillChange[]>(historyFor ? `/api/trend/skill-changes?job_id=${historyFor.jobId}` : null, revision)
  const skills = heat.data || []
  const salary = pay.data || []
  const concepts = topics.data || []
  const growth = growthSeries.data || []
  const newJobs = candidates.data || []
  const skillChanges = changes.data || []
  const selectedChange = skillChanges.find(c => c.id === selectedId) || skillChanges[0]
  const history = snapshots.data || []
  const sources = { 技能热度: heat, 技术概念: topics, 薪资: pay, 候选数量: growthSeries, 潜在新岗位: candidates, 技能变化: changes }
  const updating = Object.values(sources).some(source => source.loading)
  const newJobsLoading = candidates.loading && !candidates.data
  const changesLoading = changes.loading && !changes.data
  const historyLoading = snapshots.loading && !snapshots.data

  const openHistory = (jobId: number, jobTitle: string) => {
    setHistoryFor({ jobId, jobTitle })
  }

  const openEvolution = (jobId: number, jobTitle: string) => {
    setEvolutionFor({ jobId, jobTitle })
  }

  const top5Skills = skills.slice(0, 5)
  const peak = Math.max(0, ...growth.map(g => g.count))

  return (
    <div className="space-y-4 px-4 py-5 sm:px-6 sm:py-8 max-w-[1400px] mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-bold whitespace-nowrap" style={{ color: 'var(--color-on-surface)' }}>趋势洞察</h1>
        <div className="flex flex-wrap gap-2 max-w-full">
          {(Object.keys(views) as (keyof typeof views)[]).map(t => (
            <button key={t} onClick={() => setTab(t)} aria-pressed={t === tab}
              className="whitespace-nowrap px-3 py-2 rounded-lg text-sm font-semibold border"
              style={{ background: tab === t ? 'var(--color-primary)' : 'var(--color-surface)', color: tab === t ? 'var(--color-on-primary)' : 'var(--color-on-surface-variant)', borderColor: tab === t ? 'var(--color-primary)' : 'var(--color-outline-variant)' }}>
              {views[t]}
            </button>
          ))}
        </div>
      </div>

      {overview ? <JobseekerInsights view={tab} refreshKey={revision} onRefresh={refresh} /> : <>
        <div className="text-xs rounded-xl border p-3 flex items-center justify-between gap-3 leading-relaxed">
          <span>{tab === 'discovery' ? '下方为 AI 推测的岗位方向，尚未核实企业招聘需求。' : ''}
            {status.failed ? '更新时间读取失败' : !status.data ? '正在读取更新时间…' :
              tab === 'discovery' ? `最近分析 ${sourceTime(sourceStatus.ai_candidates)}` :
              tab === 'update' ? `最近变化 ${sourceTime(sourceStatus.skill_changes)} · 最近采集 ${sourceTime(sourceStatus.observations)}` :
              `最近采集 ${sourceTime(sourceStatus.recruitment)} · 薪资 ${sourceTime(sourceStatus.salary)}`}
          </span>
          <button className="shrink-0 underline" onClick={refresh} disabled={updating}>{updating ? '更新中…' : '刷新数据'}</button>
        </div>
        {Object.entries(sources).map(([name, source]) => source.failed &&
          <p key={name} role="alert" className="text-sm">{name}暂时无法更新。{source.data && '保留了上次结果。'}
            <button onClick={source.retry} className="underline ml-2">重试{name}</button>
          </p>)}
      </>}

      {tab === 'trend' && (
        <div className="space-y-6 xt-screen">
          <div className="rounded-2xl border p-6" style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}>
            <div className="flex items-center gap-2 mb-6">
              <LineChart className="h-5 w-5" style={{ color: 'var(--color-primary)' }} />
              <h2 className="text-base font-bold" style={{ color: 'var(--color-on-surface)' }}>
                近 30 天岗位提及最多的技能
              </h2>
            </div>
            {top5Skills.length > 0 ? (
              <>
                <div className="space-y-3">
                  {top5Skills.map((skill, i) => (
                    <div key={skill.name} className="flex items-center gap-3 text-sm">
                      <span className="w-5 text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>{i + 1}</span>
                      <span className="w-32 truncate">{skill.name}</span>
                      <div className="flex-1 h-2 rounded" style={{ background: 'var(--color-surface-container)' }}>
                        <div className="h-2 rounded" style={{ width: `${Math.max(2, Math.min(100, skill.hot_score / Math.max(top5Skills[0]?.hot_score || 1, 1) * 100))}%`, background: 'var(--color-primary)' }} />
                      </div>
                      <span className="w-16 text-right tabular-nums">{skill.hot_score.toFixed(0)}</span>
                    </div>
                  ))}
                </div>
                <p className="text-xs mt-4" style={{ color: 'var(--color-on-surface-variant)' }}>每个来源链接去重后按技能提及数排序；统计近30天采集样本，不等同市场需求增速。最近采集：{sourceTime(skills[0]?.latest_collection)}（北京时间）。</p>
              </>
            ) : (
              <div className="text-sm py-8 text-center" style={{ color: 'var(--color-on-surface-variant)' }}>
                {heat.loading ? '正在读取技能…' : heat.failed ? '技能暂不可用' : '近 30 天没有可统计的技术招聘技能标签'}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
            <div className="rounded-2xl border p-6" style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}>
              <div className="flex items-center gap-2 mb-5">
                <BarChart3 className="h-5 w-5" style={{ color: 'var(--accent-purple)' }} />
                <h2 className="text-base font-bold" style={{ color: 'var(--color-on-surface)' }}>同名岗位的月薪区间中点均值</h2>
              </div>
              {salary.length > 0 ? (
                <ol className="space-y-3 text-sm tabular-nums">{salary.map(s =>
                  <li key={s.title} className="grid grid-cols-[1fr_auto] gap-1">
                    <span className="[overflow-wrap:anywhere]">{s.title} <span className="opacity-70 text-xs">· {s.count} 份</span></span>
                    <strong>{s.avg_salary_k}K</strong>
                    <span className="col-span-2 h-1.5 rounded-full bg-violet-500 xt-measure" style={{ transform: `scaleX(${s.avg_salary_k / salary[0].avg_salary_k})` }} />
                  </li>)}</ol>
              ) : <p className="text-sm py-8 text-center">{pay.loading ? '正在读取薪资…' : pay.failed ? '薪资暂不可用' : '暂无同名且至少有两份有效月薪的样本'}</p>}
            </div>

            <div className="rounded-2xl border p-6" style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}>
              <div className="flex items-center gap-2 mb-5">
                <Activity className="h-5 w-5" style={{ color: 'var(--accent-green)' }} />
                <h2 className="text-base font-bold" style={{ color: 'var(--color-on-surface)' }}>新兴岗位候选记录（月度）</h2>
              </div>
              {peak > 0 ? (
                <ol className="space-y-3 text-sm tabular-nums">
                  {growth.map(({ month, count }) => <li key={month} className="grid items-center gap-3 grid-cols-[auto_1fr_4rem]">
                    <span>{month}</span>
                    <span className="h-3 bg-[var(--color-surface-container)] rounded overflow-hidden" aria-hidden="true">
                      <span className="block h-full origin-left bg-[var(--color-primary)] xt-measure"
                        style={{ transform: `scaleX(${count / peak})` }} />
                    </span>
                    <span className="text-right">{count ? count.toLocaleString() : '无记录'}</span>
                  </li>)}
                </ol>
              ) : (
                <div className="text-sm py-8 text-center" style={{ color: 'var(--color-on-surface-variant)' }}>{growthSeries.loading ? '正在读取记录…' : growthSeries.failed ? '记录暂不可用' : '近 6 个月暂无带采集时间的候选记录'}</div>
              )}
              <p className="text-xs mt-2" style={{ color: 'var(--color-on-surface-variant)' }}>按已记录的采集月份统计；零值表示库内无记录，不能说明市场没有新岗位。缺少采集时间的记录不计入。</p>
            </div>
          </div>

          {concepts.length > 0 && (
            <div className="rounded-2xl border p-6" style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}>
              <div className="flex items-center gap-2 mb-4">
                <TrendingUp className="h-5 w-5" style={{ color: 'var(--color-primary)' }} />
                <h2 className="text-base font-bold" style={{ color: 'var(--color-on-surface)' }}>招聘中的概念提及（近30天）</h2>
              </div>
              <div className="flex flex-wrap gap-2">
                {concepts.map(c => (
                  <span key={c.name} className="text-xs px-3 py-1.5 rounded-lg font-medium"
                    style={{ background: 'var(--accent-cyan-dim)', color: 'var(--color-primary)' }}>
                    {c.name} <span style={{ opacity: 0.6 }}>· {c.hot_score.toFixed(0)}</span>
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {tab === 'discovery' && (
        <div className="space-y-4">
          {newJobsLoading && (
            <div className="text-sm text-center py-4" style={{ color: 'var(--color-on-surface-variant)' }}>
              正在读取岗位候选…
            </div>
          )}
          {!newJobsLoading && !candidates.failed && newJobs.length === 0 && (
            <div className="rounded-2xl border p-8 text-center text-sm"
              style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)', color: 'var(--color-on-surface-variant)' }}>
              暂无新兴岗位候选记录，请在数据更新后查看
            </div>
          )}
          {newJobs.map(job => {
            return (
              <div key={job.id} className="rounded-2xl border p-6" style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}>
                <div className="flex items-start gap-4 mb-4">
                  <div className="flex h-14 w-14 items-center justify-center rounded-2xl shrink-0" style={{ background: 'var(--accent-cyan-dim)' }}>
                    <Zap className="h-7 w-7" style={{ color: 'var(--color-primary)' }} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 mb-1 flex-wrap">
                      <h2 className="text-lg font-bold" style={{ color: 'var(--color-primary)' }}>{job.title}</h2>
                      <span className="text-xs px-2 py-0.5 rounded font-semibold"
                        style={{ background: 'var(--accent-cyan-dim)', color: 'var(--color-primary)' }}>AI 生成候选 · 未核验</span>
                    </div>
                    <p className="text-sm leading-relaxed" style={{ color: 'var(--color-on-surface-variant)' }}>
                      {job.summary || '基于图谱热度生成的岗位候选，仍需原文证据与人工审核'}
                    </p>
                  </div>
                </div>
                {job.skills.length > 0 && (
                  <div>
                    <div className="rounded-xl p-4" style={{ background: 'var(--accent-green-dim)' }}>
                      <p className="text-xs font-semibold mb-2" style={{ color: 'var(--accent-green)' }}>关联技能候选（未判定必备或加分）</p>
                      <div className="flex flex-wrap gap-1.5">
                        {job.skills.map((s: string) => (
                          <span key={s} className="text-xs px-2.5 py-1 rounded-lg" style={{ background: 'var(--accent-green-dim)', color: 'var(--accent-green)' }}>
                            {s}
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
                <div className="flex gap-4 text-xs mt-3 items-center" style={{ color: 'var(--color-on-surface-variant)' }}>
                  <span>📅 {job.crawl_time || '采集时间未记录'}</span>
                  <button onClick={() => openEvolution(job.id, job.title)}
                    className="ml-auto text-xs px-3 py-1 rounded-lg flex items-center gap-1 font-semibold"
                    style={{ background: 'var(--accent-green-dim)', color: 'var(--accent-green)', border: '1px solid var(--accent-green)' }}
                    title="查看该岗位真实数据演化轨迹">
                    <TrendingUp className="h-3.5 w-3.5" />
                    查看演化轨迹
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {tab === 'update' && (
        <div className="space-y-4">
          <SkillChangeRiver refreshKey={revision} />
          {changesLoading && (
            <div className="text-sm text-center py-4" style={{ color: 'var(--color-on-surface-variant)' }}>
              正在读取技能变化…
            </div>
          )}

          {!changesLoading && !changes.failed && skillChanges.length === 0 && (
            <div className="rounded-2xl border p-8 text-center text-sm"
              style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)', color: 'var(--color-on-surface-variant)' }}>
              暂无技能差异候选记录
            </div>
          )}

          {skillChanges.length > 0 && (
            <div className="grid grid-cols-12 gap-4">
              <div className="col-span-4 space-y-2 max-h-[700px] overflow-y-auto pr-1">
                {skillChanges.map(c => {
                  const isSelected = selectedChange?.id === c.id
                  return (
                    <button key={c.id} onClick={() => setSelectedId(c.id)} aria-pressed={isSelected}
                      className="w-full text-left rounded-xl border p-3 transition-all"
                      style={{
                        borderColor: isSelected ? 'var(--color-primary)' : 'var(--color-outline-variant)',
                        background: isSelected ? 'var(--accent-cyan-dim)' : 'var(--color-surface-container-lowest)',
                      }}>
                      <p className="text-sm font-semibold truncate" style={{ color: 'var(--color-on-surface)' }}>
                        {c.job_title || `岗位 #${c.job_id}`}
                      </p>
                      <p className="text-xs mt-0.5 truncate" style={{ color: 'var(--color-on-surface-variant)' }}>
                        {c.company || '—'}
                      </p>
                      <div className="flex gap-2 text-xs mt-1.5 flex-wrap items-center">
                        {c.added.length > 0 && (
                          <span className="px-1.5 py-0.5 rounded font-semibold"
                            style={{ background: 'var(--accent-green-dim)', color: 'var(--accent-green)' }}>
                            +{c.added.length} 新增
                          </span>
                        )}
                        {c.removed.length > 0 && (
                          <span className="px-1.5 py-0.5 rounded font-semibold"
                            style={{ background: 'var(--accent-red-dim)', color: 'var(--accent-red)' }}>
                            -{c.removed.length} 删除
                          </span>
                        )}
                        {c.modified.length > 0 && (
                          <span className="px-1.5 py-0.5 rounded font-semibold"
                            style={{ background: 'var(--accent-purple-dim)', color: 'var(--accent-purple)' }}>
                            ~{c.modified.length} 修改
                          </span>
                        )}
                        <span className="ml-auto flex items-center gap-1" style={{ color: 'var(--color-on-surface-variant)' }}>
                          <Database className="h-3 w-3" /> {c.source_count}
                        </span>
                      </div>
                    </button>
                  )
                })}
              </div>

              <div className="col-span-8">
                {selectedChange && (
                  <ChangeDetail
                    change={selectedChange}
                    onOpenEvolution={() => openEvolution(selectedChange.job_id, selectedChange.job_title)}
                    onOpenHistory={() => openHistory(selectedChange.job_id, selectedChange.job_title)}
                  />
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {historyFor && (
        <ActionDialog label="岗位历史变化" className="w-[640px]" onClose={() => setHistoryFor(null)}>
          <div>
            <div className="sticky top-0 px-6 py-4 border-b flex items-center justify-between"
              style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}>
              <div>
                <h2 className="text-base font-bold flex items-center gap-2" style={{ color: 'var(--color-on-surface)' }}>
                  <Clock className="h-4 w-4" style={{ color: 'var(--color-primary)' }} />
                  技能变化 · {historyFor.jobTitle}
                </h2>
                <p className="text-xs mt-0.5" style={{ color: 'var(--color-on-surface-variant)' }}>
                  {historyLoading ? '加载中…' : `${history.length} 条候选`}
                </p>
              </div>
              <button onClick={() => setHistoryFor(null)} className="text-xs px-3 py-1.5 rounded-lg"
                style={{ background: 'var(--color-surface)', border: '1px solid var(--color-outline-variant)' }}>
                关闭
              </button>
            </div>
            <div className="p-6 space-y-4">
              {historyLoading && <div className="text-sm text-center py-4">加载中…</div>}
              {snapshots.failed && <p role="alert">读取记录失败。<button onClick={snapshots.retry} className="underline">重试</button></p>}
              {!historyLoading && !snapshots.failed && history.length === 0 && (
                <div className="text-sm text-center py-8" style={{ color: 'var(--color-on-surface-variant)' }}>
                  该岗位暂无技能变化记录
                </div>
              )}
              {history.map((h, idx) => (
                <div key={h.id} className="rounded-xl border p-4 relative"
                  style={{ borderColor: 'var(--color-outline-variant)' }}>
                  {idx < history.length - 1 && (
                    <div className="absolute left-[26px] top-[52px] bottom-[-16px] w-px"
                      style={{ background: 'var(--color-outline-variant)' }} />
                  )}
                  <div className="flex items-center gap-3 mb-2">
                    <div className="flex h-6 w-6 items-center justify-center rounded-full text-xs font-bold"
                      style={{ background: 'var(--color-primary)', color: 'var(--color-on-primary)' }}>
                      {history.length - idx}
                    </div>
                    <div className="flex-1">
                      <p className="text-sm font-semibold" style={{ color: 'var(--color-on-surface)' }}>
                        {h.created_at}
                      </p>
                      <p className="text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>
                        {h.company || h.source}
                      </p>
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-xs">
                    <div className="rounded-lg p-2" style={{ background: 'var(--accent-green-dim)' }}>
                      <p className="font-semibold mb-1" style={{ color: 'var(--accent-green)' }}>+{h.added.length} 候选新增</p>
                      <div className="flex flex-wrap gap-1">
                        {h.added.slice(0, 4).map(s => (
                          <span key={s} className="px-1.5 py-0.5 rounded"
                            style={{ background: 'var(--color-surface-container-lowest)', color: 'var(--accent-green)' }}>{s}</span>
                        ))}
                        {h.added.length > 4 && <span style={{ color: 'var(--accent-green)' }}>+{h.added.length - 4}</span>}
                      </div>
                    </div>
                    <div className="rounded-lg p-2" style={{ background: 'var(--accent-red-dim)' }}>
                      <p className="font-semibold mb-1" style={{ color: 'var(--accent-red)' }}>-{h.removed.length} 候选缺失</p>
                      <div className="flex flex-wrap gap-1">
                        {h.removed.slice(0, 4).map(s => (
                          <span key={s} className="px-1.5 py-0.5 rounded"
                            style={{ background: 'var(--color-surface-container-lowest)', color: 'var(--accent-red)' }}>{s}</span>
                        ))}
                        {h.removed.length > 4 && <span style={{ color: 'var(--accent-red)' }}>+{h.removed.length - 4}</span>}
                      </div>
                    </div>
                    <div className="rounded-lg p-2" style={{ background: 'var(--accent-purple-dim)' }}>
                      <p className="font-semibold mb-1" style={{ color: 'var(--accent-purple)' }}>~{h.modified.length} 修改</p>
                      <div className="flex flex-wrap gap-1">
                        {h.modified.slice(0, 4).map((m, i) => (
                          <span key={i} className="px-1.5 py-0.5 rounded"
                            style={{ background: 'var(--color-surface-container-lowest)', color: 'var(--accent-purple)' }}>
                            {m.skill || '·'}
                          </span>
                        ))}
                        {h.modified.length > 4 && <span style={{ color: 'var(--accent-purple)' }}>+{h.modified.length - 4}</span>}
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </ActionDialog>
      )}

      {evolutionFor && (
        <ActionDialog label="岗位演化轨迹" className="w-[760px]" onClose={() => setEvolutionFor(null)}>
          <div>
            <div className="px-5 py-3 border-b flex items-center justify-between shrink-0"
                 style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}>
              <div>
                <h2 className="text-base font-bold flex items-center gap-2" style={{ color: 'var(--color-on-surface)' }}>
                  <TrendingUp className="h-4 w-4" style={{ color: 'var(--accent-green)' }} />
                  演化轨迹 · {evolutionFor.jobTitle}
                </h2>
                <p className="text-xs mt-0.5" style={{ color: 'var(--color-on-surface-variant)' }}>
                  按采集时间查看技能、事件和薪资变化
                </p>
              </div>
              <button onClick={() => setEvolutionFor(null)} className="text-xs px-3 py-1.5 rounded-lg"
                style={{ background: 'var(--color-surface)', border: '1px solid var(--color-outline-variant)' }}>
                关闭
              </button>
            </div>
            <div className="flex-1 min-h-0 p-3">
              <Evolution {...evolutionFor} revision={revision} />
            </div>
          </div>
        </ActionDialog>
      )}
    </div>
  )
}

function ChangeDetail({ change, onOpenEvolution, onOpenHistory }: { change: SkillChange; onOpenEvolution: () => void; onOpenHistory: () => void }) {
  const sources = change.data_sources || []
  const uniqueSources = Array.from(new Set(sources.map(s => s.source))).filter(Boolean)
  const uniqueCompanies = Array.from(new Set(sources.map(s => s.company))).filter(Boolean)

  return (
    <div className="rounded-2xl border p-6" style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}>
      <div className="flex items-center gap-3 mb-5">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl" style={{ background: 'var(--accent-purple-dim)' }}>
          <Edit3 className="h-5 w-5" style={{ color: 'var(--accent-purple)' }} />
        </div>
        <div className="flex-1 min-w-0">
          <h2 className="text-base font-bold" style={{ color: 'var(--color-on-surface)' }}>
            {change.job_title || `岗位 #${change.job_id}`}
          </h2>
          <p className="text-xs mt-0.5 truncate" style={{ color: 'var(--color-on-surface-variant)' }}>
            {change.company || '—'} · {change.created_at}
          </p>
        </div>
        <div className="flex gap-2 shrink-0">
          <button onClick={onOpenEvolution}
            className="text-xs px-3 py-1.5 rounded-lg flex items-center gap-1.5 font-semibold"
            style={{ background: 'var(--accent-green-dim)', color: 'var(--accent-green)', border: '1px solid var(--accent-green)' }}
            title="查看该岗位的真实演化轨迹(技能/事件/薪资)">
            <TrendingUp className="h-3.5 w-3.5" />
            演化轨迹
          </button>
          <button onClick={onOpenHistory}
            className="text-xs px-3 py-1.5 rounded-lg flex items-center gap-1.5"
            style={{ background: 'var(--accent-cyan-dim)', color: 'var(--color-primary)', border: '1px solid var(--color-primary)' }}
            title="查看该岗位的历史变化">
            <History className="h-3.5 w-3.5" />
            历史变化
          </button>
        </div>
      </div>

      <div className="rounded-xl p-3 mb-4" style={{ background: 'var(--color-surface-container-low)' }}>
        <div className="flex items-center gap-2 mb-2">
          <Database className="h-3.5 w-3.5" style={{ color: 'var(--color-primary)' }} />
          <p className="text-xs font-semibold" style={{ color: 'var(--color-on-surface)' }}>
            关联来源 ({sources.length})
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5 text-xs">
          {uniqueSources.length > 0 && uniqueSources.map(s => (
            <span key={s} className="px-2 py-0.5 rounded font-medium"
              style={{ background: 'var(--accent-cyan-dim)', color: 'var(--color-primary)' }}>
              {s}
            </span>
          ))}
          {uniqueCompanies.slice(0, 5).map(c => (
            <span key={c} className="px-2 py-0.5 rounded"
              style={{ background: 'var(--color-surface)', color: 'var(--color-on-surface-variant)', border: '1px solid var(--color-outline-variant)' }}>
              {c}
            </span>
          ))}
          {uniqueCompanies.length > 5 && (
            <span className="px-2 py-0.5 rounded" style={{ color: 'var(--color-on-surface-variant)' }}>
              +{uniqueCompanies.length - 5} 家
            </span>
          )}
        </div>
        {sources.length > 0 && (
          <details className="mt-2">
            <summary className="text-xs cursor-pointer" style={{ color: 'var(--color-on-surface-variant)' }}>
              查看全部 {sources.length} 条来源明细
            </summary>
            <ul className="mt-1.5 space-y-0.5 text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>
              {sources.map((s, i) => (
                <li key={i}>· {s.source} · {s.company}</li>
              ))}
            </ul>
          </details>
        )}
      </div>

      <div className="grid grid-cols-3 gap-2 mb-4">
        <div className="rounded-xl p-3" style={{ background: 'var(--accent-green-dim)' }}>
          <p className="text-xs font-semibold mb-0.5" style={{ color: 'var(--accent-green)' }}>候选新增</p>
          <p className="text-xl font-bold" style={{ color: 'var(--accent-green)' }}>{change.added.length}</p>
        </div>
        <div className="rounded-xl p-3" style={{ background: 'var(--accent-red-dim)' }}>
          <p className="text-xs font-semibold mb-0.5" style={{ color: 'var(--accent-red)' }}>候选缺失</p>
          <p className="text-xl font-bold" style={{ color: 'var(--accent-red)' }}>{change.removed.length}</p>
        </div>
        <div className="rounded-xl p-3" style={{ background: 'var(--accent-purple-dim)' }}>
          <p className="text-xs font-semibold mb-0.5" style={{ color: 'var(--accent-purple)' }}>候选修改</p>
          <p className="text-xl font-bold" style={{ color: 'var(--accent-purple)' }}>{change.modified.length}</p>
        </div>
      </div>

      {change.current_skills.length > 0 && (
        <div className="mb-4 rounded-xl p-3" style={{ background: 'var(--color-surface-container-low)' }}>
          <p className="text-xs font-semibold mb-2" style={{ color: 'var(--color-on-surface-variant)' }}>
            当前技能 ({change.current_skills.length})
          </p>
          <div className="flex flex-wrap gap-1.5">
            {change.current_skills.map(s => (
              <span key={s} className="text-xs px-2.5 py-1 rounded-lg"
                style={{ background: 'var(--color-surface)', color: 'var(--color-on-surface-variant)', border: '1px solid var(--color-outline-variant)' }}>
                {s}
              </span>
            ))}
          </div>
        </div>
      )}

      <div className="space-y-3">
        <div className="flex items-start gap-3 rounded-xl p-3" style={{ background: 'var(--accent-green-dim)' }}>
          <div className="flex h-7 w-7 items-center justify-center rounded-lg shrink-0" style={{ background: 'var(--color-surface-container-lowest)' }}>
            <Plus className="h-4 w-4" style={{ color: 'var(--accent-green)' }} />
          </div>
          <div className="flex-1">
            <p className="text-sm font-semibold mb-1.5" style={{ color: 'var(--accent-green)' }}>
              候选新增提及 ({change.added.length})
            </p>
            {change.added.length > 0 ? (
              <>
                <div className="flex flex-wrap gap-1.5 mb-1.5">
                  {change.added.map(s => (
                    <span key={s} className="text-xs px-2.5 py-1 rounded-lg font-medium"
                      style={{ background: 'var(--color-surface-container-lowest)', color: 'var(--accent-green)', border: '1px solid var(--accent-green)' }}>
                      {s}
                    </span>
                  ))}
                </div>
                <p className="text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>
                  关联来源 {sources.length} 条
                </p>
              </>
            ) : (
              <p className="text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>本轮无新增</p>
            )}
          </div>
        </div>

        <div className="flex items-start gap-3 rounded-xl p-3" style={{ background: 'var(--accent-red-dim)' }}>
          <div className="flex h-7 w-7 items-center justify-center rounded-lg shrink-0" style={{ background: 'var(--color-surface-container-lowest)' }}>
            <Minus className="h-4 w-4" style={{ color: 'var(--accent-red)' }} />
          </div>
          <div className="flex-1">
            <p className="text-sm font-semibold mb-1.5" style={{ color: 'var(--accent-red)' }}>
              候选未提及 ({change.removed.length})
            </p>
            {change.removed.length > 0 ? (
              <>
                <div className="flex flex-wrap gap-1.5 mb-1.5">
                  {change.removed.map(s => (
                    <span key={s} className="text-xs px-2.5 py-1 rounded-lg font-medium line-through"
                      style={{ background: 'var(--color-surface-container-lowest)', color: 'var(--accent-red)', border: '1px solid var(--accent-red)' }}>
                      {s}
                    </span>
                  ))}
                </div>
                <p className="text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>
                  未提及不能证明企业取消要求或技能过时；需要同一招聘版本的原文证据。
                </p>
              </>
            ) : (
              <p className="text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>本轮无删除</p>
            )}
          </div>
        </div>

        <div className="flex items-start gap-3 rounded-xl p-3" style={{ background: 'var(--accent-purple-dim)' }}>
          <div className="flex h-7 w-7 items-center justify-center rounded-lg shrink-0" style={{ background: 'var(--color-surface-container-lowest)' }}>
            <Edit3 className="h-4 w-4" style={{ color: 'var(--accent-purple)' }} />
          </div>
          <div className="flex-1">
            <p className="text-sm font-semibold mb-1.5" style={{ color: 'var(--accent-purple)' }}>
              候选表述变化 ({change.modified.length})
            </p>
            {change.modified.length > 0 ? (
              <ul className="space-y-1">
                {change.modified.map((m, i) => (
                  <li key={i} className="text-xs">
                    <span className="font-semibold" style={{ color: 'var(--accent-purple)' }}>{m.skill || '技能要求'}</span>
                    {m.from && m.to && (
                      <span style={{ color: 'var(--color-on-surface-variant)' }}> · {m.from} → {m.to}</span>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>本轮无修改</p>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
