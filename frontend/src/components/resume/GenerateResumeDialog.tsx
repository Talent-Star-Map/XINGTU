import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { Check, ChevronDown, FileText, Loader2, Plus, Sparkles, X } from 'lucide-react'
import type { EditorResume } from './editor/types'
import './compose.css'

interface Template { id: number; name: string; template_key: string }

export interface GenerateContext {
  fullName: string; school: string; degree: string; targetPosition: string
  years: number | null; skills: string[]; hasBio: boolean; hasMaterial: boolean
  workCount: number; educationCount: number; projectCount: number; projectNames: string[]
  sourceResume: { id: number | null; title: string }
}

interface Props {
  templates: Template[]
  templateName: (key: string) => string
  initialJob?: string
  profileOnly?: boolean
  onClose: () => void
  onImport: () => void
  onProfile: () => void
  onGenerated: (resume: EditorResume & { id: number }, notice: string, background: boolean) => void
}

const split = (s: string) => s.split(/[,，、;；\n]/).map(v => v.trim()).filter(Boolean)
const distinct = (skills: string[]) => [...new Set(skills)]

export default function GenerateResumeDialog({
  templates, templateName, initialJob = '', profileOnly, onClose, onImport, onProfile, onGenerated,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [ctx, setCtx] = useState<GenerateContext | null>(null)
  const [attempt, reload] = useState(0)
  const [job, setJob] = useState(initialJob)
  const [years, setYears] = useState('')
  const [industry, setIndustry] = useState('')
  const [intro, setIntro] = useState('')
  const [template, setTemplate] = useState('classic')
  const [skills, setSkills] = useState<string[]>([])
  const [unselected, exclude] = useState<string[]>([])
  const [newSkill, typeSkill] = useState('')
  const [polish, setPolish] = useState(!profileOnly)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const [error, fail] = useState('')
  const [stale, setStale] = useState(false)
  const collapsed = useRef(false)
  const [hidden, hide] = useState(false)
  const [slow, setSlow] = useState(false)

  useLayoutEffect(() => {
    const element = dialog.current!
    if (!hidden) element.showModal()
    return () => element.close()
  }, [hidden])

  useEffect(() => {
    const controller = new AbortController()
    fail('')
    async function prefill() {
      try {
        const r = await fetch('/api/resume-center/generate-context', { signal: controller.signal })
        const d = await r.json()
        if (controller.signal.aborted) return
        if (!r.ok || !d.success) throw Error()
        const c: GenerateContext = d.data
        setJob(prev => prev || initialJob || c.targetPosition || '')
        setYears(c.years == null ? '' : String(c.years))
        setSkills(distinct(c.skills))
        setStale(false)
        setCtx(c)
      } catch {
        if (!controller.signal.aborted) fail('暂时读不到你的资料，请检查网络后重试。')
      }
    }
    void prefill()
    return () => controller.abort()
  }, [attempt, initialJob])

  useEffect(() => {
    if (!busy) return
    const timer = setTimeout(() => setSlow(true), 5000)
    return () => clearTimeout(timer)
  }, [busy])

  function dismiss() {
    if (!pending.current) return onClose()
    collapsed.current = true
    hide(true)
  }

  function addSkill() {
    const added = split(newSkill)
    setSkills(prev => distinct([...prev, ...added]))
    exclude(prev => prev.filter(s => !added.includes(s)))
    typeSkill('')
  }

  const chosen = distinct([...skills.filter(s => !unselected.includes(s)), ...split(newSkill)])
  const material = chosen.length || ctx?.workCount || ctx?.projectCount || ctx?.educationCount || ctx?.hasBio || intro.trim()
  const ready = !!ctx && !stale && !!job.trim() && !!material
  const source = ctx && [
    ctx.fullName, [ctx.school, ctx.degree].filter(Boolean).join(' · '),
    ctx.workCount ? ctx.workCount + ' 段工作经历' : '',
    ctx.projectCount ? ctx.projectCount + ' 个项目' : '',
    ctx.hasBio ? '个人简介' : '',
  ].filter(Boolean).join('　')

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!ctx || !ready || pending.current) return
    pending.current = true
    setBusy(true)
    setSlow(false)
    fail('')
    const actor = localStorage.getItem('xingtu_token')
    try {
      const r = await fetch('/api/resume-center/generate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source_resume_id: ctx.sourceResume?.id || 0, job_title: job.trim(), selected_skills: chosen, introduction: intro.trim(),
          years_of_experience: years === '' ? null : Number(years), include_years: years !== '',
          industry: polish ? industry.trim() : '', language: 'zh', template_key: template, polish,
        }),
      })
      const d = await r.json()
      if (!dialog.current || actor !== localStorage.getItem('xingtu_token')) return
      if (!r.ok || !d.success) {
        setStale(d.error?.code === 'SOURCE_CHANGED')
        fail(d.error?.message || '未能生成，请稍后再试。')
        return
      }
      const result = d.polished ? '已用 AI 润色，请核对个人职责和成果。'
        : polish ? '本次没有采用 AI 改写，已按资料原文起草。' : '已按资料原文起草，未调用 AI。'
      onGenerated(d.data, result + (ctx?.fullName ? '' : '请补上姓名。'), collapsed.current)
    } catch {
      fail('连接中断。请先查看简历列表，避免重复生成。')
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  return <>
    {hidden && <button className="compose-reopen" onClick={() => { collapsed.current = false; hide(false) }}>
      {busy ? '正在制作简历' : '查看生成提示'} · 展开
    </button>}
    <dialog ref={dialog} className="resume-compose" aria-labelledby="compose-title"
      onCancel={e => { e.preventDefault(); dismiss() }}>
      <form onSubmit={submit}>
        <header>
          <h2 id="compose-title">{profileOnly ? '用已有资料起草简历' : 'AI 生成简历'}</h2>
          <button type="button" aria-label={busy ? '收起' : '关闭'} onClick={dismiss}><X size={19}/></button>
        </header>
        <div className="compose-body">
          {!ctx ? error
            ? <div role="alert">{error} <button type="button" className="compose-link" onClick={() => reload(v => v + 1)}>重新读取</button></div>
            : <p role="status">正在读取你的资料…</p>
          : <fieldset disabled={busy}>
            <label className="compose-label" htmlFor="compose-job">目标岗位</label>
            <input autoComplete="off" id="compose-job" value={job} onChange={e => setJob(e.target.value)}
              placeholder="例如 Python 后端开发实习生" maxLength={120} required/>
            <label className="compose-polish">
              <input type="checkbox" aria-labelledby="compose-polish-title" aria-describedby="compose-polish-detail"
                checked={polish} onChange={e => setPolish(e.target.checked)}/>
              <span>
                <strong id="compose-polish-title">用 AI 优化措辞</strong>
                <small id="compose-polish-detail">开启后会将目标岗位、技能和经历等资料发送给模型服务。</small>
              </span>
            </label>
            <div className="compose-source">
              <FileText size={18} aria-hidden="true"/>
              <div>
                <b>{ctx.sourceResume.id ? '个人资料与「' + ctx.sourceResume.title + '」' : '个人资料'}</b>
                {source && <p>{source}</p>}
                {!!ctx.projectNames?.length && <p>{ctx.projectNames.join('、')}{ctx.projectCount > ctx.projectNames.length ? '等' : ''}</p>}
                {!ctx.hasMaterial && <p>可以直接写下做过的事，或导入旧简历。</p>}
                <div className="compose-links">
                  <button type="button" onClick={onImport}>导入旧简历</button>
                  <button type="button" onClick={onProfile}>完善个人资料</button>
                </div>
              </div>
            </div>
            <div className="compose-label">技能栏 <span>已选 {chosen.length} 项</span></div>
            <div className="compose-skills">
              {skills.map(s => <button key={s} type="button" aria-pressed={!unselected.includes(s)}
                onClick={() => exclude(prev => prev.includes(s) ? prev.filter(v => v !== s) : [...prev, s])}>
                {unselected.includes(s) ? <Plus size={14}/> : <Check size={14}/>}{s}
              </button>)}
            </div>
            <div className="compose-add">
              <input value={newSkill} aria-label="添加技能" placeholder="添加技能，多个用逗号分开" maxLength={300}
                onChange={e => typeSkill(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); addSkill() } }}/>
              <button type="button" disabled={!newSkill.trim()} onClick={addSkill}>添加</button>
            </div>
            <details open={!ctx.projectCount && !ctx.workCount && !ctx.hasBio || undefined}>
              <summary>补充经历、工作年限与模板<ChevronDown size={16}/></summary>
              <label>补充到本份简历的个人简介
                <textarea rows={3} maxLength={1500} value={intro} onChange={e => setIntro(e.target.value)}
                  placeholder="例如，在校内项目中负责报名表单和重复提交校验。"/>
              </label>
              <div className="compose-options">
                <label>累计工作年限
                  <input type="number" min={0} max={80} step={1} value={years} placeholder="可留空" onChange={e => setYears(e.target.value)}/>
                </label>
                <label>简历模板
                  <select value={template} onChange={e => setTemplate(e.target.value)}>
                    {!templates.some(t => t.template_key === 'classic') && <option value="classic">经典</option>}
                    {templates.map(t => <option key={t.id} value={t.template_key}>{templateName(t.template_key)}</option>)}
                  </select>
                </label>
              </div>
              {polish && <label>意向行业<input value={industry} maxLength={80} placeholder="选填" onChange={e => setIndustry(e.target.value)}/></label>}
            </details>
          </fieldset>}
        </div>
        {ctx && <footer>
          {error && <p role="alert">{error} {stale && <button type="button" className="compose-link" onClick={() => { setCtx(null); reload(v => v + 1) }}>刷新资料</button>}</p>}
          <div>
            <p role="status">{busy ? slow ? '还在整理，可以先收起。' : polish ? '正在润色并核对原文…' : '正在整理资料…'
              : !job.trim() ? '请填写目标岗位' : !material ? '请补充经历或技能' : polish ? 'AI 润色 · 另存新版' : '直接起草 · 另存新版'}</p>
            <button type="submit" disabled={!ready || busy}>
              {busy ? <Loader2 size={17} className="animate-spin"/> : polish ? <Sparkles size={17}/> : <FileText size={17}/>}
              {busy ? '制作中' : polish ? '生成简历' : '生成草稿'}
            </button>
          </div>
        </footer>}
      </form>
    </dialog>
  </>
}
