import { useMatchSession } from '../../../lib/matchSession'
import { useRef, useEffect, useMemo, useState } from 'react'
import ActionDialog from '../../ActionDialog'
import {
  Search, Loader2, X, Target, ArrowRight, TrendingUp, BookOpen,
  CheckCircle2, AlertCircle, Briefcase, MapPin, Wallet,
} from 'lucide-react'


interface JobLite {
  id: number
  title: string
  company: string
  location?: string
  salary?: string
  education?: string
  experience?: string
  skills: string[]
}

interface Analysis {
  overall: number
  grade: string
  dims: Record<string, { score: number; weight: number; weighted: number }>
  skills: {
    have: { skill: string; matched_as: string; is_core: boolean; match_level: string }[]
    miss: { skill: string; priority: string; reason?: string; is_core: boolean; adjacent: boolean }[]
    extra: string[]
  }
  summary: string
  recommendations: string[]
}

interface Props {
  resumeId: number | string
  resumeTitle: string
  /** 简历里是否有技能内容：没有时后端会直接拒绝分析，前端先拦住 */
  hasSkills?: boolean
  onClose: () => void
}

const DIM_LABELS: Record<string, string> = {
  skill: '技能匹配',
  experience: '经验匹配',
  education: '学历匹配',
  salary: '薪资匹配',
  location: '地域匹配',
}

const PRIORITY_COLOR: Record<string, string> = {
  high: 'var(--accent-red, #ef4444)',
  medium: 'var(--accent-orange, #f59e0b)',
  low: 'var(--color-on-surface-variant)',
}

function gradeColor(score: number): string {
  if (score >= 90) return '#10b981'
  if (score >= 80) return 'var(--accent-blue, #3b82f6)'
  if (score >= 70) return '#8b5cf6'
  if (score >= 60) return '#f59e0b'
  return '#ef4444'
}

