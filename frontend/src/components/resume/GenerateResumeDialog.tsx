import { isCompositionKey } from '../../lib/textInput'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { Check, ChevronDown, FileText, Loader2, Plus, Sparkles, X } from 'lucide-react'
import type { EditorResume } from './editor/types'
import { JSNav, type ResumeTarget } from '../../lib/NavContext'
import { skillKey, splitSkillLabels } from '../../lib/userSkills'
import ActionDialog from '../ActionDialog'
import './compose.css'

interface Template { id: number; name: string; template_key: string }

export interface GenerateContext {
  sourceRevision?: string
  fullName: string; school: string; degree: string; targetPosition: string
  years: number | null; skills: string[]; hasBio: boolean; hasMaterial: boolean
  workCount: number; educationCount: number; projectCount: number; projectNames: string[]
  sourceResume: { id: number | null; title: string }
}

interface Props {
  templates: Template[]
  templateName: (key: string) => string
  initialJob?: string
  target?: ResumeTarget
  profileOnly?: boolean
  onClose: () => void
  onImport: () => void
  onProfile: () => void
  onGenerated: (resume: EditorResume & { id: number }, notice: string, background: boolean) => void
}


const distinct = (skills:string[]) => Array.from(new Map(skills.map(s=>[skillKey(s),s])).values())

