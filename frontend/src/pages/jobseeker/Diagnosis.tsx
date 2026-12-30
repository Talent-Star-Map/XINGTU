import { useMatchVisit } from '../../lib/useMatchVisit'
import { useMatchSession } from '../../lib/matchSession'
import { useState, useEffect, useCallback, useRef } from 'react'
import { ArrowLeft, Target, AlertCircle, BookOpen, Sparkles, LogIn, RefreshCw } from 'lucide-react'
import { JSNav } from '../../lib/NavContext'
import { useLearning } from '../../lib/LearningContext'
import { SkeletonCard } from '../../components/match/Skeleton'
import type { ComparedSkills } from '../../components/match/SkillGapCards'
import MatchScorePanel, { type ScoreReport } from '../../components/match/MatchScorePanel'
import LearningGantt from '../../components/visuals/LearningGantt'
import GapAnalysisList from '../../components/match/GapAnalysisList'
import { groupMissingSkills, activePhases, estimateWeeks, totalWeeksOf, PHASE_TITLES } from '../../lib/learningPhases'

interface MatchResult extends ScoreReport {
  skills: ComparedSkills
  recommendations: string[]
}

type ErrorCode = 'AUTH_EXPIRED' | 'NO_PROFILE' | 'NO_JOB_SKILLS' | 'NOT_FOUND' | 'NETWORK' | 'SERVER'

interface ErrorState { code: ErrorCode; message: string }