export default function MatchAnalysisDialog({ resumeId, resumeTitle, hasSkills = true, onClose }: Props) {
  const session = useMatchSession()
  const [keyword, setKeyword] = useState('')
  const [jobs, setJobs] = useState<JobLite[]>([])
  const [searching, setSearching] = useState(false)
  const [selected, setSelected] = useState<JobLite | null>(null)
  const [salaryMin, setSalaryMin] = useState('')
  const [salaryMax, setSalaryMax] = useState('')
  const [showSalary, setShowSalary] = useState(false)
  const [analyzing, setAnalyzing] = useState(false)
  const [result, setResult] = useState<{ analysis: Analysis; job: JobLite; resumeSkills: string[] } | null>(null)

  const [problem, setProblem] = useState('')
  const [searchFailed, setSearchFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const pending = useRef<AbortController | null>(null)

  useEffect(() => {
    if (result) return
    const op = new AbortController()
    let active = true
    let timeout = 0
    setSearching(true)
    setSearchFailed(false)
    const timer = window.setTimeout(async () => {
      timeout = window.setTimeout(() => op.abort(), 12000)
      try {
        const params = new URLSearchParams({ page: '1', size: '8', keyword: keyword.trim() })
        const r = await fetch('/api/jobs?' + params, { signal: op.signal })
        const d = await r.json()
        if (!r.ok || !d.success || !Array.isArray(d.data)) throw new Error()
        if (active) setJobs(d.data)
      } catch {
        if (active) setSearchFailed(true)
      } finally {
        window.clearTimeout(timeout)
        if (active) setSearching(false)
      }
    }, keyword ? 230 : 0)
    return () => { active = false; window.clearTimeout(timer); window.clearTimeout(timeout); op.abort() }
  }, [keyword, result, attempt])

  useEffect(() => () => { pending.current?.abort(); pending.current = null }, [])

  const pay = () => ({
    salary_min: Math.round(Number(salaryMin || 0) * 1000),
    salary_max: Math.round(Number(salaryMax || 0) * 1000),
  })

  async function runAnalyze() {
    if (!selected || pending.current) return
    const { salary_min, salary_max } = pay()
    if (!Number.isSafeInteger(salary_min) || !Number.isSafeInteger(salary_max)
        || salary_min < 0 || salary_max < 0 || (salary_max && salary_max < salary_min)) {
      setProblem('请核对期望月薪，上限应不低于下限。')
      setShowSalary(true)
      return
    }
    const op = new AbortController()
    pending.current = op
    const timer = window.setTimeout(() => op.abort(), 20000)
    setAnalyzing(true)
    setProblem('')
    try {
      const r = await fetch(`/api/resume-center/${resumeId}/analyze`, {
        method: 'POST', signal: op.signal, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ job_id: selected.id, salary_min, salary_max }),
      })
      const d = await r.json()
      if (pending.current !== op || !session.current()) return
      if (!r.ok || !d.success) {
        setProblem(d.error?.message || '暂时无法分析，请重试。')
        return
      }
      setResult({ analysis: d.data.analysis, job: d.data.job, resumeSkills: d.data.profile_echo?.skills || [] })
    } catch {
      if (pending.current === op) setProblem('分析未完成，可保留当前选择重试。')
    } finally {
      window.clearTimeout(timer)
      if (pending.current === op) { pending.current = null; setAnalyzing(false) }
    }
  }

  function goTo(page: 'diagnosis' | 'job-detail') {
    if (!result) return
    const snapshot = { job: result.job, result: result.analysis, timestamp: Date.now(),
      resume: { id: Number(resumeId), ...pay() }, fromPreview: true }
    const saved = session.setItem('jt_diagnosis_skills', JSON.stringify(result.resumeSkills))
      && (page === 'diagnosis'
        ? session.setItem('jt_diagnosis_result', JSON.stringify(snapshot))
        : session.setItem('jt_job_detail', JSON.stringify({ ...result.job, resumePreview: snapshot })))
    if (!saved) {
      setProblem('无法保留匹配结果，请检查浏览器存储权限。')
      return
    }
    window.location.hash = '#/' + page
    onClose()
  }

  const score = result?.analysis.overall ?? 0
  const ring = useMemo(() => {
    const r = 46
    const c = 2 * Math.PI * r
    return { r, c, dash: (score / 100) * c }
  }, [score])

  return (
    <ActionDialog label="简历岗位匹配分析" onClose={onClose} className="w-[56rem] xt-analysis">
      <div className="w-full max-h-[90dvh] overflow-hidden rounded-2xl flex flex-col">

        {/* 头部 */}
        <div className="shrink-0 flex items-center justify-between px-6 py-4 border-b"
          style={{ borderColor: 'var(--color-outline-variant)' }}>
          <div className="min-w-0">
            <h3 className="text-base font-semibold flex items-center gap-2" style={{ color: 'var(--color-on-surface)' }}>
              <Target className="h-4 w-4" style={{ color: 'var(--accent-blue)' }} /> 简历岗位匹配分析
            </h3>
            <p className="text-xs mt-0.5 truncate" style={{ color: 'var(--color-on-surface-variant)' }}>
              {resumeTitle} · 与平台岗位比一次，看清差距
            </p>
          </div>
          <button onClick={onClose} aria-label="关闭匹配分析" className="p-2" style={{ color: 'var(--color-on-surface-variant)' }}><X className="h-4 w-4" /></button>
        </div>

        {problem && <p role="alert" className="px-5 py-2 text-sm text-[var(--accent-red)]">{problem}</p>}
        {!result ? (
          <>
            {/* 选岗位 */}
            <fieldset className="flex-1 min-h-0 min-w-0 overflow-auto px-6 py-4" disabled={analyzing}>
              <div className="relative mb-3">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4" style={{ color: 'var(--color-on-surface-variant)' }} />
                <input aria-label="搜索目标岗位" value={keyword} onChange={e => { setKeyword(e.target.value); setSelected(null); setProblem('') }}
                  placeholder="搜岗位名、公司或技能，如 Python、后端"
                  className="w-full h-10 pl-9 pr-3 rounded-xl text-sm border outline-none"
                  style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface)', color: 'var(--color-on-surface)' }} />
              </div>

              <div className="rounded-xl border overflow-hidden" style={{ borderColor: 'var(--color-outline-variant)' }}>
                {searching ? (
                  <div className="flex items-center justify-center py-10 gap-2 text-sm" style={{ color: 'var(--color-on-surface-variant)' }}>
                    <Loader2 className="h-4 w-4 animate-spin" /> 加载岗位…
                  </div>
                ) : searchFailed ? (
                  <div role="alert" className="p-5 text-sm">岗位加载失败。
                    <button className="underline" onClick={() => setAttempt(n => n + 1)}>重新加载</button>
                  </div>
                ) : jobs.length === 0 ? (
                  <p className="py-10 text-center text-sm" style={{ color: 'var(--color-on-surface-variant)' }}>
                    没有找到岗位，换个关键词试试
                  </p>
                ) : (
                  <ul className="divide-y" style={{ borderColor: 'var(--color-outline-variant)' }}>
                    {jobs.map(j => {
                      const active = selected?.id === j.id
                      return (
                        <li key={j.id}>
                          <button aria-pressed={active} disabled={!j.skills?.length} onClick={() => { setSelected(active ? null : j); setProblem('') }}
                            className="w-full px-4 py-3 text-left transition-colors hover:bg-black/[0.03]"
                            style={{ background: active ? 'var(--accent-blue-dim, #dbeafe)' : 'transparent' }}>
                            <div className="flex items-center gap-2">
                              <span className="text-sm font-medium truncate" style={{ color: 'var(--color-on-surface)' }}>{j.title}</span>
                              {active && <CheckCircle2 className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--accent-blue)' }} />}
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]" style={{ color: 'var(--color-on-surface-variant)' }}>
                              <span className="inline-flex items-center gap-1"><Briefcase className="h-3 w-3" />{j.company || '—'}</span>
                              <span className="inline-flex items-center gap-1"><MapPin className="h-3 w-3" />{j.location || '不限'}</span>
                              <span className="inline-flex items-center gap-1"><Wallet className="h-3 w-3" />{j.salary}</span>
                              <span>{j.experience || '经验未标注'} · {j.education || '学历未标注'}</span>
                            </div>
                            <div className="mt-1.5 flex flex-wrap gap-1">
                              {!j.skills?.length && <span className="text-xs">尚未标注技能，暂不可分析</span>}
                              {Array.from(new Set(j.skills || [])).slice(0, 6).map(s => (
                                <span key={s} className="text-[10px] px-1.5 py-0.5 rounded"
                                  style={{ background: 'var(--color-surface-container-high)', color: 'var(--color-on-surface-variant)' }}>{s}</span>
                              ))}
                            </div>
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </div>

              {/* 期望薪资（可选） */}
              <div className="mt-4">
                <button onClick={() => setShowSalary(v => !v)} className="text-xs underline"
                  style={{ color: 'var(--color-on-surface-variant)' }}>
                  {showSalary ? '收起' : (salaryMin || salaryMax ? `期望月薪 ${salaryMin || salaryMax}–${salaryMax || salaryMin} K · 修改` : '填写期望月薪（可选）')}
                </button>
                {showSalary && (
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>
                    <input aria-label="月薪下限（千元）" value={salaryMin} inputMode="decimal"
                      onChange={e => { if (/^\d{0,6}(\.\d{0,3})?$/.test(e.target.value)) setSalaryMin(e.target.value) }}
                      placeholder="最低 K" className="w-24 h-8 px-2 rounded-lg border outline-none"
                      style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface)', color: 'var(--color-on-surface)' }} />
                    <span>—</span>
                    <input aria-label="月薪上限（千元）" value={salaryMax} inputMode="decimal"
                      onChange={e => { if (/^\d{0,6}(\.\d{0,3})?$/.test(e.target.value)) setSalaryMax(e.target.value) }}
                      placeholder="最高 K" className="w-24 h-8 px-2 rounded-lg border outline-none"
                      style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface)', color: 'var(--color-on-surface)' }} />
                    <span>K / 月，不填按中性分计算</span>
                  </div>
                )}
              </div>
            </fieldset>

            <div className="shrink-0 flex flex-wrap gap-2 items-center justify-between px-6 py-3 border-t"
              style={{ borderColor: 'var(--color-outline-variant)' }}>
              <span className="text-xs" style={{ color: hasSkills ? 'var(--color-on-surface-variant)' : '#b45309' }}>
                {!hasSkills
                  ? '这份简历还没有技能内容，先在「技能特长」里补几项'
                  : selected ? `已选：${selected.title}` : '选一个岗位开始分析'}
              </span>
              <button onClick={runAnalyze} disabled={!selected || searching || searchFailed || analyzing || !hasSkills}
                className="h-9 px-5 rounded-lg text-sm font-medium flex items-center gap-2 disabled:opacity-50"
                style={{ background: 'var(--accent-blue)', color: '#fff' }}>
                {analyzing ? <Loader2 className="h-4 w-4 animate-spin" /> : <TrendingUp className="h-4 w-4" />}
                {analyzing ? '分析中…' : '开始分析'}
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="flex-1 overflow-auto px-6 py-5">
              {/* 概览 */}
              <div className="flex items-center gap-6 rounded-2xl p-5"
                style={{ background: 'var(--color-surface-container)' }}>
                <div className="relative shrink-0">
                  <svg width="112" height="112" viewBox="0 0 112 112">
                    <circle cx="56" cy="56" r={ring.r} fill="none" stroke="var(--color-surface-container-high)" strokeWidth="10" />
                    <circle cx="56" cy="56" r={ring.r} fill="none" stroke={gradeColor(score)} strokeWidth="10"
                      strokeLinecap="round" strokeDasharray={`${ring.dash} ${ring.c}`}
                      transform="rotate(-90 56 56)" />
                  </svg>
                  <div className="absolute inset-0 flex flex-col items-center justify-center">
                    <span className="text-2xl font-bold tabular-nums" style={{ color: gradeColor(score) }}>{score}</span>
                    <span className="text-[10px]" style={{ color: 'var(--color-on-surface-variant)' }}>{result.analysis.grade} 级</span>
                  </div>
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold" style={{ color: 'var(--color-on-surface)' }}>
                    {result.job.title} · {result.job.company}
                  </p>
                  <p className="mt-1 text-xs leading-relaxed" style={{ color: 'var(--color-on-surface-variant)' }}>
                    {result.analysis.summary}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-3 text-[11px]" style={{ color: 'var(--color-on-surface-variant)' }}>
                    <span>{result.job.location || '地点不限'}</span>
                    <span>{result.job.salary}</span>
                    <span>{result.job.experience || '经验不限'}</span>
                  </div>
                </div>
              </div>

              {/* 四维 */}
              <div className="mt-4 grid grid-cols-2 gap-3">
                {Object.entries(result.analysis.dims).map(([key, d]) => (
                  <div key={key} className="rounded-xl border p-3" style={{ borderColor: 'var(--color-outline-variant)' }}>
                    <div className="flex items-center justify-between text-xs mb-1.5">
                      <span style={{ color: 'var(--color-on-surface)' }}>{DIM_LABELS[key] || key}</span>
                      <span className="tabular-nums" style={{ color: 'var(--color-on-surface-variant)' }}>
                        {d.score} <span className="text-[10px]">× {Math.round(d.weight * 100)}%</span>
                      </span>
                    </div>
                    <div className="h-1.5 rounded-full overflow-hidden" style={{ background: 'var(--color-surface-container-high)' }}>
                      <div className="h-full rounded-full" style={{ width: `${Math.min(d.score, 100)}%`, background: gradeColor(d.score) }} />
                    </div>
                  </div>
                ))}
              </div>

              {/* 命中 / 缺失 */}
              <div className="mt-4 grid grid-cols-2 gap-4">
                <div>
                  <p className="text-xs font-semibold mb-2 flex items-center gap-1" style={{ color: 'var(--color-on-surface)' }}>
                    <CheckCircle2 className="h-3.5 w-3.5" style={{ color: '#10b981' }} />
                    已命中 {result.analysis.skills.have.length}
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {result.analysis.skills.have.length === 0 && (
                      <span className="text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>岗位要求的技能暂时都没对上</span>
                    )}
                    {result.analysis.skills.have.map(h => (
                      <span key={h.skill} className="text-[11px] px-2 py-0.5 rounded-full"
                        style={{ background: 'rgba(16,185,129,0.12)', color: '#059669' }}>
                        {h.skill}{h.match_level !== 'exact' ? ` ≈ ${h.matched_as}` : ''}
                      </span>
                    ))}
                  </div>
                </div>
                <div>
                  <p className="text-xs font-semibold mb-2 flex items-center gap-1" style={{ color: 'var(--color-on-surface)' }}>
                    <AlertCircle className="h-3.5 w-3.5" style={{ color: 'var(--accent-orange, #f59e0b)' }} />
                    还缺 {result.analysis.skills.miss.length}
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {result.analysis.skills.miss.length === 0 && (
                      <span className="text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>岗位要求的技能全部命中</span>
                    )}
                    {result.analysis.skills.miss.map(m => (
                      <span key={m.skill} className="text-[11px] px-2 py-0.5 rounded-full"
                        style={{ background: 'var(--color-surface-container-high)', color: PRIORITY_COLOR[m.priority] }}>
                        {m.skill}{m.adjacent ? ' ·有邻接基础' : ''}
                      </span>
                    ))}
                  </div>
                </div>
              </div>

              {/* 建议 */}
              {result.analysis.recommendations.length > 0 && (
                <div className="mt-4 rounded-xl border p-3" style={{ borderColor: 'var(--color-outline-variant)' }}>
                  <p className="text-xs font-semibold mb-2" style={{ color: 'var(--color-on-surface)' }}>改进建议</p>
                  <ul className="space-y-1">
                    {result.analysis.recommendations.map((r, i) => (
                      <li key={i} className="text-[11px] leading-relaxed flex gap-1.5" style={{ color: 'var(--color-on-surface-variant)' }}>
                        <span style={{ color: 'var(--accent-blue)' }}>·</span><span>{r}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            <div className="shrink-0 flex flex-wrap gap-2 items-center justify-between px-6 py-3 border-t"
              style={{ borderColor: 'var(--color-outline-variant)' }}>
              <button onClick={() => setResult(null)} className="text-xs underline" style={{ color: 'var(--color-on-surface-variant)' }}>
                换一个岗位
              </button>
              <div className="flex flex-wrap items-center gap-2">
                <button onClick={() => goTo('job-detail')} className="h-9 px-4 rounded-lg text-sm border"
                  style={{ borderColor: 'var(--color-outline-variant)', color: 'var(--color-on-surface-variant)' }}>
                  看岗位详情
                </button>
                <button onClick={() => goTo('diagnosis')} className="h-9 px-4 rounded-lg text-sm font-medium flex items-center gap-1.5"
                  style={{ background: 'var(--accent-blue)', color: '#fff' }}>
                  <BookOpen className="h-4 w-4" /> 去诊断看学习路径 <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </ActionDialog>
  )
}
