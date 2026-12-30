import { useState } from 'react'
import ActionDialog from '../../components/ActionDialog'
import { TrendingUp, Zap, BarChart3, LineChart, Activity, Database, Clock, History } from 'lucide-react'
import PostingHistory from '../../components/visuals/PostingHistory'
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
type SkillChangeSource = { source?: string; company?: string }
type SkillChange = {
  id: number
  job_id: number
  added: string[]
  removed: string[]
  modified: Array<{ skill?: string; from?: string; to?: string }>
  data_sources: SkillChangeSource[]
  created_at: string
  job_title: string
  company: string
  source: string
  has_posting?: boolean
  current_skills: string[]
  source_count: number
}
type GrowthRow = { month: string; count: number; cum_count: number; has_observations?: boolean }

const views = {
  visuals: '招聘样本', trend: '热度与薪资', discovery: '潜在新岗位', update: '技能变化', github: '开源观察',
}

type HistoryTarget = { jobId: number; title: string; candidates: boolean; posting: boolean }

export default function Trend() {
  const { revision, refresh } = useTrendRefresh()
  const [tab, setTab] = useState<keyof typeof views>('visuals')
  const [selectedJob, setSelectedJob] = useState<number>()
  const [historyFor, setHistoryFor] = useState<HistoryTarget | null>(null)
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
  const skills = heat.data || []
  const salary = pay.data || []
  const concepts = topics.data || []
  const growth = growthSeries.data || []
  const newJobs = candidates.data || []
  const skillChanges = changes.data || []
  const listed = selectedJob ? skillChanges.find(c => c.job_id === selectedJob) : skillChanges[0]
  const historyJob = historyFor?.candidates ? historyFor.jobId : tab === 'update' && !listed && changes.data ? selectedJob : null
  const snapshots = useTrendSource<SkillChange[]>(historyJob ? `/api/trend/skill-changes?job_id=${historyJob}` : null, revision)
  const selectedChange = listed ?? snapshots.data?.[0]
  const history = snapshots.data || []
  const sources = { 技能热度: heat, 技术概念: topics, 薪资: pay, 候选数量: growthSeries, 潜在新岗位: candidates, 技能变化: changes }
  const updating = status.loading || Object.values(sources).some(source => source.loading)
  const newJobsLoading = candidates.loading && !candidates.data
  const changesLoading = changes.loading && !changes.data
  const historyLoading = snapshots.loading && !snapshots.data

  const openPosting = (jobId: number, title: string) => {
    setHistoryFor({ jobId, title, posting: true, candidates: false })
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

      {overview ? <JobseekerInsights onOpenPosting={openPosting} view={tab} refreshKey={revision} onRefresh={refresh} /> : <>
        <div className="text-xs rounded-xl border p-3 flex items-center justify-between gap-3 leading-relaxed">
          <span>{tab === 'discovery' ? '下方为 AI 推测的岗位方向，尚未核实企业招聘需求。' : ''}
            {status.failed ? '更新时间读取失败' : !status.data ? '正在读取更新时间…' :
              tab === 'discovery' ? `最近分析 ${sourceTime(sourceStatus.ai_candidates)}` :
              tab === 'update' ? `最近变化 ${sourceTime(sourceStatus.skill_changes)} · 最近采集 ${sourceTime(sourceStatus.observations)}` :
              `最近采集 ${sourceTime(sourceStatus.recruitment)} · 薪资 ${sourceTime(sourceStatus.salary)}`}
          </span>
          <button className="shrink-0 min-h-10 min-w-[5rem] underline" onClick={refresh} disabled={updating}>{updating ? '更新中…' : '刷新数据'}</button>
        </div>
        {Object.entries(sources).map(([name, source]) => source.failed &&
          <p key={name} role="alert" className="text-sm">{name}暂时无法更新。{source.data && '保留了上次结果。'}
            <button onClick={source.retry} className="min-h-10 underline ml-2">重试{name}</button>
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
                  <span>{job.crawl_time ? `记录于 ${job.crawl_time}` : '采集时间未记录'}</span>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {tab === 'update' && (
        <div className="space-y-4">
          <SkillChangeRiver refreshKey={revision} selectedJob={selectedJob} onSelect={setSelectedJob} />
          <div className="flex gap-3 items-center justify-between">
            <h2 className="text-base font-bold">近期变化候选</h2>
            {selectedJob && <button onClick={() => setSelectedJob(undefined)}
              className="text-sm underline min-h-8 text-[var(--color-primary)]">查看全部岗位</button>}
          </div>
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
            <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
              <div className="min-w-0 space-y-2 max-h-60 lg:max-h-[700px] overflow-y-auto pr-1" aria-label="技能变化候选岗位">
                {skillChanges.map(c => {
                  const isSelected = selectedJob === c.job_id
                  return (
                    <button key={c.job_id} onClick={() => setSelectedJob(isSelected ? undefined : c.job_id)} aria-pressed={isSelected}
                      aria-controls="trend-change-detail"
                      className="xt-interactive w-full text-left rounded-xl border p-3"
                      style={{
                        borderColor: isSelected ? 'var(--color-primary)' : 'var(--color-outline-variant)',
                        background: isSelected ? 'var(--accent-cyan-dim)' : 'var(--color-surface-container-lowest)',
                      }}>
                      <p className="text-sm font-semibold truncate" style={{ color: 'var(--color-on-surface)' }}>
                        {c.job_title || '原岗位已移除'}
                      </p>
                      <p className="text-xs mt-0.5 truncate" style={{ color: 'var(--color-on-surface-variant)' }}>
                        {c.company || '—'}
                      </p>
                      <div className="flex gap-2 text-xs mt-1.5 flex-wrap items-center">
                        {c.added.length > 0 && (
                          <span className="px-1.5 py-0.5 rounded font-semibold"
                            style={{ background: 'var(--accent-green-dim)', color: 'var(--accent-green)' }}>
                            {c.added.length} 项新增提及
                          </span>
                        )}
                        {c.removed.length > 0 && (
                          <span className="px-1.5 py-0.5 rounded font-semibold"
                            style={{ background: 'var(--accent-red-dim)', color: 'var(--accent-red)' }}>
                            {c.removed.length} 项未再提及
                          </span>
                        )}
                        {c.modified.length > 0 && (
                          <span className="px-1.5 py-0.5 rounded font-semibold"
                            style={{ background: 'var(--accent-purple-dim)', color: 'var(--accent-purple)' }}>
                            {c.modified.length} 项描述变动
                          </span>
                        )}
                        <span className="ml-auto flex items-center gap-1" style={{ color: 'var(--color-on-surface-variant)' }}>
                          <Database className="h-3 w-3" /> {c.source_count} 条来源
                        </span>
                      </div>
                    </button>
                  )
                })}
              </div>

              <div className="min-w-0" id="trend-change-detail">
                {!selectedChange && snapshots.loading && <p role="status">正在读取所选岗位…</p>}
                {!selectedChange && snapshots.failed && <p role="alert">暂时无法读取所选岗位。
                  <button className="underline min-h-8" onClick={snapshots.retry}>重试岗位详情</button>
                </p>}
                {selectedChange && (
                  <ChangeDetail
                    key={selectedChange.id} change={selectedChange}
                    onOpenHistory={() => setHistoryFor({
                      jobId: selectedChange.job_id, title: selectedChange.job_title,
                      posting: !!selectedChange.has_posting, candidates: true,
                    })}
                  />
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {historyFor && (
        <ActionDialog label="岗位历史变化" className="w-[640px]" onClose={() => setHistoryFor(null)}>
          <div className="sticky top-0 z-10 p-4 sm:px-6 border-b flex items-center gap-3 justify-between bg-[var(--color-surface-container-lowest)]">
            <h2 className="font-bold flex items-center gap-2 min-w-0">
              <Clock className="h-4 w-4 shrink-0 text-[var(--color-primary)]"/>
              <span className="line-clamp-2">{historyFor.title || '岗位历史变化'}</span>
            </h2>
            <button onClick={() => setHistoryFor(null)} className="xt-interactive shrink-0 text-sm px-3 py-1.5 border rounded-lg">关闭</button>
          </div>
          <div className="p-4 sm:p-6 space-y-5">
            {historyFor.posting && <PostingHistory jobId={historyFor.jobId} revision={revision}/>}
            {historyFor.candidates && <section className="space-y-2 text-sm" aria-label="技能变化候选">
              <h3 className="font-semibold">技能变化候选</h3>
              <p className="text-xs text-[var(--color-on-surface-variant)]">以下是系统检测到的差异，仍需对照招聘原文核实。</p>
              {historyLoading && <p role="status">正在读取候选记录…</p>}
              {snapshots.failed && <p role="alert">{history.length ? '刷新失败，保留上次的候选记录。' : '读取候选记录失败。'}
                <button onClick={snapshots.retry} className="underline min-h-8">重试候选记录</button></p>}
              {!historyLoading && !snapshots.failed && !history.length && <p>暂未记录到技能变化候选。</p>}
              {history.map(h => <div key={h.id} className="rounded-xl border p-3 space-y-1 [overflow-wrap:anywhere]">
                <p className="text-xs text-[var(--color-on-surface-variant)]">{h.created_at} · {h.company || h.source}</p>
                <CandidateChanges change={h} />
              </div>)}
            </section>}
          </div>
        </ActionDialog>
      )}
    </div>
  )
}

function CandidateChanges({ change }: { change: SkillChange }) {
  const { added, removed, modified } = change
  if (!added.length && !removed.length && !modified.length) return <p>本次没有可展示的技能差异。</p>
  return <div className="space-y-2">
    {([['新增提及', added], ['未再提及', removed]] as const).map(([label, skills]) =>
      skills.length > 0 && <div key={label}>
        <p className="text-xs font-semibold mb-1 text-[var(--color-on-surface-variant)]">{label} · {skills.length} 项</p>
        <p>{skills.slice(0, 8).join('、')}</p>
        {skills.length > 8 && <details className="text-sm">
          <summary className="cursor-pointer min-h-8 py-1 text-[var(--color-primary)]">其余 {skills.length - 8} 项{label}</summary>
          {skills.slice(8).join('、')}
        </details>}
      </div>)}
    {modified.length > 0 && <div>
      <p className="text-xs font-semibold mb-1 text-[var(--color-on-surface-variant)]">描述变动 · {modified.length} 项</p>
      <ul className="space-y-1">{modified.map((m, i) => <li key={i}>{m.skill || '技能要求'}
        {m.from && m.to && ` · ${m.from} → ${m.to}`}</li>)}</ul>
    </div>}
  </div>
}

function ChangeDetail({ change, onOpenHistory }: { change: SkillChange; onOpenHistory: () => void }) {
  const evidence = [...new Set(change.data_sources.map(s => [s.source, s.company].filter(Boolean).join(' · ')).filter(Boolean))]
  return <section aria-label="岗位差异详情" className="text-sm space-y-4 rounded-2xl border p-4 sm:p-6 [overflow-wrap:anywhere] bg-[var(--color-surface-container-lowest)]">
    <div className="flex flex-wrap items-center gap-3 justify-between">
      <div className="flex-1 min-w-32">
        <h3 className="text-base font-semibold">{change.job_title || '原岗位已移除'}</h3>
        <p className="text-xs mt-1 text-[var(--color-on-surface-variant)]">{change.company || change.source} · {change.created_at}</p>
      </div>
      <button onClick={onOpenHistory} className="xt-interactive shrink-0 text-xs px-3 py-2 rounded-lg flex items-center gap-1.5 border text-[var(--color-primary)]">
        <History className="h-3.5 w-3.5" />历史变化
      </button>
    </div>
    <div className="rounded-xl p-3 bg-[var(--color-surface-container-low)]">
      <CandidateChanges change={change}/>
    </div>
    <p className="text-xs text-[var(--color-on-surface-variant)]">这是系统检测到的差异。未再提及的技能仍可能是岗位要求。</p>
    {change.current_skills.length > 0 && <details>
      <summary className="cursor-pointer min-h-8 py-1">当前岗位标签 · {change.current_skills.length} 项</summary>
      {change.current_skills.join('、')}
    </details>}
    {evidence.length > 0 && <details>
      <summary className="cursor-pointer min-h-8 py-1">关联来源 · {evidence.length} 组</summary>
      <ul>{evidence.map(item => <li key={item}>{item}</li>)}</ul>
    </details>}
  </section>
}
