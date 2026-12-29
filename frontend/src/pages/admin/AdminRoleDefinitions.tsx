import { useRef, useState } from 'react'
import { Check, ChevronRight, History, Plus, Undo2 } from 'lucide-react'
import { LoadIssue, Panel } from '../../components/Management'
import LeavePrompt, { type LeaveGuard } from '../../components/LeavePrompt'
import { errorText, requestData, useList } from '../../lib/management'
import './review.css'

type Item = { text: string; quote: string; snapshot_id: string }
type Fields = Record<string, Item[]>
type Source = { snapshot_id: string; title: string; captured_at: string; job_description: string }
type Version = { version: number; state: string; review_note: string; fields: Fields; created_at?: string }
type Workspace = Version & { roles: { name:string; count:number }[]; role:string; sources:Source[] }
type Edit = { key:string; index:number; item:Item; original:Item }
const labels: Record<string, string> = {
  name: '岗位名称', duties: '核心职责', required_skills: '必备技能',
  preferred_skills: '加分技能', applications: '典型行业应用场景',
}
const names = Object.keys(labels)
const versionPath = (role:string) => 'kg/admin/roles/'+encodeURIComponent(role)+'/versions'
const stateLabel = (value:string) => value === 'published' ? '已发布' : value === 'draft' ? '草稿' : '已撤回'
const citation = (row:Source) => row.title+'\n'+row.job_description

function check(item:Item, sources:Source[]) {
  if (!item.text.trim() || item.text.trim().length>500) return '请填写不超过 500 字的内容'
  const source = sources.find(s=>s.snapshot_id===item.snapshot_id)
  if (!source) return '原招聘已更新，请重新选择来源'
  if (!item.quote.trim() || item.quote.trim().length>1000) return '请填写不超过 1,000 字的招聘原句'
  if (!citation(source).includes(item.quote.trim())) return '所选招聘中找不到这段原句，请核对文字和标点'
  return ''
}

function Versions({role, close}:{role:string; close:()=>void}) {
  const {data,loading,error,reload} = useList<Version[]>(versionPath(role))
  return <Panel title="历史版本" onClose={close} wide>
    <section className="hire-body">
      <strong>{role}</strong>
      {loading ? <p role="status">正在读取历史版本…</p> : error ? <LoadIssue error={error} retry={reload}/> :
        data?.length ? data.map(v=><details key={v.version} className="review-history">
          <summary>第 {v.version} 版 · {stateLabel(v.state)} · {v.created_at}</summary>
          {v.review_note && <p>{v.review_note}</p>}
          {names.map(key=><div key={key}>
            <h3>{labels[key]}</h3>
            {v.fields[key].map((item,i)=><div key={i}><p>{item.text}</p><blockquote>{item.quote}</blockquote></div>)}
          </div>)}
        </details>) : <p>暂无历史版本</p>}
    </section>
  </Panel>
}

