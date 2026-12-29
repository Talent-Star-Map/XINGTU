import { createContext, useContext, useState, useEffect, useCallback, useRef, useMemo, ReactNode } from 'react'
import { effectiveMarks, type ResolvedSkillCategory, resolveUserSkills, skillKey, type SkillMark, type UserSkillCategory } from './userSkills'

import { useMatchSession, type MatchSession } from './matchSession'

const getToken = () => localStorage.getItem('xingtu_token') || ''
const DIAGNOSIS_HISTORY_KEY = 'jt_diagnosis_history'

function readLocalDiagnoses(session: MatchSession): any[] {
  try {
    const list = JSON.parse(session.getItem(DIAGNOSIS_HISTORY_KEY) || '[]')
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

function diagnosisPayload(item: any) {
  const jobId = Number(item?.jobId ?? item?.job_id)
  if (!Number.isInteger(jobId) || jobId <= 0) return null
  const skills = item?.skills && typeof item.skills === 'object' ? item.skills : { have: [], miss: [], extra: [] }
  return {
    job_id: jobId,
    job_title: String(item.jobTitle || item.job_title || ''),
    job_company: String(item.jobCompany || item.job_company || ''),
    job_location: String(item.jobLocation || item.job_location || ''),
    job_salary: String(item.jobSalary || item.job_salary || ''),
    overall: Number(item.overall) || 0,
    grade: String(item.grade || ''),
    have_count: Number(item.haveCount ?? item.have_count ?? skills.have?.length ?? 0) || 0,
    miss_count: Number(item.missCount ?? item.miss_count ?? skills.miss?.length ?? 0) || 0,
    skills,
    phases: Array.isArray(item.phases) ? item.phases : [],
    recommendations: Array.isArray(item.recommendations) ? item.recommendations : [],
  }
}

// Pause when the owner changes. Re-read before committing so an intervening
// diagnosis cannot be overwritten by an earlier, slow response.
async function uploadLocalDiagnoses(token: string, session: MatchSession) {
  const sent = new Set<number>()
  for (const item of readLocalDiagnoses(session).reverse()) {
    if (!session.current() || getToken() !== token) return
    if (!Number.isSafeInteger(item?.id) || item.synced) continue
    const payload = diagnosisPayload(item)
    if (!payload) continue
    const controller = new AbortController()
    const timeout = window.setTimeout(() => controller.abort(), 12000)
    try {
      const response = await fetch('/api/learning/history', {
        method: 'POST', signal: controller.signal,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(payload),
      })
      if (!response.ok || !(await response.json()).success) break
      sent.add(item.id)
    } catch {
      break
    } finally { window.clearTimeout(timeout) }
  }
  if (sent.size && session.current()) {
    const pending = readLocalDiagnoses(session).filter(item => !sent.has(item?.id))
    if (pending.length) session.setItem(DIAGNOSIS_HISTORY_KEY, JSON.stringify(pending))
    else session.removeItem(DIAGNOSIS_HISTORY_KEY)
  }
}

export interface DiagnosisRecord {
  id: number; job_id: number; job_title: string; job_company: string
  job_location: string; job_salary: string; overall: number; grade: string
  have_count: number; miss_count: number; skills: any; phases: any[]; recommendations: string[]
  created_at: string
}

interface SkillSource {
  recentResumeId?: number
  skills?: string | string[]
  categories?: UserSkillCategory[]
  marks: SkillMark[]
}

interface Change { name: string; mastered: boolean }

interface LearningCtx {
  recentResumeId?: number
  masteredSkills: Set<string>
  skillCategories: ResolvedSkillCategory[]
  learningMarks: Map<string, SkillMark>
  skillsLoading: boolean
  skillsError: string
  refreshSkills: () => Promise<void>
  pendingMarks: Map<string, Change>
  failedMarks: Map<string, Change>
  setMastery: (skill: string, mastered: boolean) => Promise<void>
  historyCount: number | null
  historyError: string
  diagnosisHistory: DiagnosisRecord[]
  refreshHistory: () => Promise<void>
}

const Ctx = createContext<LearningCtx>({
  masteredSkills: new Set(),
  skillCategories: [], learningMarks: new Map(), skillsLoading: true, skillsError: '', refreshSkills: async () => {},
  pendingMarks: new Map(), failedMarks: new Map(), setMastery: async () => {},
  historyCount: null, historyError: '', diagnosisHistory: [],
  refreshHistory: async () => {},
})

export const useLearning = () => useContext(Ctx)

export function SkillSaveErrors() {
  const { failedMarks, setMastery } = useLearning()
  return <>{[...failedMarks].map(([key, { name, mastered }]) => (
    <p key={key} role="alert" className="text-sm [overflow-wrap:anywhere]">
      「{name}」的学习标记未能确认。
      <button className="ml-2 underline min-h-10" onClick={() => void setMastery(name, mastered)}>重试保存</button>
    </p>
  ))}</>
}

export function LearningProvider({ children, refreshKey }: { children: ReactNode; refreshKey?: string }) {
  const session = useMatchSession()
  const [historyCount, setHistoryCount] = useState<number | null>(null)
  const [historyError, setHistoryError] = useState('')
  const skillsController = useRef<AbortController | null>(null)
  const historyChain = useRef(Promise.resolve())
  const changes = useRef(new Map<string, Change>())
  const [pendingMarks, setPending] = useState(new Map<string, Change>())
  const [failedMarks, setFailed] = useState(new Map<string, Change>())
  const [source, setSource] = useState<SkillSource>({ marks: [] })
  const learningMarks = useMemo(() => effectiveMarks(source.marks), [source.marks])
  const skillCategories = useMemo(() => resolveUserSkills(source.skills,
    [{ section_type: 'skills', content: { categories: source.categories } }], learningMarks), [source, learningMarks])
  const masteredSkills = useMemo(() => new Set(skillCategories.flatMap(c => c.skills)), [skillCategories])
  const [skillsLoading, setSkillsLoading] = useState(true)
  const [skillsError, setSkillsError] = useState('')
  const skillsRequest = useRef(0)
  const hasLoadedSkills = useRef(false)
  const [diagnosisHistory, setDiagnosisHistory] = useState<DiagnosisRecord[]>([])

  // ─── 技能掌握 ───────────────────────────
  const fetchSkills = useCallback(async () => {
    const t = getToken()
    if (!session.current() || changes.current.size) return
    const request = ++skillsRequest.current
    skillsController.current?.abort()
    if (!t) {
      setSource({ marks: [] }); setSkillsLoading(false)
      return
    }
    const controller = new AbortController()
    skillsController.current = controller
    const timeout = window.setTimeout(() => controller.abort(), 15000)
    if (!hasLoadedSkills.current) setSkillsLoading(true)
    setSkillsError('')
    try {
      const response = await fetch('/api/learning/skills?with_profile=true', { signal: controller.signal })
      const { success, data, profile } = await response.json()
      if (!response.ok || !success || !profile || !Array.isArray(data)) throw new Error()
      if (request !== skillsRequest.current || !session.current()) return
      hasLoadedSkills.current = true
      // A timed-out write may have committed. Reconcile only matching global choices.
      setFailed(prev => {
        if (!prev.size) return prev
        const confirmed = effectiveMarks(data)
        const next = new Map(prev)
        for (const [key, intent] of prev) {
          const mark = confirmed.get(key)
          if (mark && mark.job_id == null && !!mark.mastered === intent.mastered) next.delete(key)
        }
        return next
      })
      setSource({ skills: profile.skills, categories: profile.categories, marks: data,
        recentResumeId: Number.isSafeInteger(profile.recent_resume_id) && profile.recent_resume_id > 0
          ? profile.recent_resume_id : undefined })
    } catch {
      if (request === skillsRequest.current) setSkillsError('技能数据加载失败，请稍后重试')
    } finally {
      window.clearTimeout(timeout)
      if (request === skillsRequest.current) {
        skillsController.current = null
        setSkillsLoading(false)
      }
    }
  }, [session])

  // Only the learning controls preview a pending change. Other screens use
  // confirmed skills, so a transient tap cannot silently change a search.
  const setMastery = useCallback(async (name: string, mastered: boolean) => {
    if (!session.current() || !hasLoadedSkills.current) return
    const key = skillKey(name)
    const queue = changes.current
    const busy = queue.has(key)
    queue.set(key, { name, mastered })
    setPending(new Map(queue))
    setFailed(prev => {
      if (!prev.has(key)) return prev
      const next = new Map(prev)
      next.delete(key)
      return next
    })
    if (busy) return
    ++skillsRequest.current
    skillsController.current?.abort()
    skillsController.current = null
    // Serialize each skill independently. Repeated changes coalesce to the
    // most recent intent even if the first response was lost.
    while (queue.has(key) && session.current()) {
      const intent = queue.get(key)!
      const controller = new AbortController()
      const timer = window.setTimeout(() => controller.abort(), 10000)
      try {
        const response = await fetch('/api/learning/skills', {
          method: 'POST', signal: controller.signal, headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ skill_name: intent.name, job_id: null, mastered: intent.mastered }),
        })
        const { success, data } = await response.json()
        if (!response.ok || !success || !data?.skill_name || data.mastered !== intent.mastered) throw new Error()
        if (!session.current()) return
        setSource(prev => ({ ...prev, marks: [data, ...prev.marks.filter(mark =>
          mark.job_id != null || skillKey(mark.skill_name) !== skillKey(data.skill_name))] }))
      } catch {
        if (!session.current()) return
        if (queue.get(key)?.mastered === intent.mastered) setFailed(prev => new Map(prev).set(key, intent))
      } finally { window.clearTimeout(timer) }
      if (queue.get(key)?.mastered === intent.mastered) queue.delete(key)
    }
    if (session.current()) setPending(new Map(queue))
  }, [session])

  // ─── 诊断历史 ───────────────────────────
  const refreshHistory = useCallback(async () => {
    const t = getToken()
    if (!t) return
    const run = historyChain.current.then(async () => {
      if (getToken() !== t) return
      await uploadLocalDiagnoses(t, session)
      if (t !== getToken()) return
      const controller = new AbortController()
      const timeout = window.setTimeout(() => controller.abort(), 12000)
      try {
        const r = await fetch('/api/learning/history?limit=20', { signal: controller.signal })
        const d = await r.json()
        if (!r.ok || !d.success || !Array.isArray(d.data)) throw new Error()
        if (t !== getToken()) return
        setDiagnosisHistory(d.data)
        setHistoryCount(d.total ?? d.data.length)
        setHistoryError(readLocalDiagnoses(session).length ? '有诊断记录还未同步，已保留在此设备。' : '')
      } finally { window.clearTimeout(timeout) }
    }).catch(() => { if (getToken() === t) setHistoryError('诊断记录暂时无法加载') })
    historyChain.current = run
    await run
  }, [session])

  // Load only what the active screen consumes. Within this group, mutations
  // explicitly update skills and history, so a navigation does not repeat them.
  const needsSkills = !refreshKey || ['dashboard', 'profile-home', 'my-skill-graph', 'match', 'learning'].includes(refreshKey)
  const needsHistory = !refreshKey || ['dashboard', 'my-skill-graph', 'learning'].includes(refreshKey)
  useEffect(() => { if (needsSkills) void fetchSkills() }, [fetchSkills, needsSkills])
  useEffect(() => { if (needsHistory) void refreshHistory() }, [refreshHistory, needsHistory])
  useEffect(() => () => {
    ++skillsRequest.current
    skillsController.current?.abort()
  }, [])
  useEffect(() => {
    if (!needsSkills && !needsHistory) return
    let timer = 0
    const refresh = () => {
      window.clearTimeout(timer)
      if (document.hidden) return
      timer = window.setTimeout(() => {
        if (needsSkills && !skillsController.current) void fetchSkills()
        if (needsHistory) void refreshHistory()
      }, 100)
    }
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [needsHistory, needsSkills, fetchSkills, refreshHistory])

  return (
    <Ctx.Provider value={{
      masteredSkills, pendingMarks, failedMarks, setMastery,
      recentResumeId: source.recentResumeId, skillCategories, learningMarks, skillsLoading, skillsError, refreshSkills: fetchSkills,
      diagnosisHistory, historyCount, historyError, refreshHistory,
    }}>
      {children}
    </Ctx.Provider>
  )
}
