import { isCompositionKey } from '../../lib/textInput'
import { useEffect, useRef, useState } from 'react'
import { ExternalLink, Loader2, RefreshCw, Search } from 'lucide-react'
import { LoadIssue, Pager, Panel } from '../../components/Management'
import LeavePrompt, { type LeaveGuard } from '../../components/LeavePrompt'
import { errorText, requestData, useList } from '../../lib/management'
import { website } from '../../lib/profile'
import './directory.css'
import './review.css'

type Review = {
  id:string; status:string; version:number; suggestion_json?:string
  error?:string; retryable?:boolean; approved_role?:string; approved_nature?:string; decision?:string
}
type Task = Review & { title:string; company:string; original_role:string; original_nature:string }
type TaskList = {items:Task[]; total:number; counts:Record<string,number>; natures:string[]; roles:string[]}
type Detail = {
  posting:{id:string; title:string; company:string; source:string; description:string; source_url:string}
  skills:{name:string}[]; review:Partial<Review> & {knowledge_json?:string; model?:string; review_note?:string}
  history:{id:string; at:string; action:string; actor:string; content:string}[]
}
type Proposal = {decision?:string; nature?:string; role?:string; reason?:string; note?:string; quotes?:string[]; confidence?:number}
type Evidence = {registry_version?:string; related_skills?:{name:string}[]; reference_examples?:{observation_id:string;title:string;nature:string;role:string;excerpt:string}[]}
const states:Record<string,string> = {new:'待生成',generating:'生成中',pending:'待审核',failed:'生成失败',approved:'已通过',rejected:'已驳回',deferred:'保留待确认'}
const decisions:Record<string,string> = {classify:'归入已有分类',non_it:'排除非 IT 招聘',insufficient:'证据不足'}
const actions:Record<string,string> = {approve:'通过',reject:'驳回',defer:'保留待确认',generate:'生成建议'}
const route='admin/classification/'
const path=(id:string)=>route+'tasks/'+encodeURIComponent(id)
const canGenerate=(item:Partial<Review>)=>item.status!=='approved' && (item.status!=='generating' || !!item.retryable)
const decode=<T extends object=Proposal,>(text?:string):T=>{
  try {return JSON.parse(text || '{}') || {}} catch {return {} as T}
}
function summary(item:Task) {
  const s=decode(item.suggestion_json)
  if (item.status==='approved') return item.decision==='non_it'?'排除非 IT 招聘':item.approved_nature+' / '+item.approved_role
  if (s.decision==='classify') return s.nature+' / '+s.role
  return decisions[s.decision || ''] || '尚无建议'
}
function initialForm(value:Detail) {
  const r=value.review
  const s=decode(r.suggestion_json)
  return {
    decision:r.status==='approved'?r.decision || 'classify':s.decision || 'classify',
    nature:r.status==='approved'?r.approved_nature || '':s.nature || '',
    role:r.status==='approved'?r.approved_role || '':s.role || '',
    note:'',
  }
}

