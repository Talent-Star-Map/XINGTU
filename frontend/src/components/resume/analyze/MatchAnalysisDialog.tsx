import LiveSearchInput from '../../LiveSearchInput'
import { useMatchSession } from '../../../lib/matchSession'
import { useRef, useEffect, useState } from 'react'
import ActionDialog from '../../ActionDialog'
import {
  Search, Loader2, X, Target, ArrowRight, TrendingUp, BookOpen,
  CheckCircle2, Briefcase, MapPin, Wallet,
} from 'lucide-react'
import MatchScorePanel, { type ScoreReport } from '../../match/MatchScorePanel'
import type { ComparedSkills } from '../../match/SkillGapCards'
import GapAnalysisList from '../../match/GapAnalysisList'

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

interface Analysis extends ScoreReport {
  skills: ComparedSkills
  recommendations: string[]
}

interface Props {
  resumeId: number | string
  resumeTitle: string
  /** 简历里是否有技能内容：没有时后端会直接拒绝分析，前端先拦住 */
  hasSkills?: boolean
  onClose: () => void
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
        const params = new URLSearchParams({ page: '1', size: '8', keyword: keyword.trim(), smart: 'true' })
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

  const resultTitle = useRef<HTMLHeadingElement>(null)
  const searchField = useRef<HTMLInputElement>(null)
  const previousResult = useRef(false)
  useEffect(() => {
    if (result) resultTitle.current?.focus({ preventScroll: true })
    else if (previousResult.current) searchField.current?.focus()
    previousResult.current = !!result
  }, [result])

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
                <LiveSearchInput ref={searchField} aria-label="搜索目标岗位" value={keyword} onValueChange={term => { setKeyword(term); setSelected(null); setProblem('') }}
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
                style={{ background: 'var(--color-primary)', color: 'var(--color-on-primary)' }}>
                {analyzing ? <Loader2 className="h-4 w-4 animate-spin" /> : <TrendingUp className="h-4 w-4" />}
                {analyzing ? '分析中…' : '开始分析'}
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="flex-1 min-h-0 overflow-auto px-6 py-4 space-y-3 [overflow-wrap:anywhere]">
              <div>
                <h3 ref={resultTitle} tabIndex={-1} className="text-base font-semibold">{result.job.title}</h3>
                <p className="mt-1 text-xs leading-relaxed" style={{ color: 'var(--color-on-surface-variant)' }}>
                  {[result.job.company, result.job.location, result.job.salary, result.job.experience].filter(Boolean).join(' · ')}
                </p>
              </div>
              <MatchScorePanel result={result.analysis} />
              <GapAnalysisList result={result.analysis} />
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
                  style={{ background: 'var(--color-primary)', color: 'var(--color-on-primary)' }}>
                  <BookOpen className="h-4 w-4" /> {result.analysis.skills.miss.length ? '去诊断看学习路径' : '查看完整诊断'} <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </ActionDialog>
  )
}
