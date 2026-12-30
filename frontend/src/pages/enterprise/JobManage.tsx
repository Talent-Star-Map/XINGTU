import { useState, useEffect, useRef } from 'react'
import { Plus, Edit3, X, Trash2, Users } from 'lucide-react'
import { errorText, RequestError, hiringApi, useHiringList, useUnsavedChanges } from '../../lib/management'
import { LoadIssue, Pager, Panel } from '../../components/Management'
import { splitSkillLabels } from '../../lib/userSkills'
import { useHiringReturn } from '../../lib/useEnterpriseNavigation'
import { EPNav } from '../../lib/NavContext'

type Publisher = { company: string; approval: string }

// 岗位类型 — 字段来自后端 /api/enterprise/jobs
interface JobItem {
  id: number
  title: string
  location: string
  salary_range: string
  experience: string
  skills_required: string
  status: string              // active / closed / draft
  candidates: number          // 当前可匹配的候选人数
  listed?: boolean
  version?: string
  created_at: string
}

// 详情/编辑表单使用的完整字段
interface JobDetail extends JobItem {
  description: string
  salary_min: number | null
  salary_max: number | null
  education: string
  updated_at: string
  publisher?: Publisher | null
}

// 状态映射：后端 status → 前端中文 + 颜色
// 使用主题变量，在亮/暗两种主题下自动适配
const STATUS_MAP: Record<string, { label: string, bg: string, color: string }> = {
  'active':  { label: '招聘中', bg: 'var(--accent-green-dim)', color: 'var(--accent-green)' },
  'draft':   { label: '草稿',   bg: 'var(--accent-orange-dim)', color: 'var(--accent-orange)' },
  'closed':  { label: '已关闭', bg: 'var(--color-neutral-dim)', color: 'var(--color-on-surface-variant)' },
}

// 状态过滤选项
const FILTERS = [
  { key: '', label: '全部' },
  { key: 'active', label: '招聘中' },
  { key: 'draft', label: '草稿' },
  { key: 'closed', label: '已关闭' },
]

// 表单空初始值
const EMPTY_FORM = {
  title: '', description: '', location: '',
  salary_min: '' as string | number, salary_max: '' as string | number,
  salary_range: '', education: '', experience: '', skills_required: '',
  status: 'active',
}

type JobStatus = 'draft' | 'closed' | 'active'
type Overlay = { type: 'create' } | { type: 'edit' | 'view', id: number } | { type: 'delete', job: JobItem }
type Result = { jobs: JobItem[]; publisher?: Publisher | null; stats: Record<string, number>; total: number }
const size = 20

const tags = (raw: string) => [...new Set(splitSkillLabels(raw))]
const validTab = (tab?: string) => FILTERS.find(f => f.key === tab)?.key || ''