export default function AdminClassificationReview({beforeLeave}:{beforeLeave?:LeaveGuard}) {
  const [status,setStatus]=useState('all')
  const [term,setTerm]=useState('')
  const [composing,setComposing]=useState(false)
  const [search,setSearch]=useState('')
  const [page,setPage]=useState(1)
  const [selected,setSelected]=useState<string[]>([])
  const [detail,setDetail]=useState<Detail>()
  const [form,setForm]=useState({decision:'',nature:'',role:'',note:''})
  const [busy,setBusy]=useState('')
  const [notice,setNotice]=useState('')
  const [issue,setIssue]=useState('')
  const [confirm,setConfirm]=useState('')
  const [watch,setWatch]=useState(0)
  const gate=useRef(false)
  const scrollTop=useRef<HTMLElement>(null)
  const pending=term.trim()!==search || composing
  const {data,loading,error,reload}=useList<TaskList>(route+'tasks?'+new URLSearchParams({status,search,page:String(page)}))
  const stale=loading || pending || !!error
  const disabled=stale || !!busy
  const list=data?.items || []
  const total=data?.total ?? 0
  const tick=watch>Date.now() || !!data?.counts.generating
  const validIds=selected.filter(id=>list.some(row=>row.id===id && canGenerate(row)))
  const proposal=decode(detail?.review.suggestion_json)
  const kb=decode<Evidence>(detail?.review.knowledge_json)
  const changed=!!detail && JSON.stringify(form)!==JSON.stringify(initialForm(detail))
  const update=(value:Partial<typeof form>)=>{setForm({...form,...value});setIssue('');setNotice('')}
  const filter=(next:string,n=1)=>{setStatus(next);setPage(n);setSelected([]);setIssue('');setNotice('')}
  const apply=()=>{setSearch(term.trim());filter(status)}
  useEffect(()=>{
    if (!pending || composing) return
    const timer=window.setTimeout(apply,term.trim()?250:0)
    return ()=>clearTimeout(timer)
  },[pending,term,status,composing])
  useEffect(()=>{
    if (!stale && page>1 && (page-1)*20>=total) setPage(Math.max(1,Math.ceil(total/20)))
    if (!stale && selected.length!==validIds.length) setSelected(validIds)
  },[data,stale,page])
  useEffect(()=>{
    if (!tick || disabled || detail || confirm) return
    let timer=0
    const schedule=()=>{
      clearTimeout(timer)
      if (!document.hidden) timer=window.setTimeout(reload,15000)
    }
    schedule()
    document.addEventListener('visibilitychange',schedule)
    return ()=>{clearTimeout(timer);document.removeEventListener('visibilitychange',schedule)}
  },[tick,disabled,detail,confirm,data])
  const open=(next:Detail)=>{setDetail(next);setForm(initialForm(next))}
  const close=async()=>{
    if (gate.current || (changed && beforeLeave?.current && !(await beforeLeave.current()))) return
    setDetail(undefined); setIssue('')
  }
  const run=async(type:string,id='')=>{
    if (gate.current || (!detail && stale)) return
    gate.current=true;setBusy(type);setConfirm('');setNotice('');setIssue('')
    try {
      if (type==='查看') {
        open(await requestData<Detail>(path(id)))
        return
      }
      if (type==='生成建议') {
        open(await requestData<Detail>(path(id)+'/suggest',{method:'POST',body:'{}'}))
        setNotice('已生成建议，请核对原文后再做决定。')
      } else if (type==='批量生成') {
        const result=await requestData<{accepted:number}>(route+'suggest-batch',{method:'POST',body:JSON.stringify({ids:validIds})})
        setNotice(`已提交 ${result.accepted} 条建议生成任务，结果将在列表中更新。`)
        setWatch(Date.now()+60000)
      } else if (detail) {
        const result=await requestData<Detail>(path(detail.posting.id)+'/decision',{method:'POST',
          body:JSON.stringify({...form,action:type,version:detail.review.version || 0})})
        setNotice(`${result.posting.title} · ${states[result.review.status || ''] || '已保存'}`)
        setDetail(undefined)
      }
      setSelected([])
    } catch (err) { setIssue(errorText(err)) }
    finally {
      gate.current=false; setBusy('')
      if (type!=='查看') reload()
    }
  }
  const decide=(action:string)=>{
    if (!form.note.trim()) return setIssue('请填写审核说明')
    if (action==='approve' && form.decision==='classify' && (!form.role || !form.nature)) return setIssue('请选择工作性质和岗位方向')
    setConfirm(action)
  }
  const canReview=!busy && detail?.review.status!=='generating'
  const link=detail && /^https?:\/\//i.test(detail.posting.source_url) && website(detail.posting.source_url)
  const message=issue ? <span role="alert" className="review-warning">{issue}</span>
    : <span role="status">{busy ? '正在'+(actions[busy]||busy)+'…' : notice}</span>
  return <section ref={scrollTop} className="hire-page directory classify">
    <LeavePrompt guard={beforeLeave} active={changed} title="放弃本次审核修改吗？">
      尚未提交的分类和审核说明会丢失。
    </LeavePrompt>
    <div className="hire-top">
      <h1>岗位分类审核</h1>
      <button disabled={disabled} className="hire-btn" onClick={reload}><RefreshCw size={15}/>刷新</button>
    </div>
    <div className="hire-tools">
      <label className="hire-search"><Search size={17}/>
        <input type="search" disabled={!!busy} aria-label="搜索待分类岗位" maxLength={150} placeholder="搜索岗位名称或企业" value={term}
          onCompositionStart={()=>setComposing(true)} onCompositionEnd={e=>{setTerm(e.currentTarget.value);setComposing(false)}}
          onKeyDown={e=>{if (e.key==='Enter' && !isCompositionKey(e.nativeEvent) && !e.repeat) apply()}} onChange={e=>setTerm(e.target.value)}/>
      </label>
      <select aria-label="审核状态" disabled={!!busy} value={status} onChange={e=>filter(e.target.value)}>
        <option value="all">全部状态</option>
        {Object.entries(states).map(([key,label])=><option key={key} value={key}>{label} · {data?.counts[key] ?? 0}</option>)}
      </select>
      {(term || status!=='all') && <button className="hire-btn" disabled={!!busy} onClick={()=>{setTerm('');setSearch('');filter('all')}}>清空筛选</button>}
    </div>
    <div className="hire-top classify-state">
      {error ? <LoadIssue error={error} retry={reload}/> :
        <span className="hire-sub" role="status">{stale ? '正在查询…' : `共 ${total} 条 · ${data?.counts.pending || 0} 条待审核`}</span>}
      {validIds.length>0 && <button className="hire-btn solid" disabled={disabled} onClick={()=>setConfirm('batch')}>
        生成建议（{validIds.length}/5）</button>}
    </div>
    {!detail && (issue || busy || notice) && <p className="hire-notice">{message}</p>}
    <div className="hire-list" aria-busy={stale}>
      {list.length ? <div inert={disabled}><table className="directory-table" aria-label="待分类岗位">
        <thead><tr><th>原始招聘</th><th>当前分类</th><th>建议或结论</th><th>状态</th><th>操作</th></tr></thead>
        <tbody>{list.map(item=><tr key={item.id}>
          <td><div className="classify-name">
            {canGenerate(item) && <input type="checkbox" aria-label={'选择'+item.title}
              disabled={!validIds.includes(item.id) && validIds.length>=5} checked={validIds.includes(item.id)}
              onChange={()=>setSelected(prev=>prev.includes(item.id)?prev.filter(key=>key!==item.id):[...prev,item.id])}/>}
            <span>{item.title}<small className="block hire-sub">{item.company}</small></span>
          </div></td>
          <td data-label="当前分类"><div>{item.original_nature} · {item.original_role}</div></td>
          <td data-label="建议或结论"><div>{summary(item)}{item.error && <p className="review-warning">{item.error}</p>}</div></td>
          <td data-label="状态"><div>{item.retryable?'生成超时':states[item.status] || '待核对'}</div></td>
          <td><div className="hire-actions">
            <button className="hire-btn link" onClick={()=>void run('查看',item.id)}>查看 / 审核</button>
            {canGenerate(item) && <button className="hire-btn" onClick={()=>void run('生成建议',item.id)}>生成建议</button>}
          </div></td>
        </tr>)}</tbody>
      </table></div> : <p className="hire-empty">{stale ? error ? '暂时无法读取记录' : '正在查询…' : '当前筛选下没有岗位'}</p>}
    </div>
    <Pager page={page} total={total} size={20} busy={disabled} change={n=>{filter(status,n);scrollTop.current?.scrollIntoView({block:'start'})}}/>
    {detail && <Panel title="岗位分类审核表单" onClose={()=>void close()} busy={!!busy} wide>
      <section className="hire-fields classify-detail">
        <div className="space-y-3">
          <strong>{detail.posting.title}</strong>
          <p className="hire-sub">{detail.posting.company} · {detail.posting.source}</p>
          {link && <a className="hire-btn link" target="_blank" rel="noreferrer" href={link}>原始招聘<ExternalLink size={14}/></a>}
          <h3>招聘原文</h3>
          <p className="classify-original" tabIndex={0}>{detail.posting.description || '仅有标题，暂未采集到正文。'}</p>
          <p className="hire-sub">已有技能　{detail.skills.map(s=>s.name).join('、') || '暂无'}</p>
          <h3>模型建议与依据</h3>
          <p>{proposal.reason || '暂无建议，可以根据原文审核。'}</p>
          {proposal.confidence!==undefined && <p className="hire-sub">模型自评 {Math.round(proposal.confidence*100)}%，仅供参考</p>}
          {proposal.quotes?.map((q,i)=><blockquote key={i}>{q}</blockquote>)}
          {kb.registry_version && <details>
            <summary>知识库参考</summary>
            <p>词表 {kb.registry_version} · 模型 {detail.review.model}</p>
            <p>相关技能　{kb.related_skills?.map(s=>s.name).join('、') || '暂无'}</p>
            {kb.reference_examples?.map(r=><p key={r.observation_id}>{r.title} · {r.nature} / {r.role}<br/>{r.excerpt}</p>)}
          </details>}
        </div>
        <div className="space-y-3">
          <p>{states[detail.review.status || 'new']}{detail.review.version ? ' · 第 '+detail.review.version+' 版' : ''}</p>
          {detail.review.review_note && <p>上次说明　{detail.review.review_note}</p>}
          <label>处理结论<select value={form.decision} disabled={!canReview} onChange={e=>update({decision:e.target.value})}>
            {Object.entries(decisions).map(([key,label])=><option key={key} value={key}>{label}</option>)}
          </select></label>
          {form.decision==='classify' && <>
            <label>工作性质<select aria-label="审核工作性质" value={form.nature} disabled={!canReview} onChange={e=>update({nature:e.target.value})}>
              <option value="">请选择</option>{data?.natures.map(v=><option key={v}>{v}</option>)}
            </select></label>
            <label>岗位方向<select aria-label="审核岗位方向" value={form.role} disabled={!canReview} onChange={e=>update({role:e.target.value})}>
              <option value="">请选择</option>{data?.roles.map(v=><option key={v}>{v}</option>)}
            </select></label>
          </>}
          <label>审核说明（必填）<textarea aria-label="审核说明" disabled={!canReview} value={form.note} maxLength={1500} onChange={e=>update({note:e.target.value})}/></label>
          <div className="hire-actions">
            <button className="hire-btn solid" disabled={!canReview || form.decision==='insufficient'} onClick={()=>decide('approve')}>通过审核</button>
            <button className="hire-btn" disabled={!canReview} onClick={()=>decide('reject')}>驳回</button>
            <button className="hire-btn" disabled={!canReview} onClick={()=>decide('defer')}>保留待确认</button>
            {canGenerate(detail.review) && !changed && <button className="hire-btn" disabled={!!busy} onClick={()=>void run('生成建议',detail.posting.id)}>重新生成建议</button>}
          </div>
          {!!detail.history.length && <details className="review-history">
            <summary>审核与生成历史</summary>
            {detail.history.map(h=>{
              const record=decode(h.content)
              return <div key={h.id}><p>{h.at?.slice(0,16).replace('T',' ')} · {actions[h.action] || '生成建议'} · 操作人 {h.actor}</p>
                <blockquote>{[record.nature,record.role,record.note || record.reason].filter(Boolean).join(' · ') || decisions[record.decision || '']}</blockquote></div>
            })}
          </details>}
        </div>
      </section>
      {(busy || issue || notice) && <footer className="hire-footer">{message}</footer>}
    </Panel>}
    {confirm && <Panel title={confirm==='batch'?'生成分类建议':'确认'+actions[confirm]} onClose={()=>setConfirm('')}>
      <div className="hire-body">
        {confirm==='batch' ? <p>将为选中的 {validIds.length} 条招聘依次调用模型，仍由管理员审核。</p> : <>
          <strong>{detail?.posting.title}</strong>
          <p>{confirm==='approve' ? form.decision==='non_it' ? '该招聘将从就业图谱中排除。' :
            `将按“${form.nature} / ${form.role}”展示这条招聘。` : '就业图谱将使用原始分类。'}</p>
          <p>{form.note}</p>
        </>}
      </div>
      <footer className="hire-actions hire-footer">
        <button className="hire-btn" onClick={()=>setConfirm('')}>取消</button>
        <button className="hire-btn solid" onClick={()=>void run(confirm==='batch'?'批量生成':confirm)}>确定</button>
      </footer>
    </Panel>}
  </section>
}
