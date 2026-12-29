import { useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import LeavePrompt, { type LeaveGuard } from '../LeavePrompt'
import { LoadIssue, Pager, Panel } from '../Management'
import { errorText, requestData, useList } from '../../lib/management'

const statuses = {pending:'待审核', approved:'已通过', modified:'修改后通过', rejected:'已驳回'}
const fields = {
  title:'岗位名称', company_name:'企业名称', city:'城市', education:'学历', experience:'经验',
  salary_min:'薪资下限', salary_max:'薪资上限', job_description:'岗位描述',
}
const labels: Record<string, string> = {
  salary_increase:'薪资上调', salary_decrease:'薪资下调', skill_added:'新增技能', skill_removed:'移除技能',
  market_signal:'跨来源岗位变化', salary_diff:'不同来源薪资差异',
  skills:'原技能', added_skills:'新增', removed_skills:'移除', source:'来源', ...fields,
}
type Field = keyof typeof fields
type Snapshot = Record<string, string | number | null>
type Task = {
  id: number; task_type: 'new_job' | 'skill_change'; status: keyof typeof statuses
  content_snapshot: Snapshot; modified_content: Snapshot | null; review_comment: string
  created_at: string; reviewed_at: string | null
}
type Stats = { pending_total:number; pending_new_jobs:number; pending_skill_changes:number; approved_total:number; rejected_total:number }
const api = 'admin/review/'
const size = 12
const entries = Object.keys(fields) as Field[]
const titleOf = (task: Task) => {
  const s = task.modified_content || task.content_snapshot
  return task.task_type === 'new_job' ? String(s.title || '未命名岗位') : s.type==='education'?'学历变更':labels[String(s.type)] || '岗位变更'
}
function describe(raw: Snapshot[string]) {
  if (!raw) return '暂无记录'
  try {
    const obj = JSON.parse(String(raw))
    if (obj && typeof obj === 'object') return Object.entries(obj).map(([key, value]) =>
      (labels[key] || key) + '　' + (Array.isArray(value) ? value.join('、') : String(value ?? '未标明'))).join('\n')
  } catch { /* Older imports also store plain text. */ }
  return String(raw)
}

export default function ReviewModule({beforeLeave}: {beforeLeave?: LeaveGuard}) {
  const [status, setStatus] = useState('pending')
  const [kind, setKind] = useState('')
  const [page, setPage] = useState(1)
  const [active, setActive] = useState<Task>()
  const [notice, setNotice] = useState('')
  const path = api+'tasks?'+new URLSearchParams({status, task_type:kind, page:String(page), page_size:String(size)})
  const tasks = useList<{items:Task[]; total:number}>(path)
  const stats = useList<Stats>(api+'stats')
  const top = useRef<HTMLDivElement>(null)
  const loading = tasks.loading || stats.loading
  const current = tasks.scope === path ? tasks.data : undefined
  const refresh = () => {tasks.reload(); stats.reload()}
  const update = (n:number) => {
    setNotice('')
    setPage(n)
    top.current?.scrollIntoView({block:'start'})
  }
  return <>
    <div className="hire-top" ref={top}>
      <h2>图谱入库审核</h2>
      <button className="hire-btn" disabled={loading} onClick={refresh}><RefreshCw size={16}/>刷新</button>
    </div>
    <p className="hire-sub">通过后更新图谱记录，求职端岗位的发布状态保持不变。</p>
    <div className="mt-3 min-h-12 text-sm" aria-live="polite">
      {stats.error ? <LoadIssue error={stats.error} retry={stats.reload}/> : stats.data ?
        <div className="hire-tags"><span>新岗位待审 {stats.data.pending_new_jobs}</span><span>变更待审 {stats.data.pending_skill_changes}</span>
          <span>通过 {stats.data.approved_total}</span><span>驳回 {stats.data.rejected_total}</span></div> : '正在读取审核统计…'}
    </div>
    <div className="hire-tools !mt-1 !grid-cols-2">
      <select aria-label="审核状态" value={status} onChange={e=>{setStatus(e.target.value);update(1)}}>
        {Object.entries(statuses).map(([key,label])=><option key={key} value={key}>{label}</option>)}
        <option value="">全部状态</option>
      </select>
      <select aria-label="记录类型" value={kind} onChange={e=>{setKind(e.target.value);update(1)}}>
        <option value="">全部类型</option><option value="new_job">新岗位</option><option value="skill_change">岗位变更</option>
      </select>
    </div>
    {notice && <p role="status" className="hire-notice">{notice}</p>}
    {tasks.error && <LoadIssue error={tasks.error} retry={tasks.reload}/>}
    <div className="hire-list min-h-40" aria-busy={tasks.loading}>
      {current?.items.map(task=><div className="hire-row" key={task.id}>
        <div className="hire-identity"><h3 className="hire-name">{titleOf(task)}</h3>
          <p className="hire-sub">{[task.content_snapshot.company_name,task.content_snapshot.source,task.created_at?.slice(0,10),statuses[task.status]].filter(Boolean).join(' · ')}</p>
        </div>
        <button className="hire-btn link" disabled={!!tasks.error||tasks.loading}
          onClick={()=>{setNotice('');setActive(task)}}>{task.status==='pending'?'审核':'查看'}</button>
      </div>)}
      {!current?.items.length && <div className="hire-empty">{tasks.loading?'正在读取任务…':tasks.error?'列表暂不可用':page>1?
        <button onClick={()=>update(1)}>返回第一页</button>:status==='pending'?'当前没有待审核记录':'没有符合筛选条件的记录'}</div>}
    </div>
    <Pager page={page} size={size} total={current?.total||0} busy={tasks.loading} change={update}/>
    {active && <Decision task={active} beforeLeave={beforeLeave} finish={result=>{
      setActive(undefined)
      if (result) {
        setNotice(titleOf(result)+' · '+statuses[result.status])
        if (status && page>1 && current?.items.length===1) setPage(page-1)
      }
      if (result || active.status==='pending') refresh()
    }}/>}
  </>
}

function Decision({task,beforeLeave,finish}: {task:Task;beforeLeave?:LeaveGuard;finish:(result?:Task)=>void}) {
  const base = task.content_snapshot
  const shown = task.modified_content || base
  const [action,setAction] = useState<'approve'|'modify'|'reject'>('approve')
  const [draft,setDraft] = useState<Partial<Record<Field,string>>>({})
  const [comment,setComment] = useState('')
  const [error,setError] = useState('')
  const [busy,setBusy] = useState(false)
  const sending = useRef(false)
  const localGuard = useRef<LeaveGuard['current']>(null)
  const guard = beforeLeave || localGuard
  const pending = task.status==='pending'
  const changes:Snapshot = {}
  for (const key of entries) {
    const value = draft[key]?.trim()
    if (value!==undefined && value!==String(base[key]??'').trim())
      changes[key]=key.startsWith('salary_') && value ? Number(value) : value
  }
  const changed = Object.keys(changes).length>0
  const valid = action==='reject'?!!comment.trim():action==='modify'?changed:true
  const close = async () => {
    if (!sending.current && (!guard.current || await guard.current())) finish()
  }
  async function submit() {
    if (!pending || sending.current || !valid) return
    sending.current = true; setBusy(true);setError('')
    try {
      const result = await requestData<Task>(api+'tasks/'+task.id+'/'+action,{
        method:action==='modify'?'PUT':'POST',
        body:JSON.stringify({comment,modified_content:action==='modify'?changes:undefined}),
      })
      finish(result)
    } catch (e) {setError(errorText(e))}
    finally {sending.current=false;setBusy(false)}
  }
  return <Panel title={titleOf(task)} busy={busy} onClose={close}>
    <div className="hire-body !gap-3 text-sm leading-6 [overflow-wrap:anywhere]">
      <p className="hire-sub">{base.source || '未标明来源'} · {task.created_at} · {statuses[task.status]}</p>
      {task.task_type==='new_job' ? <>
        {action!=='modify' && <dl className="space-y-2">{entries.map(key=>shown[key]!=null &&
          <div key={key}><dt className="hire-sub">{fields[key]}</dt>
            <dd className="whitespace-pre-wrap">{shown[key]!==base[key] && base[key]!=null && <del className="hire-sub block">{base[key]}</del>}{shown[key]}</dd></div>)}</dl>}
        {typeof base.source_url==='string' && /^https?:\/\//i.test(base.source_url) &&
          <a className="underline" href={base.source_url} rel="noopener noreferrer" target="_blank">查看招聘原文</a>}
      </> : <dl className="whitespace-pre-line">
        <dt className="hire-sub">岗位 {base.job_id_ref} · {String(base.date||'').slice(0,10)}</dt>
        <dt className="mt-3 font-medium">变更前</dt><dd>{describe(base.before)}</dd>
        <dt className="mt-3 font-medium">变更内容</dt><dd>{describe(base.after)}</dd>
      </dl>}
      {!pending && <p className="hire-sub">{task.reviewed_at}　{task.review_comment || '无补充意见'}</p>}
      {pending && <fieldset disabled={busy}>
        <legend className="font-semibold">审核决定</legend>
        <div className="hire-tabs !my-1">
          {(['approve','modify','reject'] as const).map(key=>(key!=='modify'||task.task_type==='new_job') &&
            <button key={key} aria-pressed={key===action} onClick={()=>{setError('');setAction(key)}}>
              {{approve:'通过',modify:'修改',reject:'驳回'}[key]}</button>)}
        </div>
        <div className="hire-fields !p-0">
          {action==='modify' && entries.map(key=><label key={key} className={['title','job_description','company_name'].includes(key)?'span-full':''}>{fields[key]}
            {key==='job_description'?<textarea rows={6} maxLength={50000} value={draft[key]??String(base[key]??'')} onChange={e=>setDraft({...draft,[key]:e.target.value})}/>:
              <input type={key.startsWith('salary_')?'number':'text'} min={0} maxLength={255} value={draft[key]??String(base[key]??'')}
                onChange={e=>setDraft({...draft,[key]:e.target.value})}/>}
          </label>)}
          <label className="span-full">{action==='reject'?'驳回理由（必填）':'审核意见（选填）'}
            <textarea value={comment} maxLength={2000} onChange={e=>setComment(e.target.value)}/></label>
        </div>
      </fieldset>}
    </div>
    {pending && <footer className="hire-footer">
      {changed && action!=='modify' && <p className="hire-sub mb-1">已编辑的岗位内容不会随本次决定提交。</p>}
      {error && <p className="hire-issue" role="alert">{error}</p>}
      <div className="hire-actions end">
        <button className="hire-btn" disabled={busy} onClick={close}>返回列表</button>
        <button className={'hire-btn '+(action==='reject'?'danger':'solid')} disabled={busy || !valid} onClick={submit}>
          {busy?'正在提交…':{approve:'确认通过',reject:'确认驳回',modify:'修改并通过'}[action]}</button>
      </div>
    </footer>}
    <LeavePrompt guard={guard} active={changed || !!comment.trim() || busy} title="离开本次审核？">已输入的意见和修改不会保留。{busy && '提交已发出，返回后请核对结果。'}</LeavePrompt>
  </Panel>
}