export default function JobManage() {
  const { setPage, params, remember } = EPNav.use()
  const [filter, setFilter] = useState(() => validTab(params.activeTab))
  const [page, setCurrent] = useState(params.listPage || 1)
  const [panel, setPanel] = useState<Overlay | null>(() => params.selectedJobId ? {type:'view', id:params.selectedJobId} : null)
  const [feedback, setFeedback] = useState<{text: string; undo?: { id: number; status: JobStatus; version?: string }; failed?: boolean}>()
  const list = useHiringList<Result>(`jobs?status=${filter}&page=${page}&size=${size}`)
  const [busy, setBusy] = useState(0)
  const changing = useRef(false)
  const data = list.data
  const total = Object.values(data?.stats || {}).reduce((a, b) => a + b, 0)
  const stale = list.loading || !!list.error
  useEffect(() => {
    if (!stale && data && page > 1 && !data.jobs.length) setCurrent(Math.max(1, Math.ceil(data.total / size)))
  }, [data, page, stale])
  const top = useHiringReturn(!stale && !!data?.jobs.length)
  useEffect(() => {
    remember?.({activeTab:filter,listPage:page})
  }, [remember, filter, page])

  function close() {
    setPanel(null)
    if (feedback?.failed) setFeedback(undefined)
  }

  async function changeStatus(job: Pick<JobItem, 'id' | 'version' | 'listed'>, status?: JobStatus) {
    if (changing.current) return
    changing.current = true
    const {id, version} = job
    setBusy(id)
    setFeedback(undefined)
    try {
      const result = status
        ? await hiringApi<JobDetail>(`jobs/${id}/status`, {
            method: 'PATCH', body: JSON.stringify({status, expected_version:version}), signal: AbortSignal.timeout?.(20000),
          })
        : await hiringApi<{version?: string}>(`jobs/${id}` + (version ? `?expected_version=${version}` : ''), {
            method: 'DELETE', signal: AbortSignal.timeout?.(20000),
          })
      setPanel(null)
      const closed = job.listed ? '招聘已关闭，求职端已撤下。恢复招聘后需重新勾选展示。' : '已关闭招聘，历史消息保留'
      setFeedback(status ? {text: status === 'closed' ? closed : '已恢复招聘。向求职者展示需重新勾选。',
        undo: {id, version:result.version, status: status === 'closed' ? 'active' : 'closed'}} : {text: '岗位已删除'})
      list.reload()
    } catch(e) {
      setFeedback({text: e instanceof RequestError && !e.uncertain ? errorText(e) :
        '未能确认操作结果，请核对最新岗位状态。', failed: true})
      list.reload()
    } finally {
      changing.current = false
      setBusy(0)
    }
  }

  function saved(job: JobDetail) {
    if (panel?.type === 'create' || (filter && filter !== job.status)) setCurrent(1)
    if (filter && filter !== job.status) setFilter(job.status)
    setPanel(null)
    setFeedback({text: job.status === 'draft' ? '草稿已保存' : job.status === 'active' ?
      (job.listed ? '已在求职端「岗位匹配」展示，咨询会发到「消息」' :
        job.publisher === null ? '岗位已保存。企业通过认证后可展示岗位、匹配人才。' : '岗位已保存，仅企业内部使用') : '岗位已保存，当前已关闭'})
    list.reload()
  }

  return <section className="hire-page" ref={top}>
    <header className="hire-top">
      <h1>岗位管理 {data && <small>{total}</small>}</h1>
      <button className="hire-btn solid" disabled={!!busy} onClick={() => {setFeedback(undefined); setPanel({type:'create'})}}>
        <Plus size={18}/>新建岗位
      </button>
    </header>
    <div className="hire-tabs" role="group" aria-label="岗位状态">
      {FILTERS.map(({key,label}) => <button key={key} aria-pressed={key === filter} disabled={!!busy}
        onClick={() => {setFilter(key);setCurrent(1);setFeedback(undefined)}}>
        {label} {data && <span>{key ? data.stats[key] || 0 : total}</span>}
      </button>)}
    </div>
    {feedback && !panel && <div role={feedback.failed ? 'alert' : 'status'} className="hire-notice xt-pop">
      <span>{feedback.text}</span>
      {feedback.undo && <button className="hire-btn" disabled={stale || !!busy}
        onClick={() => changeStatus(feedback.undo!, feedback.undo!.status)}>撤销</button>}
      <button className="hire-btn" aria-label="收起提示" onClick={() => setFeedback(undefined)}><X size={16}/></button>
    </div>}
    {data?.publisher === null && !stale && <p className="hire-sub mb-3">
      目前可在企业内准备岗位。通过认证后可向求职者展示并匹配人才。
      <button className="hire-btn link ml-1" onClick={() => setPage('company')}>查看企业认证</button>
    </p>}
    {list.error && <LoadIssue error={list.error} retry={list.reload}/>}
    <div className="hire-list" aria-busy={list.loading}>
      {list.loading && <p role="status" className={data ? 'sr-only' : 'hire-empty'}>正在读取岗位…</p>}
      {!stale && data && !data.jobs.length && <div className="hire-empty" role="status">
        {filter ? '此状态下暂无岗位' : '还没有岗位，可以先新建一份草稿。'}
        {filter && <button className="hire-btn" onClick={() => {setFilter('');setCurrent(1)}}>查看全部</button>}
      </div>}
      {data && <div inert={stale || !!busy}>
        {data.jobs.map(job => {
          const status = STATUS_MAP[job.status] || STATUS_MAP.closed
          const skills = tags(job.skills_required)
          const edit = () => setPanel({type:'edit',id:job.id})
          const view = () => setPanel({type:'view',id:job.id})
          const live = job.status === 'active'
          return <article key={job.id} className="hire-row" aria-label={job.title}>
            <div className="hire-identity">
              <div className="hire-major">
                <button className="hire-name" onClick={view}>{job.title}</button>
                <span className="hire-badge" style={{color:status.color, background:status.bg}}>{status.label}</span>
                {live && <span className="hire-sub">{job.listed ? '求职端可见' : '未向求职者展示'}</span>}
              </div>
              <div className="hire-sub">{[job.location, job.salary_range, job.experience].filter(Boolean).join(' · ') || '暂无岗位要求'}</div>
              <div className="hire-tags">
                {skills.slice(0,4).map(tag => <span key={tag}>{tag}</span>)}
                {skills.length > 4 && <button className="hire-btn" onClick={view}>另 {skills.length - 4} 项</button>}
                {!skills.length && live && <button className="hire-btn" onClick={edit}>补充技能以匹配人才</button>}
              </div>
            </div>
            <div className="hire-actions">
              {busy === job.id ? <span role="status" className="hire-sub">正在更新…</span> : <>
                {live && data.publisher !== null && skills.length > 0 && <button className="hire-btn link"
                  onClick={() => setPage('talent',{filterJobId:job.id})}><Users size={16}/>{job.candidates ? `${job.candidates} 位候选人` : '匹配人才'}</button>}
                {live && job.candidates >= 2 && <button className="hire-btn" onClick={() => setPage('talent',{filterJobId:job.id,autoCompare:true})}>对比</button>}
                <button className="hire-btn" onClick={edit}><Edit3 size={15}/>{job.status === 'draft' ? '继续编辑' : '编辑'}</button>
                {job.status !== 'draft' &&
                  <button className="hire-btn" onClick={() => changeStatus(job, live ? 'closed' : 'active')}>{live ? '关闭招聘' : '重新开放'}</button>}
                {!live && <button className="hire-btn" onClick={() => {setFeedback(undefined); setPanel({type:'delete', job})}}><Trash2 size={15}/>删除</button>}
              </>}
            </div>
          </article>
        })}
      </div>}
    </div>
    <Pager busy={!!busy || stale} page={page} size={size} total={data?.total || 0}
      change={n => {setCurrent(n); top.current?.scrollIntoView({block:'start'})}}/>
    {panel?.type === 'delete' && <Panel title="删除岗位" onClose={close} busy={!!busy}>
      <div className="hire-body"><p>删除「{panel.job.title}」后无法恢复。</p>
        {feedback?.failed && <p className="hire-issue" role="alert">{feedback.text}</p>}
        <div className="hire-actions end"><button className="hire-btn" disabled={!!busy} onClick={close}>保留岗位</button>
          {!feedback?.failed && <button className="hire-btn danger" disabled={!!busy}
            onClick={() => changeStatus(panel.job)}>{busy ? '删除中…' : '确认删除'}</button>}
        </div>
      </div>
    </Panel>}
    {panel?.type === 'create' && <Editor publisher={data?.publisher} onClose={close} onSaved={saved}/>}
    {panel && 'id' in panel && <Posting key={panel.id} id={panel.id} editing={panel.type === 'edit'}
      onEdit={() => setPanel({type:'edit',id:panel.id})} onClose={close} onSaved={saved}/>}
  </section>
}

