import { useMatchSession } from '../../lib/matchSession'
import { useState, useEffect, useCallback, useRef } from 'react'
import { ArrowLeft, Target, AlertCircle, BookOpen, Sparkles, LogIn, RefreshCw } from 'lucide-react'
import { JSNav } from '../../lib/NavContext'
import { useLearning } from '../../lib/LearningContext'
import { SkeletonCard } from '../../components/match/Skeleton'
import MatchScorePanel from '../../components/match/MatchScorePanel'
import LearningGantt from '../../components/visuals/LearningGantt'
import GapAnalysisList from '../../components/match/GapAnalysisList'
import { groupMissingSkills, activePhases, estimateWeeks, totalWeeksOf, PHASE_TITLES } from '../../lib/learningPhases'

interface MatchResult {
  score_version: string
  overall: number
  grade: string
  dims: any
  skills: { have: any[]; miss: any[]; extra: string[] }
  summary: string
  recommendations: string[]
}

type ErrorCode = 'AUTH_EXPIRED' | 'NO_PROFILE' | 'NOT_FOUND' | 'NETWORK' | 'SERVER'

interface ErrorState { code: ErrorCode; message: string }

function formatTime(ts?: number) {
  if (!ts) return ''
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export default function Diagnosis() {
  const session = useMatchSession()
  const { setPage } = JSNav.use()
  const { refreshHistory } = useLearning()
  const resume = useRef<{ id: number; salary_min: number; salary_max: number } | null>(null)
  const inFlight = useRef<AbortController | null>(null)
  const [ready, setReady] = useState(false)
  const [job, setJob] = useState<any>(null)
  const [result, setResult] = useState<MatchResult | null>(null)
  const [resultAt, setResultAt] = useState<number | undefined>()
  const [analyzing, setAnalyzing] = useState(false)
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
    const fullResult = { job: jobData, result: matchResult, phases, timestamp, resume: resume.current }
    session.setItem('jt_diagnosis_result', JSON.stringify(fullResult))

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
  }, [refreshHistory, session])

  const runAnalyze = useCallback(async (jobData: any, skills: string[]) => {
    const token = localStorage.getItem('xingtu_token')
    if (!token) { setError({ code: 'AUTH_EXPIRED', message: '请先登录' }); return }
    inFlight.current?.abort()
    const request = new AbortController()
    inFlight.current = request
    const timer = window.setTimeout(() => request.abort(), 20000)
    setAnalyzing(true)
    setError(null)
    try {
      // Keep a resume analysis tied to the selected resume and pay expectations.
      const source = resume.current
      const url = source ? `/api/resume-center/${source.id}/analyze` : '/api/match/analyze'
      const body = source
        ? { job_id: jobData.id, salary_min: source.salary_min, salary_max: source.salary_max }
        : { job_id: jobData.id, skills, use_profile_skills: !skills.length }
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
          setError({ code: 'NO_PROFILE', message: '暂无技能数据。请先在个人主页填写技能，或上传简历后重试。' })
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
      const data = JSON.parse(session.getItem('jt_diagnosis_result') || 'null')
      const target = data?.job || JSON.parse(session.getItem('jt_diagnosis_job') || 'null')
      const skills = JSON.parse(session.getItem('jt_diagnosis_skills') || '[]')
      if (target?.id) {
        setJob(target)
        resume.current = Number.isSafeInteger(data?.resume?.id) && data.resume.id > 0 ? data.resume : null
        if (resume.current && data?.result?.dims && data.result.skills && data.timestamp > Date.now() - 86400000) {
          setResult(data.result)
          setResultAt(data.timestamp)
          if (data.fromPreview) persistResult(target, data.result)
        } else {
          void runAnalyze(target, Array.isArray(skills) ? skills : [])
        }
      }
    } catch { /* missing selection is handled below */ }
    setReady(true)
    return () => {
      inFlight.current?.abort()
      inFlight.current = null
    }
  }, [persistResult, runAnalyze, session])

  const handleGoToLearning = () => setPage('learning')

  const handleRediagnose = () => {
    if (!job) return
    // Keep the previous result available until a retry succeeds.
    const skillsRaw = session.getItem('jt_diagnosis_skills')
    let skills: string[] = []
    try { skills = skillsRaw ? JSON.parse(skillsRaw) : [] } catch { skills = [] }
    runAnalyze(job, skills)
  }

  if (!ready) return <div className="p-6 text-sm" role="status">正在读取岗位…</div>
  if (!job) return (
    <div className="max-w-[1400px] mx-auto px-6 py-12">
      <div className="rounded-2xl border p-8 text-center max-w-md mx-auto" style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}>
        <AlertCircle className="h-10 w-10 mx-auto mb-3" style={{ color: 'var(--color-outline)' }} />
        <p className="text-sm font-medium mb-4" style={{ color: 'var(--color-on-surface-variant)' }}>未选择岗位</p>
        <button onClick={() => setPage('match')} className="px-4 py-2 rounded-lg text-xs font-semibold text-[var(--color-on-primary)]" style={{ background: 'var(--color-primary)' }}>返回匹配</button>
      </div>
    </div>
  )

  if (error && !result) return (
    <div className="max-w-[1400px] mx-auto px-6 py-12">
      <div className="rounded-2xl border p-8 text-center max-w-md mx-auto" style={{ borderColor: 'rgba(220,38,38,0.2)', background: 'rgba(220,38,38,0.04)' }}>
        <AlertCircle className="h-10 w-10 mx-auto mb-3" style={{ color: 'var(--accent-red)' }} />
        <p className="text-sm font-medium mb-1" style={{ color: 'var(--accent-red)' }}>分析失败</p>
        <p className="text-xs mb-4" style={{ color: 'var(--color-on-surface-variant)' }}>{error.message}</p>
        <div className="flex gap-2 justify-center">
          {error.code !== 'AUTH_EXPIRED' && (
            <button disabled={analyzing} onClick={handleRediagnose}
              className="px-4 py-2 rounded-lg text-xs font-semibold text-[var(--color-on-primary)] flex items-center gap-1" style={{ background: 'var(--color-primary)' }}>
              <RefreshCw className="h-3.5 w-3.5" /> 重试
            </button>
          )}
          <button onClick={() => setPage('match')}
            className="px-4 py-2 rounded-lg text-xs font-semibold border" style={{ borderColor: 'var(--color-outline-variant)', color: 'var(--color-on-surface-variant)' }}>返回</button>
          {error.code === 'AUTH_EXPIRED' && (
            <button onClick={() => { localStorage.removeItem('xingtu_token'); localStorage.removeItem('xingtu_role'); window.location.href = '/login/jobseeker' }}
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
    <div className="max-w-[1400px] mx-auto px-4 sm:px-6 py-6 space-y-6 [overflow-wrap:anywhere]">
      <div className="flex items-center gap-4 flex-wrap">
        <button onClick={() => setPage('match')} className="flex items-center gap-1 text-sm font-medium" style={{ color: 'var(--color-on-surface-variant)' }}>
          <ArrowLeft className="h-4 w-4" /> 返回匹配
        </button>
        <h1 className="text-xl font-bold flex items-center gap-2" style={{ color: 'var(--color-on-surface)' }}>
          <Target className="h-5 w-5" style={{ color: 'var(--color-primary)' }} /> 诊断结果：{job.title}
        </h1>
        {resultAt && (
          <div className="ml-auto flex items-center gap-3">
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
          <MatchScorePanel result={result} />
          <GapAnalysisList result={result} onGoToLearning={handleGoToLearning} />

          {/* 学习路径概览 + 进入学习按钮 */}
          {phases.length > 0 && (
            <div className="rounded-2xl border p-6" style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}>
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h3 className="text-base font-bold" style={{ color: 'var(--color-on-surface)' }}>学习路径规划</h3>
                  <p className="text-sm mt-1" style={{ color: 'var(--color-on-surface-variant)' }}>
                    预计 {totalWeeks} 周完成，共 {phases.length} 个阶段
                  </p>
                </div>
                <button onClick={handleGoToLearning}
                  className="flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-semibold text-[var(--color-on-primary)] transition-opacity"
                  style={{ background: 'var(--color-primary)' }}>
                  <BookOpen className="h-4 w-4" /> 进入学习
                </button>
              </div>
              <LearningGantt phases={phases.map((p, i) => ({ phase: i + 1, title: p.title, duration: p.duration, skills: p.skills }))} />
              <div className="space-y-3">
                {phases.map((p, i) => (
                  <div key={p.phase} className="flex items-center gap-3 p-3 rounded-lg" style={{ background: 'var(--color-surface)' }}>
                    <div className="w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold text-white"
                      style={{ background: 'var(--color-primary)' }}>
                      {i + 1}
                    </div>
                    <div className="flex-1">
                      <p className="text-sm font-medium" style={{ color: 'var(--color-on-surface)' }}>{p.title}</p>
                      <p className="text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>
                        {p.skills.slice(0, 3).join('、')}{p.skills.length > 3 ? ` 等${p.skills.length}项` : ''} · {p.duration}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 快捷操作 */}
          <div className="flex gap-3">
            <button onClick={() => setPage('match')}
              className="flex-1 h-11 rounded-xl text-sm font-semibold border flex items-center justify-center gap-2"
              style={{ borderColor: 'var(--color-outline-variant)', color: 'var(--color-on-surface-variant)' }}>
              <Sparkles className="h-4 w-4" /> 匹配其他岗位
            </button>
            <button onClick={handleGoToLearning}
              className="flex-1 h-11 rounded-xl text-sm font-semibold text-[var(--color-on-primary)] flex items-center justify-center gap-2"
              style={{ background: 'var(--color-primary)' }}>
              <BookOpen className="h-4 w-4" /> 开始学习
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
