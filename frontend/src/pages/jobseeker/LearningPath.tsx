import { useMatchSession, type MatchSession } from '../../lib/matchSession'
import { useEffect, useMemo, useRef, useState } from 'react'
import { BookOpen, Check, CheckCircle, Plus, ArrowRight, Compass, Rocket, Brain, Zap, Target, RotateCcw, ExternalLink } from 'lucide-react'
import LearningChat from '../../components/match/LearningChat'
import { skillKey } from '../../lib/userSkills'
import { JSNav } from '../../lib/NavContext'
import { SkillSaveErrors, useLearning } from '../../lib/LearningContext'
import { groupMissingSkills, activePhases, estimateWeeks, PHASE_TITLES, targetFromHistory } from '../../lib/learningPhases'

interface Phase { phase: string; title: string; duration: string; icon: any; skills: string[]; color: string; tip: string }
interface DiagnosisResult { overall: number; grade: string; phases: any[]; recommendations: string[]; skills: { have: any[]; miss: any[]; extra: string[] } }
interface Job { id: number; title: string; company: string; salary: string; location: string; skills: string[] }

interface Resource { name: string; type: string; url: string }
const fallbackColors = ['var(--color-primary)', 'var(--accent-purple)', 'var(--accent-green)']

/** 从诊断结果构建学习阶段（兼容 Diagnosis.tsx 和 LearningPath.tsx 两种数据格式） */
function buildPhases(diagnosis: DiagnosisResult | null): Phase[] {
  if (!diagnosis) return []
  // 已有 phases 且非空
  if (diagnosis.phases?.length) {
    const iconPool = [Rocket, Brain, Zap, Compass]
    return diagnosis.phases.map((p: any, i: number) => ({
      phase: `第${['一', '二', '三', '四'][i]}阶段`,
      title: p.title,
      duration: p.duration,
      icon: iconPool[i % iconPool.length],
      skills: p.skills || [],
      color: fallbackColors[i % fallbackColors.length],
      tip: p.goals?.[0] || `掌握 ${p.skills?.slice(0, 2).join('、')} 的核心用法`,
    }))
  }
  // 从 skills.miss 构建（分组与周期算法与诊断页共用 lib/learningPhases，避免两处算出不同结果）
  const groups = groupMissingSkills(diagnosis.skills?.miss)
  const iconPool = [Rocket, Zap, Compass]
  const phases: Phase[] = []
  activePhases(groups).forEach((p, i) => {
    phases.push({
      phase: `第${['一', '二', '三'][i]}阶段`,
      title: PHASE_TITLES[p],
      duration: `${estimateWeeks(p, groups[p].length)} 周`,
      icon: iconPool[i % iconPool.length],
      skills: groups[p],
      color: fallbackColors[i % fallbackColors.length],
      tip: `掌握 ${groups[p].slice(0, 2).join('、')} 的核心用法`,
    })
  })
  return phases
}

function selectedTarget(session: MatchSession): { job: Job; result: DiagnosisResult } | null {
  try {
    // Opening an older learning plan must leave the full diagnosis intact for Back.
    const report = JSON.parse(session.getItem('jt_diagnosis_result') || 'null')
    const target = JSON.parse(session.getItem('jt_learning_target') || 'null')
    const value = target?.openedAt >= (report?.timestamp || 0) ? target : report
    const opened = value?.openedAt || value?.timestamp || 0
    if (value?.job?.id && value?.result && Date.now() - opened < 86400000) {
      return { job: value.job, result: { ...value.result, phases: value.phases || value.result.phases } }
    }
  } catch { /* Fall back to the signed-in user's last diagnosis. */ }
  return null
}