function formatTime(ts?: number) {
  if (!ts) return ''
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export default function Diagnosis() {
  const session = useMatchSession()
  const { initial, remember, restored } = useMatchVisit(session, 'diagnosis')
  const { setPage } = JSNav.use()
  const { refreshHistory } = useLearning()
  const resume = useRef<{ id: number; salary_min: number; salary_max: number } | null>(null)
  const inputSkills = useRef<string[]>([])
  const inFlight = useRef<AbortController | null>(null)
  const [ready, setReady] = useState(false)
  const [job, setJob] = useState<any>(null)
  const [result, setResult] = useState<MatchResult | null>(null)
  const [resultAt, setResultAt] = useState<number | undefined>()
  const [analyzing, setAnalyzing] = useState(false)
  const [reviewError, setReviewError] = useState('')
  const [error, setError] = useState<ErrorState | null>(null)

  const persistResult = useCallback((jobData: any, matchResult: MatchResult) => {
    const groups = groupMissingSkills(matchResult.skills?.miss)
    const phases = activePhases(groups).map((p, i) => ({
      phase: i + 1,
      title: PHASE_TITLES[p],
      duration: `${estimateWeeks(p, groups[p].length)} 周`,
      skills: groups[p],
      goals: groups[p].map(s => `掌握 ${s} 的基本使用`),
    }))
    const timestamp = Date.now()
    const fullResult = { job: jobData, result: matchResult, phases, timestamp, resume: resume.current, inputSkills: inputSkills.current }
    const snapshot = JSON.stringify(fullResult)
    session.setItem('jt_diagnosis_result', snapshot)
    remember('jt_diagnosis_result', snapshot)

    const report = {
      id: timestamp,
      timestamp,
      jobId: jobData.id,
      jobTitle: jobData.title,
      jobCompany: jobData.company,
      jobLocation: jobData.location,
      jobSalary: jobData.salary,
      overall: Math.round(matchResult.overall),
      grade: matchResult.grade,
      haveCount: matchResult.skills.have.length,
      missCount: matchResult.skills.miss.length,
      phases,
      recommendations: matchResult.recommendations,
      skills: matchResult.skills,
      dims: matchResult.dims || null,
      synced: Number((matchResult as MatchResult & { history_id?: number }).history_id) > 0,
    }
    if (!report.synced) {
      let history = []
      try {
        const stored = JSON.parse(session.getItem('jt_diagnosis_history') || '[]')
        if (Array.isArray(stored)) history = stored
      } catch { /* a corrupt local queue must not hide a valid result */ }
      session.setItem('jt_diagnosis_history', JSON.stringify([report, ...history]))
      void refreshHistory()
    }
    setResultAt(timestamp)
  }, [refreshHistory, session, remember])

  const runAnalyze = useCallback(async (jobData: any, skills: string[]) => {
    const token = localStorage.getItem('xingtu_token')
    if (!token) { setError({ code: 'AUTH_EXPIRED', message: '请先登录' }); return }
    inFlight.current?.abort()
    const request = new AbortController()
    inFlight.current = request
    const timer = window.setTimeout(() => request.abort(), 20000)
    setReviewError('')
    setAnalyzing(true)
    setError(null)
    try {
      // Keep a resume analysis tied to the selected resume and pay expectations.
      const source = resume.current
      const url = source ? `/api/resume-center/${source.id}/analyze` : '/api/match/analyze'
      const body = source
        ? { job_id: jobData.id, salary_min: source.salary_min, salary_max: source.salary_max }
        : { job_id: jobData.id, skills, use_profile_skills: !skills.length, use_parsed_resume_cache: false }
      const r = await fetch(url, {
        method: 'POST', signal: request.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })

      if (inFlight.current !== request || !session.current()) return
      if (!r.ok) {
        let message = `服务器错误 (${r.status})`
        try {
          const errData = await r.json()
          if (typeof errData.detail === 'string') message = errData.detail
        } catch { /* 响应体不是 JSON，保留默认文案 */ }
        if (r.status === 401) {
          setError({ code: 'AUTH_EXPIRED', message: '登录已过期，请重新登录' })
        } else if (r.status === 404) {
          setError({ code: 'NOT_FOUND', message: '岗位不存在，可能已被下线' })
        } else {
          setError({ code: 'SERVER', message })
        }
        return
      }

      const d = await r.json()
      if (inFlight.current !== request || !session.current()) return
      if (!d.success) {
        if (d.code === 'NO_PROFILE') {
          setError({ code: 'NO_PROFILE', message: '先在匹配页添加技能，或在个人主页填写技能。' })
        } else if (d.code === 'NO_JOB_SKILLS' || d.error?.code === 'NO_JOB_SKILLS') {
          setError({ code: 'NO_JOB_SKILLS', message: '岗位暂未列出技能要求，换一个有技能标签的岗位再试。' })
        } else {
          setError({ code: 'SERVER', message: d.error?.message || d.message || '分析失败' })
        }
        return
      }

      const score = source ? d.data.analysis : d.data
      const target = source ? d.data.job : jobData
      setJob(target)
      setResult(score)
      persistResult(target, score)
    } catch {
      if (inFlight.current === request && session.current()) setError({
        code: 'NETWORK',
        message: request.signal.aborted ? '分析时间较长，请重试。已保留所选岗位和技能。' : '连接失败，已保留所选岗位和技能。',
      })
    } finally {
      window.clearTimeout(timer)
      if (inFlight.current === request) {
        inFlight.current = null
        setAnalyzing(false)
      }
    }
  }, [persistResult, session])

  useEffect(() => {
    try {
      const data = JSON.parse(initial?.jt_diagnosis_result || 'null')
      // A legacy history projection contains no input or score dimensions.
      // Never submit a fresh analysis using another job's selected skills.
      const target = data?.openedAt && !data?.result?.dims ? null : data?.job || JSON.parse(initial?.jt_diagnosis_job || 'null')
      const skills = data?.inputSkills ?? JSON.parse(initial?.jt_diagnosis_skills || '[]')
      inputSkills.current = Array.isArray(skills) ? skills.filter(s => typeof s === 'string') : []
      if (target?.id) {
        setJob(target)
        resume.current = Number.isSafeInteger(data?.resume?.id) && data.resume.id > 0 ? data.resume : null
        // Opening or refreshing a completed result is a read. Starting a new
        // diagnosis clears the previous result in both job entry points.
        if (data?.result?.dims && data.result.skills && data.timestamp > 0) {
          setResult(data.result)
          setResultAt(data.timestamp)
          if (data.fromPreview && data.result.unavailable_job_information) persistResult(target, data.result)
        } else if (restored) {
          setError({ code: 'NETWORK', message: '没有可恢复的诊断结果。可以重试本次岗位诊断。' })
        } else {
          void runAnalyze(target, inputSkills.current)
        }
      }
    } catch { /* missing selection is handled below */ }
    setReady(true)
    return () => {
      inFlight.current?.abort()
      inFlight.current = null
    }
  }, [persistResult, runAnalyze, initial, restored])

  function reviewJob() {
    if (!job || !result || !resultAt ||
        !session.setItem('jt_job_detail', JSON.stringify({...job, reviewAt: resultAt}))) {
      setReviewError('无法保留本次诊断，请检查浏览器存储权限。')
      return
    }
    setPage('job-detail')
  }
  function handleGoToLearning() {
    if (!job || !result) return
    const target = {
      job: { id: job.id, title: job.title, company: job.company },
      result: { skills: result.skills }, openedAt: Date.now(),
    }
    if (!session.setItem('jt_learning_target', JSON.stringify(target))) {
      setReviewError('无法保留学习目标，请检查浏览器存储权限。')
      return
    }
    setPage('learning')
  }

  const handleRediagnose = () => {
    if (!job) return
    // Keep the previous result available until a retry succeeds.
    runAnalyze(job, inputSkills.current)
  }

  if (!ready) return <div className="p-6 text-sm" role="status">正在读取岗位…</div>
  if (!job) return (
    <div className="max-w-5xl mx-auto px-6 py-12">
      <div className="rounded-2xl border p-8 text-center max-w-md mx-auto" style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}>
        <AlertCircle className="h-10 w-10 mx-auto mb-3" style={{ color: 'var(--color-outline)' }} />
        <p className="text-sm font-medium mb-4" style={{ color: 'var(--color-on-surface-variant)' }}>{initial ? '未选择岗位' : '上次的诊断记录已过期，请重新选择岗位。'}</p>
        <button onClick={() => setPage('match')} className="px-4 py-2 rounded-lg text-xs font-semibold text-[var(--color-on-primary)]" style={{ background: 'var(--color-primary)' }}>返回匹配</button>
      </div>
    </div>
  )

  if (error && !result) return (
    <div className="max-w-5xl mx-auto px-6 py-12">
      <div className="rounded-2xl border p-8 text-center max-w-md mx-auto" style={{ borderColor: 'rgba(220,38,38,0.2)', background: 'rgba(220,38,38,0.04)' }}>
        <AlertCircle className="h-10 w-10 mx-auto mb-3" style={{ color: 'var(--accent-red)' }} />
        <p className="text-sm font-medium mb-1" role="alert">{error.code === 'NO_PROFILE' ? '还需要你的技能' : '暂时无法分析'}</p>
        <p className="text-xs mb-4" style={{ color: 'var(--color-on-surface-variant)' }}>{error.message}</p>
        <div className="flex gap-2 justify-center">
          {(error.code === 'SERVER' || error.code === 'NETWORK') && (
            <button disabled={analyzing} onClick={handleRediagnose}
              className="px-4 py-2 rounded-lg text-xs font-semibold text-[var(--color-on-primary)] flex items-center gap-1" style={{ background: 'var(--color-primary)' }}>
              <RefreshCw className="h-3.5 w-3.5" /> 重试
            </button>
          )}
          <button onClick={() => setPage('match')}
            className="px-4 py-2 rounded-lg text-xs font-semibold border" style={{ borderColor: 'var(--color-outline-variant)', color: 'var(--color-on-surface-variant)' }}>{error.code === 'NO_PROFILE' ? '返回匹配页添加技能' : '返回匹配'}</button>
          {error.code === 'AUTH_EXPIRED' && (
            <button onClick={() => { window.dispatchEvent(new Event('xingtu:unauthorized')); window.location.replace('/login/jobseeker') }}
              className="px-4 py-2 rounded-lg text-xs font-semibold text-[var(--color-on-primary)] flex items-center gap-1" style={{ background: 'var(--color-primary)' }}>
              <LogIn className="h-3.5 w-3.5" /> 重新登录
            </button>
          )}
        </div>
      </div>
    </div>
  )

  const groups = result ? groupMissingSkills(result.skills?.miss) : { high: [], medium: [], low: [] }
  const phases = activePhases(groups).map((p, i) => ({
    phase: i + 1,
    title: PHASE_TITLES[p],
    duration: `${estimateWeeks(p, groups[p].length)} 周`,
    skills: groups[p],
  }))
  const totalWeeks = totalWeeksOf(groups)

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-6 space-y-6 [overflow-wrap:anywhere]">
      <div className="flex items-center gap-4 flex-wrap">
        <button onClick={() => setPage('match')} className="flex items-center gap-1 text-sm font-medium" style={{ color: 'var(--color-on-surface-variant)' }}>
          <ArrowLeft className="h-4 w-4" /> 返回匹配
        </button>
        <h1 className="min-w-0 text-xl font-bold flex items-center gap-2" style={{ color: 'var(--color-on-surface)' }}>
          <Target className="h-5 w-5 shrink-0" style={{ color: 'var(--color-primary)' }} /> 诊断结果：{job.title}
        </h1>
        {resultAt && (
          <div className="ml-auto flex flex-wrap items-center gap-3">
            <span className="text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>诊断于 {formatTime(resultAt)}</span>
            <button disabled={analyzing} onClick={handleRediagnose}
              className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold border"
              style={{ borderColor: 'var(--color-outline-variant)', color: 'var(--color-primary)' }}>
              <RefreshCw className="h-3 w-3" /> {analyzing ? '正在更新' : '重新诊断'}
            </button>
          </div>
        )}
      </div>

      {error && <p role="alert" className="text-sm">本次未更新，仍显示上一次结果。{error.message}</p>}
      {analyzing && !result && <div className="space-y-4" role="status" aria-label="正在分析岗位与技能">{[1, 2, 3].map(i => <SkeletonCard key={i} />)}</div>}

      {result && (
        <div className="space-y-6" aria-busy={analyzing}>
          {!result.unavailable_job_information && <p className="text-sm" role="status">这是旧版诊断记录，重新诊断可按当前规则更新。</p>}
          {result.unavailable_job_information && resultAt && resultAt < Date.now() - 86400000 &&
            <p className="text-sm xt-muted" role="status">这是上次的诊断。岗位要求或资料可能有变化，重新诊断可查看最新结果。</p>}
          <MatchScorePanel result={result} onReview={reviewJob} reviewingDisabled={analyzing} />
          {reviewError && <p role="alert" className="text-sm">{reviewError}</p>}
          <GapAnalysisList result={result} />

          {/* 学习路径概览 + 进入学习按钮 */}
          {phases.length > 0 && (
            <div className="rounded-2xl border p-4 sm:p-6" style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}>
              <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                <div>
                  <h3 className="text-base font-bold" style={{ color: 'var(--color-on-surface)' }}>学习路径规划</h3>
                  <p className="text-sm mt-1" style={{ color: 'var(--color-on-surface-variant)' }}>
                    共 {phases.length} 个阶段，按技能项数估算约 {totalWeeks} 周。可以跳过已熟悉的内容。
                  </p>
                </div>
              </div>
              <LearningGantt phases={phases} withSkills />
            </div>
          )}

          {/* 快捷操作 */}
          <div className="flex gap-3">
            <button onClick={() => setPage('match')}
              className="flex-1 h-11 rounded-xl text-sm font-semibold border flex items-center justify-center gap-2"
              style={{ borderColor: 'var(--color-outline-variant)', color: 'var(--color-on-surface-variant)' }}>
              <Sparkles className="h-4 w-4" /> 匹配其他岗位
            </button>
            {phases.length > 0 && <button onClick={handleGoToLearning}
              className="flex-1 h-11 rounded-xl text-sm font-semibold text-[var(--color-on-primary)] flex items-center justify-center gap-2"
              style={{ background: 'var(--color-primary)' }}>
              <BookOpen className="h-4 w-4" /> 进入学习
            </button>}
          </div>
        </div>
      )}
    </div>
  )
}