type EditorProps = { job?: JobDetail; publisher?: Publisher | null; onClose: () => void; onSaved: (job: JobDetail) => void }

function Posting({id, editing, onEdit, onClose, onSaved}: EditorProps & {id:number; editing:boolean; onEdit:()=>void}) {
  const {data:job, error, reload} = useHiringList<JobDetail>('jobs/' + id)
  if (job && editing) return <Editor job={job} publisher={job.publisher} onClose={onClose} onSaved={onSaved}/>
  return <Panel title="岗位详情" onClose={onClose}>
    {error ? <LoadIssue error={error} retry={reload}/> : !job ? <p className="hire-empty" role="status">读取中…</p> :
      <div className="hire-body">
        <h3 className="text-lg font-semibold">{job.title}</h3>
        <p>{[STATUS_MAP[job.status]?.label,job.status === 'active' && (job.listed ? '求职端可见' : '仅企业内部使用'),job.location,job.salary_range,job.education,job.experience].filter(Boolean).join(' · ')}</p>
        {job.skills_required && <div className="hire-tags">{tags(job.skills_required).map(s => <span key={s}>{s}</span>)}</div>}
        <p className="whitespace-pre-wrap">{job.description || '尚未填写岗位描述'}</p>
        <p className="hire-sub">{job.created_at} 创建 · {job.updated_at} 更新</p>
        <button className="hire-btn solid" onClick={onEdit}>编辑岗位</button>
      </div>}
  </Panel>
}