function StudyLinks({ skills }: { skills: string[] }) {
  const [retry, setRetry] = useState(0)
  const [loaded, setLoaded] = useState<Resource[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const [filter, setFilter] = useState('')
  useEffect(() => {
    let active = true
    const op = new AbortController()
    const timer = window.setTimeout(() => op.abort(), 12000)
    setFailed(false)
    void (async () => {
      try {
        const r = await fetch('/api/chat/resources', {
          method: 'POST', signal: op.signal, headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ skills }),
        })
        const d = await r.json()
        if (!r.ok || !Array.isArray(d.resources)) throw new Error()
        if (active) setLoaded(d.resources.filter((item: Resource) => item?.name && /^https?:\/\//i.test(item.url)))
      } catch {
        if (active) setFailed(true)
      } finally { window.clearTimeout(timer) }
    })()
    return () => { active = false; op.abort(); window.clearTimeout(timer) }
  }, [skills, retry])

  const types = Array.from(new Set(loaded?.map(r => r.type).filter(Boolean)))
  const shown = loaded?.filter(r => !filter || r.type === filter)
  return <div className="min-h-24 mt-5">
    <h3 className="text-sm font-semibold mb-3">{skills.length === 1 ? skills[0] : '本阶段'} · 学习资源</h3>
    {failed ? <p role="alert" className="text-sm">暂时无法加载资源。<button className="underline" onClick={() => setRetry(n => n + 1)}>重试</button></p>
      : !shown ? <p role="status" className="text-sm">正在查找学习资源…</p>
      : !shown.length ? <p className="text-sm">暂无相关资源，可以先向小星提问。</p>
      : <>
        {types.length > 1 && <div className="flex flex-wrap mb-2 gap-1">
          {['', ...types].map(type => <button key={type} aria-pressed={filter === type}
            onClick={() => { setFilter(type === filter ? '' : type); setShowAll(false) }}
            className="text-sm px-3 min-h-9 rounded-lg aria-pressed:font-semibold aria-pressed:bg-[var(--color-primary-fixed)]">
            {type || '全部'}
          </button>)}
        </div>}
        {shown.slice(0, showAll ? shown.length : 6).map(r => (
          <a key={r.url} href={r.url} target="_blank" rel="noopener noreferrer"
            className="flex gap-2 items-center min-h-11 rounded-lg mb-1 px-3 py-2 text-sm hover:underline"
            style={{ background: 'var(--color-surface)' }}>
            <span className="shrink-0 text-xs" style={{ color: 'var(--color-primary)' }}>{r.type === '搜索' ? '外部搜索' : r.type}</span>
            <span className="flex-1">{r.name}</span>
            <ExternalLink aria-label="新窗口打开" className="size-4 shrink-0" />
          </a>
        ))}
        {shown.length > 6 && <button className="text-sm min-h-10 underline" aria-expanded={showAll}
          onClick={() => setShowAll(v => !v)}>{showAll ? '收起' : `展开其余 ${shown.length - 6} 项`}</button>}
      </>}
  </div>
}

export default function LearningPath() {
  const session = useMatchSession()
  const { setPage } = JSNav.use()
  const { masteredSkills, pendingMarks, setMastery, skillsError, skillsLoading, refreshSkills,
    diagnosisHistory, historyCount, historyError, refreshHistory } = useLearning()
  // A background refresh must not change a goal in progress.
  const [saved] = useState(() => selectedTarget(session))
  const chosen = useRef(saved || targetFromHistory(diagnosisHistory[0]))
  const target = chosen.current || targetFromHistory(diagnosisHistory[0])
  useEffect(() => { if (target) chosen.current = target }, [target])
  const targetJob = target?.job
  const diagnosis = target?.result || null
  const phases = useMemo(() => buildPhases(diagnosis), [diagnosis])
  const [step, setStep] = useState(0)
  const [topic, setTopic] = useState('')
  const current = phases[step]
  const resources = useMemo(() => topic ? [topic] : current?.skills || [], [topic, current])
  function changeStep(i: number) {
    if (i !== step) { setStep(i); setTopic('') }
  }
  const known = new Set([...masteredSkills].map(skillKey))
  const isKnown = (s: string) => pendingMarks.get(skillKey(s))?.mastered ?? known.has(skillKey(s))
  const count = current?.skills.filter(isKnown).length || 0
  const remaining = phases.flatMap(phase => phase.skills).filter(name => !isKnown(name))

  const panelStyle = { borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }
  const mutedStyle = { color: 'var(--color-on-surface-variant)' }
  const heading = <header className="flex flex-wrap items-end justify-between gap-4">
    <div>
      <h1 className="text-2xl font-bold tracking-tight">学习中心</h1>
    </div>
    {targetJob && <button onClick={() => setPage('match')} className="inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-sm"
      style={{ borderColor: 'var(--color-outline-variant)', color: 'var(--color-primary)' }}><RotateCcw className="size-4" />更换目标岗位</button>}
  </header>

  if (!targetJob && historyCount === null) return <div className="max-w-6xl mx-auto p-6" role="status">
    {historyError ? <>{historyError} <button className="underline" onClick={() => void refreshHistory()}>重新加载</button></> : '正在读取学习目标…'}
  </div>
  if (!targetJob || !diagnosis) {
    return <div className="learning-center max-w-6xl mx-auto px-4 sm:px-6 py-8 sm:py-10 space-y-7">
      {heading}
      <section className="grid overflow-hidden rounded-3xl border lg:grid-cols-[1.15fr_0.85fr]" style={panelStyle}>
        <div className="p-7 sm:p-10 lg:p-12">
          <span className="inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-medium" style={{ color: 'var(--color-primary)', background: 'var(--color-primary-fixed)' }}><Compass className="h-3.5 w-3.5" />从一个目标开始</span>
          <h2 className="mt-6 text-3xl sm:text-4xl font-bold leading-[1.35] tracking-tight">你的下一步，<br />值得一条清晰的路径。</h2>
          <p className="mt-4 max-w-md text-sm leading-7" style={mutedStyle}>选择感兴趣的岗位，完成能力诊断。我们会结合岗位要求与已填写的技能，为你整理学习重点、阶段计划和相关资源。</p>
          <button onClick={() => setPage('match')} className="mt-7 inline-flex items-center gap-3 rounded-xl px-5 py-3.5 text-sm font-semibold transition hover:opacity-90 focus-visible:outline-offset-4" style={{ background: 'var(--color-primary)', color: 'var(--color-on-primary)' }}>选择目标岗位<ArrowRight className="h-4 w-4" /></button>
          <p className="mt-3 text-xs" style={mutedStyle}>完成岗位诊断后，在这里开启你的学习计划。</p>
        </div>
        <div className="relative flex min-h-72 items-center justify-center overflow-hidden p-8" style={{ background: 'linear-gradient(145deg, #eeecff, #f5f6ff 55%, #e8f2ff)' }} aria-hidden="true">
          <div className="absolute h-64 w-64 rounded-full border border-white bg-white/40" />
          <div className="absolute h-80 w-80 rounded-full border border-white/80" />
          <div className="relative w-64 -rotate-3 rounded-2xl border border-white bg-white/90 p-5 shadow-[0_16px_55px_-20px_rgba(69,61,120,0.25)]">
            <div className="flex items-center justify-between"><span className="text-[10px] tracking-widest font-semibold text-violet-500">LEARNING ROADMAP</span><Compass className="h-4 w-4 text-violet-400" /></div>
            <div className="mt-5 space-y-4">{[{ icon: Target, text: '找到目标', detail: '明确想去的方向' }, { icon: BookOpen, text: '补齐技能', detail: '让学习更有针对性' }, { icon: Rocket, text: '实践与成长', detail: '把知识变成自己的能力' }].map((item, index) => <div key={item.text} className="flex items-center gap-3"><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-violet-50 text-violet-500"><item.icon className="h-4 w-4" /></span><div><p className="text-xs font-semibold text-slate-700">{item.text}</p><p className="mt-0.5 text-[10px] text-slate-400">{item.detail}</p></div><span className="ml-auto text-xs text-violet-200">0{index + 1}</span></div>)}</div>
            <div className="mt-5 h-1 rounded-full bg-violet-50"><div className="h-full w-1/3 rounded-full bg-violet-300" /></div>
          </div>
        </div>
      </section>
      <section aria-label="学习流程" className="grid gap-4 md:grid-cols-3">
        {[{ icon: Target, title: '选择目标岗位', text: '从真实岗位出发，明确职责和技能要求。' }, { icon: Brain, title: '了解能力差距', text: '结合你的资料，梳理需要优先提升的技能。' }, { icon: BookOpen, title: '按计划逐步学习', text: '查看阶段任务与资源，记录自己的掌握情况。' }].map((item, index) => <div key={item.title} className="rounded-2xl border p-5" style={panelStyle}><div className="flex items-center justify-between"><item.icon className="h-5 w-5" style={{ color: 'var(--color-primary)' }} /><span className="text-xs font-medium opacity-40">0{index + 1}</span></div><h3 className="mt-4 text-sm font-semibold">{item.title}</h3><p className="mt-2 text-xs leading-6" style={mutedStyle}>{item.text}</p></div>)}
      </section>
    </div>
  }

  return (
    <div className="learning-center max-w-6xl mx-auto px-4 sm:px-6 py-8 sm:py-10 space-y-6">
      {heading}
      <section className="rounded-2xl border p-5 sm:p-6 [overflow-wrap:anywhere]" style={panelStyle}>
        <p className="text-xs mb-1" style={mutedStyle}>{saved ? '当前学习目标' : '从最近一次诊断继续'}</p>
        <h2 className="text-xl font-bold">{targetJob.title}</h2>
        <p className="mt-1 text-sm" style={mutedStyle}>{targetJob.company}</p>
      </section>
      {skillsError && <p role="alert">{skillsError} <button className="underline" onClick={() => void refreshSkills()}>重新加载</button></p>}
      <SkillSaveErrors />
      {!phases.length && <section className="rounded-2xl border p-6" style={panelStyle}><CheckCircle className="h-6 w-6 mb-3 text-emerald-500" /><h2 className="font-semibold">当前没有待补齐的学习阶段</h2><p className="mt-2 text-sm leading-6" style={mutedStyle}>可继续向小星提问，安排项目实践，或更换岗位重新诊断。技能记录反映自评情况，实际能力仍需通过实践验证。</p></section>}
      {phases.length > 1 && <section aria-label="选择学习阶段" className="rounded-2xl border p-4 sm:p-5" style={panelStyle}>
        <div className="mb-4 flex items-center justify-between gap-3"><h2 className="text-sm font-semibold">你的学习路径</h2><span className="text-xs" style={mutedStyle}>选择阶段，专注当前任务</span></div>
        <div className={`grid gap-3 ${phases.length > 2 ? 'sm:grid-cols-2 lg:grid-cols-3' : 'sm:grid-cols-2'}`}>
          {phases.map((phase, index) => {
            const selected = index === step
            return <button key={phase.phase} onClick={() => changeStep(index)} aria-pressed={selected} className="group flex items-center gap-3 rounded-xl border p-4 text-left transition-colors hover:border-blue-300 focus-visible:outline-offset-4" style={{ borderColor: selected ? 'var(--color-primary)' : 'var(--color-outline-variant)', background: selected ? 'var(--color-primary-fixed)' : 'var(--color-surface-container-lowest)' }}>
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-sm font-semibold" style={{ background: selected ? 'var(--color-primary)' : 'var(--color-surface-container)', color: selected ? 'var(--color-on-primary)' : 'var(--color-on-surface-variant)' }}>{String(index + 1).padStart(2, '0')}</span>
              <span className="min-w-0 flex-1"><span className="block text-sm font-semibold">{phase.title}</span><span className="mt-1 block text-xs" style={mutedStyle}>{phase.duration} · {phase.skills.length} 项技能</span></span>
              <span className="size-2 shrink-0 rounded-full transition-opacity" style={{ background: 'var(--color-primary)', opacity: selected ? 1 : 0 }} />
            </button>
          })}
        </div>
      </section>}

      <div className="grid grid-cols-12 gap-5 [overflow-wrap:anywhere]">
        {current && <section className="col-span-12 lg:col-span-7 min-w-0 rounded-2xl border p-5 sm:p-6 self-start" style={panelStyle}>
          <div key={step} className="xt-pop">
            <div className="flex gap-3 mb-5 items-center">
              <current.icon className="size-6 shrink-0" style={{ color: current.color }} />
              <div>
                <h2 className="font-semibold">{current.phase} · {current.title}</h2>
                <p className="text-sm mt-1" style={mutedStyle}>预计 {current.duration} · {current.tip}</p>
              </div>
            </div>
            <div className="flex gap-3 items-center justify-between text-sm">
              <h3 className="font-semibold">学习目标</h3>
              <span role="status" className="tabular-nums" style={mutedStyle}>
                {skillsLoading ? '正在读取进度…' : skillsError ? '进度待确认' :
                  `${pendingMarks.size ? '保存中 · ' : ''}${count}/${current.skills.length} 已掌握`}
              </span>
            </div>
            <div className="my-3 h-2 rounded-full overflow-hidden" role="progressbar" aria-label="阶段掌握进度"
              aria-valuemax={current.skills.length} aria-valuenow={skillsError || skillsLoading ? undefined : count}
              style={{ background: 'var(--color-surface-container-high)' }}>
              <div className="xt-measure h-full rounded-full" style={{ background: current.color,
                transform: `scaleX(${count / (current.skills.length || 1)})` }} />
            </div>
            <p className="text-xs mb-3" style={mutedStyle}>点技能筛选资源，点加号标记已掌握。再次点击可撤销，个人技能会同步更新。</p>
            <div className="flex flex-wrap gap-2">
              {current.skills.map(name => {
                const mastered = isKnown(name)
                return <div key={name} className="max-w-full flex items-center border rounded-xl" style={{ borderColor: 'var(--color-outline-variant)' }}>
                  <button onClick={() => setTopic(prev => prev === name ? '' : name)} aria-pressed={topic === name}
                    className="flex items-center gap-1 px-3 min-h-11 rounded-l-xl text-sm text-left aria-pressed:bg-[var(--color-primary-fixed)]">
                    <BookOpen className="size-4 shrink-0" />{name}
                  </button>
                  <button aria-label={`掌握 ${name}`} aria-pressed={mastered} disabled={skillsLoading || !!skillsError}
                    onClick={() => void setMastery(name, !mastered)} title={mastered ? '撤销掌握' : '标记已掌握'}
                    className="size-11 shrink-0 rounded-r-xl grid place-items-center disabled:opacity-50"
                    style={{ background: mastered ? 'var(--color-primary)' : 'var(--color-surface-container)',
                      color: mastered ? 'var(--color-on-primary)' : 'var(--color-on-surface-variant)' }}>
                    {mastered ? <Check className="xt-check-icon size-4" /> : <Plus className="size-4" />}
                  </button>
                </div>
              })}
            </div>
            {resources.length > 0 && <StudyLinks key={topic} skills={resources} />}
          </div>
        </section>}
        <div className={current ? 'col-span-12 lg:col-span-5 min-w-0' : 'col-span-12 min-w-0'}>
          <LearningChat key={targetJob.id} jobId={targetJob.id} title={targetJob.title}
            phases={phases.map(p => p.title)} remaining={remaining} />
        </div>
      </div>
    </div>
  )
}