function Definitions({data, beforeLeave, switchTo}:{
  data:Workspace; beforeLeave?:LeaveGuard; switchTo:(role:string)=>void
}) {
  const [saved,setSaved] = useState<Version>(data)
  const [fields,setFields] = useState(data.fields)
  const [note,setNote] = useState(data.review_note)
  const [notice,setNotice] = useState('')
  const [issue,setIssue] = useState('')
  const [itemError,setItemError] = useState('')
  const [edit,setEdit] = useState<Edit>()
  const [undo,setUndo] = useState<{key:string; index:number; item:Item}>()
  const [panel,setPanel] = useState<'history'|'publish'|'discard'>()
  const [busy,setBusy] = useState(false)
  const saving = useRef(false)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const {role,roles,sources} = data
  const src = sources.find(s=>s.snapshot_id===edit?.item.snapshot_id)
  const count = roles.find(s=>s.name===role)?.count ?? 0
  const dirty = fields!==saved.fields || note!==saved.review_note
  const changed = edit && edit.original!==edit.item
  const missing = names.filter(key=>!fields[key].length)
  const invalid = names.find(key=>fields[key].some(item=>check(item,sources)))
  const blocked = busy || !!invalid || !sources.length
  const choose = async (name:string) => {
    if (saving.current || (beforeLeave?.current && !(await beforeLeave.current()))) return
    switchTo(name)
  }
  const updateField = (key:string, index:number, remove:number, ...items:Item[]) => {
    const list = fields[key].slice()
    list.splice(index,remove,...items)
    setFields({...fields,[key]:list})
    setNotice(''); setUndo(undefined)
  }
  const start = (key:string,index:number) => {
    const item = fields[key][index] || {text:'',quote:'',snapshot_id:sources[0]?.snapshot_id || ''}
    setItemError(''); setEdit({key,index,item,original:item})
  }
  const changeItem = (patch:Partial<Item>) => {
    if (!edit) return
    setEdit({...edit,item:{...edit.item,...patch}})
    setItemError('')
  }
  const apply = () => {
    if (!edit) return
    const problem = check(edit.item,sources)
    if (problem) return setItemError(problem)
    const {key,index,item} = edit
    updateField(key,index,1,{...item,text:item.text.trim(),quote:item.quote.trim()})
    setEdit(undefined)
  }
  const save = async (publish:boolean) => {
    if (blocked || saving.current || (publish && missing.length)) return
    saving.current=true; setBusy(true); setNotice(''); setIssue('')
    try {
      const result = await requestData<Version>(versionPath(role),{method:'POST',
        body:JSON.stringify({fields,publish,expected_version:saved.version,review_note:note})})
      setSaved({...result,fields,review_note:note})
      setNotice(`第 ${result.version} 版${publish ? '已发布' : '草稿已保存'}`)
      setUndo(undefined)
    } catch (e) { setIssue(errorText(e)) }
    finally {saving.current=false;setBusy(false);setPanel(undefined)}
  }

  return <>
    <LeavePrompt guard={beforeLeave} active={dirty || !!changed || busy} title="要离开这份岗位定义吗？">
      {busy ? '正在保存，离开后请在历史版本确认结果。' : '尚未保存的修改会丢失。已保存的版本仍可在历史中查看。'}
    </LeavePrompt>
    <div className="hire-top">
      <label className="review-select">岗位方向
        <select disabled={busy} value={role} onChange={e=>void choose(e.target.value)}>
          {roles.map(r=><option key={r.name} value={r.name}>{r.name} · {r.count} 条</option>)}
        </select>
      </label>
      {saved.version>0 && <button className="hire-btn" onClick={()=>setPanel('history')}><History size={16}/>历史版本</button>}
    </div>
    <p className="hire-sub">{saved.version ? `上次保存为第 ${saved.version} 版（${stateLabel(saved.state)}）。` : '已从招聘原文提取候选内容，请逐项核对。'}
      {count>100 ? '来源包括最近 100 条招聘及本版引用的记录。' : '选择条目可核对原句。'}</p>
    {!sources.length && <p role="status" className="hire-issue">暂无可核验的原文，历史版本仍可查看。请选择其他方向。</p>}
    {names.map(key=><section key={key} className="hire-list review-block">
      <div className="hire-top">
        <h2>{labels[key]} <small>{fields[key].length} / 12</small></h2>
        {sources.length>0 && fields[key].length<12 && <button disabled={busy} className="hire-btn link" aria-label={'添加'+labels[key]} onClick={()=>start(key,fields[key].length)}>
          <Plus size={16}/>添加</button>}
      </div>
      {!fields[key].length && <p className="hire-sub">缺少{labels[key]}的原文，补充后可发布。</p>}
      {fields[key].map((item,i)=>{
        const warning = check(item,sources)
        const origin = sources.find(s=>s.snapshot_id===item.snapshot_id)
        return <div className="review-line" key={i}>
          <button className="review-item" aria-label={`编辑${labels[key]}${i+1}`} disabled={busy || !sources.length} onClick={()=>start(key,i)}>
            <span>{item.text}</span><ChevronRight size={16}/>
            {warning ? <small className="review-warning">{warning}</small> :
              <small>{item.quote!==item.text ? '“'+item.quote+'”' : origin?.title===item.text ? '采集于 '+origin.captured_at.slice(0,10) : origin?.title}</small>}
          </button>
          <button disabled={busy || !sources.length} className="hire-btn" aria-label={`移除${labels[key]}${i+1}`}
            onClick={()=>{updateField(key,i,1);setUndo({key,index:i,item})}}>移除</button>
        </div>
      })}
    </section>)}
    <label className="block">审核说明
      <textarea className="review-text" value={note} disabled={busy} maxLength={2000} rows={2}
        onChange={e=>{setNote(e.target.value);setNotice('')}}/>
    </label>
    <footer className="hire-footer review-footer">
      {issue && <div role="alert" className="hire-issue">{issue}
        <button className="hire-btn" onClick={()=>setPanel('history')}>查看历史</button>
        <button className="hire-btn" onClick={()=>void choose(role)}>重新加载</button>
      </div>}
      <div className="hire-top">
        <span role="status" className="hire-sub">{busy ? '正在保存…' : undo ? <>
          已移除一项{labels[undo.key]}<button className="hire-btn link" onClick={()=>updateField(undo.key,undo.index,0,undo.item)}><Undo2 size={15}/>撤销</button></>
          : notice || (invalid ? `请核对${labels[invalid]}原句` : missing.length ? `还缺${missing.join('、')}` : dirty ? '修改未保存' : '已填写五项')}</span>
        <div className="hire-actions">
          <button className="hire-btn" disabled={blocked || (!dirty && saved.version>0)} onClick={()=>void save(false)}>保存草稿</button>
          <button className="hire-btn solid" disabled={blocked || !!missing.length || !dirty && saved.state==='published'}
            onClick={()=>setPanel('publish')}>审核并发布</button>
        </div>
      </div>
    </footer>
    {edit && <Panel title={labels[edit.key]} wide onClose={()=>changed ? setPanel('discard') : setEdit(undefined)}>
      <div className="hire-fields">
        <label className="span-full">招聘来源
          <select value={src?.snapshot_id || ''} onChange={e=>changeItem({snapshot_id:e.target.value})}>
            {!src && <option disabled value="">原文已更新，请重新选择</option>}
            {sources.map((s,i)=><option key={s.snapshot_id} value={s.snapshot_id}>{i+1}. {s.title} · {s.captured_at.slice(0,10)}</option>)}
          </select>
        </label>
        {src && <div className="span-full">
          <div className="hire-top">
            <span>招聘原文</span>
            <button className="hire-btn link" onClick={()=>{
              const input=textarea.current
              const selected=input?.value.slice(input.selectionStart,input.selectionEnd).trim()
              if (!selected) return setItemError('先在原文中选中要引用的文字')
              if (selected.length>1000) return setItemError('请选择不超过 1,000 字的原句')
              changeItem({quote:selected,...(!edit.item.text && selected.length<=500 ? {text:selected} : {})})
            }}>引用选中文字</button>
          </div>
          <textarea aria-label="招聘原文" className="review-original" ref={textarea} readOnly value={citation(src)} rows={5}/>
        </div>}
        <label>定义内容<textarea aria-label={labels[edit.key]+'内容'+(edit.index+1)} maxLength={500}
          value={edit.item.text} onChange={e=>changeItem({text:e.target.value})}/></label>
        <label>招聘原句<textarea aria-label={labels[edit.key]+'引文'+(edit.index+1)} maxLength={1000}
          value={edit.item.quote} onChange={e=>changeItem({quote:e.target.value})}/></label>
      </div>
      <footer className="hire-footer hire-top">
        <span role="alert" className="review-warning">{itemError}</span>
        <button className="hire-btn solid" onClick={apply}><Check size={16}/>应用到本页</button>
      </footer>
    </Panel>}
    {panel==='history' && <Versions role={role} close={()=>setPanel(undefined)}/>}
    {panel==='publish' && <Panel title="发布岗位定义" busy={busy} onClose={()=>setPanel(undefined)}>
      <p className="hire-body">确认发布“{role}”第 {saved.version+1} 版？发布后，用户将看到这份定义和对应的招聘引文。</p>
      <footer className="hire-actions hire-footer">
        <button className="hire-btn" disabled={busy} onClick={()=>setPanel(undefined)}>继续核对</button>
        <button className="hire-btn solid" disabled={busy} onClick={()=>void save(true)}>{busy ? '正在发布…' : '确认发布'}</button>
      </footer>
    </Panel>}
    {panel==='discard' && <Panel title="放弃这条修改吗？" onClose={()=>setPanel(undefined)}>
      <footer className="hire-actions hire-footer">
        <button className="hire-btn solid" onClick={()=>setPanel(undefined)}>继续编辑</button>
        <button className="hire-btn" onClick={()=>{setEdit(undefined);setPanel(undefined)}}>放弃这条修改</button>
      </footer>
    </Panel>}
  </>
}

export default function AdminRoleDefinitions({beforeLeave}:{beforeLeave?:LeaveGuard}) {
  const [role,setRole] = useState('')
  const {data,error,loading,reload} = useList<Workspace>('kg/admin/definitions'+(role ? '?role='+encodeURIComponent(role) : ''))
  const switchTo = (name:string) => {
    if (role===name) reload()
    else setRole(name)
  }
  return <section className="hire-page review-page">
    <header className="hire-top"><h1>岗位定义审核</h1></header>
    {loading ? <p role="status">正在读取岗位和最近一次修改…</p> : error || !data ? <LoadIssue error={error} retry={reload}/> :
      data.roles.length ? <Definitions key={data.role} data={data} beforeLeave={beforeLeave} switchTo={switchTo}/> :
      <p className="hire-sub" role="status">暂无可核验的招聘正文。具备来源、采集时间和正文的技术岗位会在这里显示。</p>}
  </section>
}