export default function GenerateResumeDialog({
  templates, templateName, initialJob = '', target, profileOnly, onClose, onImport, onProfile, onGenerated,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [ctx, setCtx] = useState<GenerateContext | null>(null)
  const [attempt, reload] = useState(0)
  const [job, setJob] = useState(initialJob)
  const [years, setYears] = useState('')
  const [industry, setIndustry] = useState('')
  const [intro, setIntro] = useState('')
  const [template, setTemplate] = useState('classic')
  const [extra, setExtra] = useState<string[]>([])
  const linked = target && target.title.trim() === job.trim() ? target : undefined
  const required = new Set(splitSkillLabels(linked?.skills).map(skillKey))
  const skills = distinct([...(ctx?.skills || []), ...extra])
  const relevant = (name: string) => required.has(skillKey(name))
  if (required.size) skills.sort((a, b) => Number(relevant(b)) - Number(relevant(a)))
  const editedYears = useRef(false)
  const editedJob = useRef(false)
  const [unselected, exclude] = useState<string[]>([])
  const [newSkill, typeSkill] = useState('')
  const [polish, setPolish] = useState(false)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const submission = useRef<{body: string; key: string} | null>(null)
  const [checking, setChecking] = useState(false)
  const [unconfirmed, setUnconfirmed] = useState('')
  const [error, fail] = useState('')
  const [stale, setStale] = useState(false)
  const collapsed = useRef(false)
  const [hidden, hide] = useState(false)
  const [slow, setSlow] = useState(false)
  const {beforeLeave} = JSNav.use()
  const [confirmExit, setConfirmExit] = useState(false)
  const decision = useRef<{ result: Promise<boolean>; finish: (ok: boolean) => void } | null>(null)
  const changed = !!(job !== (initialJob || ctx?.targetPosition || '') || intro.trim() || newSkill.trim()
    || template !== 'classic' || polish || extra.length || unselected.length || industry.trim() || (editedYears.current && years !== String(ctx?.years ?? '')))
  // The shell and the editor can both see the same hash change. Ask just once.
  const askToLeave = useCallback(() => {
    if (!decision.current) {
      let finish!: (ok: boolean) => void
      const result = new Promise<boolean>(resolve => { finish = resolve })
      decision.current = {result, finish}
      setConfirmExit(true)
    }
    return decision.current.result
  }, [])
  function decide(ok: boolean) {
    if (ok && beforeLeave?.current === askToLeave) beforeLeave.current = null
    decision.current?.finish(ok)
    decision.current = null
    setConfirmExit(false)
  }
  async function leave(next:()=>void) {
    if (!changed || await askToLeave()) next()
  }
  useEffect(() => {
    if (!changed || busy) return
    const warn = (e:BeforeUnloadEvent) => {e.preventDefault();e.returnValue=''}
    if (beforeLeave) beforeLeave.current = askToLeave
    window.addEventListener('beforeunload', warn)
    return () => {
      if (beforeLeave?.current === askToLeave) beforeLeave.current = null
      decision.current?.finish(false)
      decision.current = null
      window.removeEventListener('beforeunload', warn)
    }
  },[askToLeave, beforeLeave, changed, busy])

  useLayoutEffect(() => {
    const element = dialog.current!
    if (!hidden) element.showModal()
    return () => element.close()
  }, [hidden])

  useEffect(() => {
    const controller = new AbortController()
    let active = true
    const limit = setTimeout(() => controller.abort(), 15000)
    fail('')
    async function prefill() {
      try {
        const r = await fetch('/api/resume-center/generate-context', { signal: controller.signal })
        const d = await r.json()
        if (!active) return
        if (!r.ok || !d.success || !d.data?.sourceResume || !Array.isArray(d.data.skills)) throw Error()
        const c: GenerateContext = d.data
        if (!editedJob.current) setJob(initialJob || c.targetPosition || '')
        if (!editedYears.current) setYears(c.years == null ? '' : String(c.years))
        setStale(false)
        setCtx(c)
      } catch {
        if (active) fail('暂时读不到你的资料，请检查网络后重试。')
      } finally { clearTimeout(limit) }
    }
    void prefill()
    return () => {active=false; controller.abort(); clearTimeout(limit)}
  }, [attempt, initialJob])

  useEffect(() => {
    if (!busy) return
    const timer = setTimeout(() => setSlow(true), 5000)
    return () => clearTimeout(timer)
  }, [busy])

  function dismiss() {
    if (!pending.current) return leave(onClose)
    collapsed.current = true
    hide(true)
  }

  function addSkill() {
    const added = splitSkillLabels(newSkill)
    const typed = new Set(added.map(skillKey))
    setExtra(prev => distinct([...prev, ...added]))
    exclude(prev => prev.filter(key => !typed.has(key)))
    typeSkill('')
  }

  const chosen = distinct([...skills.filter(s => !unselected.includes(skillKey(s))), ...splitSkillLabels(newSkill)])
  const material = chosen.length || ctx?.workCount || ctx?.projectCount || ctx?.educationCount || ctx?.hasBio || intro.trim()
  const tooLong = job.trim().length > 120
  const ready = !!ctx && !stale && !tooLong && !!job.trim() && !!material
  const priority = chosen.filter(s => relevant(s) && s.length <= 48).slice(0, 40)
  const source = ctx && [
    ctx.fullName, [ctx.school, ctx.degree].filter(Boolean).join(' · '),
    ctx.workCount ? ctx.workCount + ' 段工作经历' : '',
    ctx.projectCount ? ctx.projectCount + ' 个项目' : '',
    ctx.hasBio ? '个人简介' : '',
  ].filter(Boolean).join('　')

  const values = {
    source_revision: ctx?.sourceRevision, source_resume_id: ctx?.sourceResume?.id || 0,
    job_title: job.trim(), selected_skills: chosen, introduction: intro.trim(),
    ...(priority.length ? { priority_skills: priority } : {}),
    years_of_experience: years === '' ? null : Number(years), include_years: years !== '',
    industry: polish ? industry.trim() : '', language: 'zh', template_key: template, polish,
  }
  const checkOnly = !!unconfirmed && unconfirmed === JSON.stringify(values)

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!ctx || !ready || pending.current) return
    pending.current = true
    setBusy(true)
    setSlow(false)
    fail('')
    const actor = localStorage.getItem('xingtu_token')
    const active = () => dialog.current && actor === localStorage.getItem('xingtu_token')
    const body = JSON.stringify(values)
    if (submission.current?.body !== body) {
      const key = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('')
      submission.current = { body, key }
    }
    const { key } = submission.current
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 120000)
    try {
      const create = async () => {
        const response = await fetch('/api/resume-center/generate', {
          method: 'POST', signal: controller.signal, headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...values, request_id: key }),
        })
        const d = await response.json()
        if (response.status >= 500 || d?.error?.code === 'SAVE_ERROR' || (response.ok && d?.success !== false && !d?.data?.id)) {
          throw Error('Unconfirmed save')
        }
        return (response.ok || d?.success === false) ? d : null
      }
      const readSaved = async () => {
        if (!active()) return
        setChecking(true)
        const receipt = new AbortController()
        const limit = setTimeout(() => receipt.abort(), 8000)
        try {
          const check = await fetch('/api/resume-center/generate-result/' + key, { signal: receipt.signal, cache: 'no-store' })
          if (check.ok) return await check.json()
        } finally { clearTimeout(limit) }
      }
      const d = checkOnly ? await readSaved() : await create().catch(readSaved)
      if (!active()) return
      if (!d?.success || !d.data?.id) {
        const state = d?.error?.code
        setUnconfirmed(!state || state === 'GENERATING' || state === 'DRAFT_UNCONFIRMED' ? body : '')
        if (d?.error?.code === 'SOURCE_CHANGED') {
          setPolish(false)
          setStale(true)
        }
        fail(d?.error?.message || '未能确认保存结果。请先查看简历列表，填写内容已保留。')
        return
      }
      const restored = d.recovered ? '已找回上次的简历。' : ''
      const result = restored + (d.polished ? '已用 AI 润色，请核对个人职责和成果。'
        : polish ? '本次没有采用 AI 改写，已按资料原文起草。' : '已按资料原文起草，未调用 AI。')
      onGenerated(d.data, result + (ctx.fullName ? '' : '请补上姓名。'), collapsed.current)
    } catch {
      if (active()) {
        setUnconfirmed(body)
        fail('暂时无法确认是否保存成功。填写内容已保留，恢复连接后可查看结果。')
      }
    } finally {
      clearTimeout(timeout)
      pending.current = false
      setChecking(false)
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
          <h2 id="compose-title">{profileOnly && ctx?.sourceResume?.id ? '用已有资料起草简历' : '起草简历'}</h2>
          <button type="button" aria-label={busy ? '收起' : '关闭'} onClick={dismiss}><X size={19}/></button>
        </header>
        <div className="compose-body">
          {!ctx ? error
            ? <div role="alert">{error} <button type="button" className="compose-link" onClick={() => reload(v => v + 1)}>重新读取</button></div>
            : <p role="status">正在读取你的资料…</p>
          : <fieldset disabled={busy}>
            <label className="compose-label" htmlFor="compose-job">目标岗位</label>
            <input autoComplete="off" id="compose-job" value={job} onChange={e => {editedJob.current=true; setJob(e.target.value)}}
              placeholder="例如 Python 后端开发实习生" maxLength={tooLong ? undefined : 120} required/>
            <small className="block [overflow-wrap:anywhere]">{linked?.company && linked.company + ' · '}新稿将用于后续岗位匹配，不会自动投递。</small>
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
                  <button type="button" onClick={()=>leave(onImport)}>导入旧简历</button>
                  <button type="button" onClick={()=>leave(onProfile)}>完善个人资料</button>
                </div>
              </div>
            </div>
            <div className="compose-label">技能栏 <span>已选 {chosen.length} 项</span></div>
            {!!required.size && <p className="text-sm mb-2 text-[var(--color-on-surface-variant)] [overflow-wrap:anywhere]">
              {priority.length ? `优先展示涉及 ${priority.slice(0, 3).join('、')}${priority.length > 3 ? ' 等技能' : ''} 的已有项目。` : '还没选中与岗位同名的技能。'}
              岗位要求不会自动写入简历。
            </p>}
            <div className="compose-skills">
              {skills.map(s => <button key={s} type="button" aria-pressed={!unselected.includes(skillKey(s))}
                onClick={() => exclude(prev => prev.includes(skillKey(s)) ? prev.filter(v => v !== skillKey(s)) : [...prev,skillKey(s)])}>
                {unselected.includes(skillKey(s)) ? <Plus size={14}/> : <Check size={14}/>}{s}
              </button>)}
            </div>
            <div className="compose-add">
              <input value={newSkill} aria-label="添加技能" placeholder="添加技能，多个用逗号分开" maxLength={300}
                onChange={e => typeSkill(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && !isCompositionKey(e.nativeEvent) && !e.repeat) { e.preventDefault(); addSkill() } }}/>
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
                  <input type="number" min={0} max={80} step={1} value={years} placeholder="可留空" onChange={e => {editedYears.current=true; setYears(e.target.value)}}/>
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
            <p role="status">{checking ? '正在核对保存结果…' : busy ? slow ? '还在整理，可以先收起。' : polish ? '正在润色并核对原文…' : '正在整理资料…'
              : checkOnly ? '仅查询，不重复生成' : tooLong ? '请把岗位名精简到 120 字以内' : !job.trim() ? '请填写目标岗位' : !material ? '请补充经历或技能' : polish ? 'AI 润色 · 另存新版' : '直接起草 · 另存新版'}</p>
            <button type="submit" disabled={!ready || busy}>
              {busy ? <Loader2 size={17} className="animate-spin"/> : polish ? <Sparkles size={17}/> : <FileText size={17}/>}
              {checking ? '查询中' : busy ? '制作中' : checkOnly ? '查看结果' : polish ? '生成简历' : '生成草稿'}
            </button>
          </div>
        </footer>}
      </form>
    </dialog>
    {confirmExit && <ActionDialog label="放弃起草" onClose={()=>decide(false)}>
      <div className="p-5 max-w-sm space-y-4">
        <p>放弃这次填写的内容？已保存的简历不会改变。</p>
        <div className="flex gap-3 justify-end">
          <button type="button" className="px-3 py-2 rounded-lg" onClick={()=>decide(false)}>继续填写</button>
          <button type="button" className="px-3 py-2 rounded-lg" style={{color:'var(--color-error)'}}
            onClick={()=>decide(true)}>放弃填写</button>
        </div>
      </div>
    </ActionDialog>}
  </>
}