function Editor({job, publisher, onClose, onSaved}: EditorProps) {
  const [initial] = useState(() => job ? {
    title: job.title, description: job.description, location: job.location, education: job.education,
    salary_min: job.salary_min ?? '', salary_max: job.salary_max ?? '', salary_range: job.salary_range,
    experience: job.experience, skills_required: job.skills_required, status: job.status,
  } : EMPTY_FORM)
  const [form, setForm] = useState(initial)
  const [showTo, setShowTo] = useState(job?.listed ? publisher?.approval : undefined)
  const listed = !!publisher && showTo === publisher.approval && form.status === 'active'
  const incomplete = listed && (!form.description.trim() || !form.location.trim())
  const touched = JSON.stringify(form) !== JSON.stringify(initial) || listed !== !!job?.listed
  const [discard, setDiscard] = useState(false)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [checking, setChecking] = useState(false)
  // Keep this key until the editor closes, including after an ambiguous write.
  const [requestId] = useState(() => Array.from(crypto.getRandomValues(new Uint32Array(4)),
    n => n.toString(16).padStart(8,'0')).join(''))
  const lock = useRef(false)
  useUnsavedChanges(touched || saving)
  function close() {
    if (!lock.current) touched ? setDiscard(true) : onClose()
  }
  const min = Number(form.salary_min) || null, max = Number(form.salary_max) || null
  const salaryIssue = !!(min && max && min > max)
  const canSubmit = form.title.trim() && !salaryIssue && !saving
  const range = min || max ? (min && max ? `${min}K-${max}K` : min ? `${min}K 以上` : `${max}K 以下`) : form.salary_range
  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!canSubmit || lock.current) return
    const intent = (e.nativeEvent as SubmitEvent).submitter?.getAttribute('value')
    const status = intent === 'draft' ? 'draft' : form.status
    if (status === 'active' && incomplete) return
    lock.current = true
    setError('')
    setSaving(true)
    const body = JSON.stringify({...form, title:form.title.trim(), status,
      salary_min:min, salary_max:max, salary_range:range, expected_version:job?.version,
      publish_as:status === 'active' && listed ? showTo : null, request_id:requestId})
    try {
      const result = await hiringApi<JobDetail>(job ? `jobs/${job.id}` : 'jobs', {
        method:job ? 'PUT' : 'POST', body, signal: AbortSignal.timeout?.(20000),
      })
      onSaved(result)
    } catch (reason) {
      if (publisher === undefined || (reason instanceof RequestError && !reason.uncertain)) {
        setError(errorText(reason))
        return
      }
      setChecking(true)
      try {
        const saved = await hiringApi<JobDetail | null>('jobs/check-save' + (job ? '?job_id=' + job.id : ''), {
          method: 'POST', body, signal: AbortSignal.timeout?.(8000),
        })
        if (saved) onSaved(saved)
        else setError('暂未查到保存记录。内容已保留，可以再次保存。')
      } catch {
        setError('未能确认保存结果。内容已保留，请恢复连接后在这里再次保存。')
      }
    } finally {
      lock.current = false
      setChecking(false)
      setSaving(false)
    }
  }

  const field = (key: keyof typeof EMPTY_FORM, label:string, length:number, placeholder='', full=false) =>
    <label className={full ? 'span-full' : ''}>{label}
      <input maxLength={length} value={form[key]} required={key === 'title'} placeholder={placeholder}
        onChange={e => setForm({...form,[key]:e.target.value})}/>
    </label>
  return <Panel title={job ? '编辑岗位' : '新建岗位'} onClose={close} busy={saving}>
    <form onSubmit={save}>
      <fieldset disabled={saving} className="hire-fields">
        {field('title','岗位名称（必填）',200,'例如 后端开发工程师',true)}
        {field('location','工作城市',100,'例如 郑州')}
        {field('experience','经验要求',100,'例如 1–3 年')}
        {field('education','学历要求',50,'例如 本科')}
        <label>岗位状态
          <select value={form.status} onChange={e=>setForm({...form,status:e.target.value})}>
            <option value="active">招聘中</option><option value="draft">草稿</option><option value="closed">已关闭</option>
          </select>
        </label>
        {(['salary_min','salary_max'] as const).map((key,i) => <label key={key}>薪资{i ? '上限' : '下限'}（千元/月）
          <input type="number" min={1} step={1} max={2147483647} inputMode="numeric" value={form[key]} aria-invalid={salaryIssue}
            onChange={e => setForm({...form,[key]:e.target.value,salary_range:''})}/>
        </label>)}
        {salaryIssue && <p className="span-full text-[var(--color-error)]" role="alert">薪资上限不能低于下限</p>}
        <label className="span-full">{min || max ? '薪资预览' : '其他薪资说明'}
          <input maxLength={50} value={range} placeholder="可留空，或填写面议、实习日薪等" readOnly={!!(min || max)}
            onChange={e=>setForm({...form,salary_range:e.target.value})}/>
        </label>
        {field('skills_required','岗位技能',500,'用逗号或顿号分隔，例如 Python、SQL',true)}
        {!tags(form.skills_required).length && form.status === 'active' &&
          <p className="span-full hire-sub">未填技能时不会自动匹配候选人。</p>}
        <label className="span-full">岗位描述<textarea rows={4} maxLength={2000} value={form.description}
          onChange={e=>setForm({...form, description:e.target.value})}/></label>
        {form.status === 'active' && (publisher ? <>
          <label className="span-full hire-publish">
            <input type="checkbox" checked={listed} aria-label="向求职者展示岗位"
              onChange={e => setShowTo(e.target.checked ? publisher.approval : undefined)} />
            <span><strong>向求职者展示岗位</strong>
              <span className="block mt-1">以「{publisher.company}」的名义展示以上岗位信息，接收站内咨询。取消勾选并保存即可撤回。</span>
            </span>
          </label>
          {incomplete && <p role="status" className="span-full hire-sub">展示前还需填写{[!form.location.trim() && '工作城市',!form.description.trim() && '岗位描述'].filter(Boolean).join('和')}。</p>}
        </> : <p className="span-full hire-sub">保存后仅供企业内部使用。{publisher === null && '通过企业认证后可向求职者展示。'}</p>)}
        {job?.listed && !listed && <p className="span-full hire-sub" role="status">保存后，求职者将看不到这个岗位，已有消息保留。</p>}
      </fieldset>
      <footer className="hire-footer">
        {error && <p role="alert" className="hire-issue">{error}</p>}
        <div className="hire-actions end">
          <button className="hire-btn" type="button" onClick={close} disabled={saving}>取消</button>
          {(!job || job.status === 'draft') && form.status === 'active' &&
            <button className="hire-btn" type="submit" value="draft" disabled={!canSubmit}>存为草稿</button>}
          <button className="hire-btn solid" type="submit" disabled={!canSubmit || incomplete}>{checking ? '核对保存结果…' : saving ? '正在保存…' :
            form.status === 'draft' ? '保存草稿' : listed ? (job?.listed ? '更新展示' : '发布岗位') :
            job?.listed ? '保存并撤回' : job ? '保存修改' : '保存岗位'}</button>
        </div>
      </footer>
    </form>
    {discard && <Panel title="修改尚未保存" onClose={() => setDiscard(false)}>
      <div className="hire-body"><p>离开会丢失刚才的修改。</p>
        <div className="hire-actions end">
          <button className="hire-btn" onClick={onClose}>放弃修改</button>
          <button className="hire-btn solid" onClick={() => setDiscard(false)}>继续编辑</button>
        </div>
      </div>
    </Panel>}
  </Panel>
}
