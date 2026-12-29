import { isCompositionKey } from '../../lib/textInput'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Search, X } from 'lucide-react'
import { LoadIssue, Pager, Panel } from '../../components/Management'
import { errorText, requestData, useList, useUnsavedChanges } from '../../lib/management'
import './directory.css'

interface Page<T> {list: T[]; total: number; page: number}
type Filter = {key: string; label: string; initial?: string; values: [string,string][]}
type Props<T> = {
  route:string; title:string; placeholder:string; size?:number
  columns:[string,(row:T)=>ReactNode][]; filter?:Filter
  create?:ReactNode; updated?:()=>void
}

export function useDirectory<T extends {id:number}>({route,title,placeholder,size=10,columns,filter,create,updated}:Props<T>) {
  const [term,setTerm] = useState('')
  const [search,setSearch] = useState('')
  const [value,setValue] = useState(filter?.initial||'')
  const [composing,setComposing] = useState(false)
  const [page,setPage] = useState(1)
  const [notice,setNotice] = useState('')
  const top = useRef<HTMLElement>(null)
  const query = new URLSearchParams({page:String(page), size:String(size)})
  if (value && filter) query.set(filter.key,value)
  if (search) query.set('keyword',search)
  const {data,error,loading,reload,scope} = useList<Page<T>>(route+'?'+query)
  const pending = term.trim() !== search || composing
  const stale = pending || loading || !!error
  const total = data?.total ?? 0
  const last = Math.max(1,Math.ceil(total/size))

  function apply(next = term) {
    if (next.trim() === search) return
    setPage(1)
    setSearch(next.trim())
    setNotice('')
  }
  useEffect(() => {
    if (!pending || composing) return
    const timer = window.setTimeout(() => {setSearch(term.trim());setPage(1);setNotice('')},term.trim() ? 250 : 0)
    return () => window.clearTimeout(timer)
  },[pending,term,composing])
  useEffect(() => {
    if (!stale && page > last) setPage(last)
  },[stale,page,last])

  function complete(message:string,removed=false) {
    setNotice(message)
    if (removed && data?.list.length === 1 && page > 1) setPage(page-1)
    else reload()
    updated?.()
  }

  const view = <section ref={top} className="hire-page directory">
    <header className="hire-top">
      <h1>{title}</h1>
      {create}
    </header>
    <div className="hire-tools">
      <label className="hire-search">
        <Search size={17}/>
        <input aria-label="搜索" type="search" value={term} maxLength={180}
          placeholder={placeholder} onChange={e => setTerm(e.target.value)}
          onCompositionStart={()=>setComposing(true)} onCompositionEnd={e=>{setTerm(e.currentTarget.value);setComposing(false)}}
          onKeyDown={e=>{if (e.key === 'Enter' && !isCompositionKey(e.nativeEvent) && !e.repeat) apply()}}/>
      </label>
      {filter && <select aria-label={filter.label} value={value} onChange={e=>{
        setValue(e.target.value)
        apply()
        setNotice('')
        setPage(1)
      }}>
        <option value="">全部{filter.label}</option>
        {value && !filter.values.some(([k])=>k===value) && <option value={value}>{value}</option>}
        {filter.values.map(([k,t])=><option key={k} value={k}>{t}</option>)}
      </select>}
      {(term || value) && <button className="hire-btn" onClick={()=>{
        setTerm('');setSearch('');setValue('');setPage(1);setNotice('')
      }}><X size={15}/>清空筛选</button>}
    </div>
    <div className="hire-result-state">
      {error && !pending ? <LoadIssue error={error} retry={reload}/> :
        <span className="hire-sub" role="status">{loading || pending ? '正在查询…' :
          (notice ? notice+' · ' : '') + '共 '+total+' 条'}</span>}
    </div>
    <div className="hire-list" aria-busy={loading || pending}>
      {data?.list.length ? <div key={scope} inert={stale}>
        <table className="directory-table" aria-label={title}>
          <thead><tr>{columns.map(([label])=><th scope="col" key={label}>{label}</th>)}</tr></thead>
          <tbody>{data.list.map(row=><tr key={row.id}>
            {columns.map(([key,render])=><td key={key} data-label={key}><div>{render(row) ?? '—'}</div></td>)}
          </tr>)}</tbody>
        </table>
      </div> : <div className="hire-empty">
        {stale ? error ? '暂时无法读取记录' : '正在查询…' : term || value ? '没有符合当前条件的记录' : '暂无记录'}
      </div>}
    </div>
    <Pager page={page} size={size} total={total} busy={stale} change={n=>{
      setPage(n); setNotice('')
      top.current?.scrollIntoView({block:'start'})
      top.current?.querySelector('input')?.focus({preventScroll:true})
    }}/>
  </section>
  return {complete,view}
}

type Change = {title:string; action:string; path:string; method:'DELETE'|'POST'|'PUT'; body?:unknown}
export function Edit({onClose,children,dirty=false,change,success,blocked,danger=false,confirmAction=false}: {
  onClose:()=>void; children:ReactNode; dirty?:boolean; change:Change; success:()=>void; blocked?:boolean; danger?:boolean;confirmAction?:boolean
}) {
  const [busy,setBusy] = useState(false)
  const [issue,setIssue] = useState('')
  const [confirm,setConfirm] = useState<'cancel'|'commit'>()
  const lock = useRef(false)
  useUnsavedChanges(dirty || busy)
  const close = () => {if(!lock.current) dirty ? setConfirm('cancel') : onClose()}
  async function send() {
    if (lock.current || blocked) return
    lock.current = true
    setConfirm(undefined)
    setBusy(true)
    setIssue('')
    try {
      await requestData(change.path,{method:change.method,body:JSON.stringify(change.body)})
      success()
    } catch (reason) {
      setIssue(errorText(reason))
    } finally {
      setBusy(false)
      lock.current = false
    }
  }
  return <Panel title={change.title} onClose={close} busy={busy}>
    <form onSubmit={e=>{
      e.preventDefault()
      if (confirmAction) setConfirm('commit')
      else void send()
    }}>
      <fieldset className="hire-fields" disabled={busy} onChange={()=>setIssue('')}>{children}</fieldset>
      <footer className="hire-footer">
        {issue && <p className="hire-issue" role="alert">{issue}</p>}
        <div className="hire-actions end">
          <button type="button" className="hire-btn" disabled={busy} onClick={close}>取消</button>
          <button type="submit" className={'hire-btn '+(danger?'danger':'solid')} disabled={busy || blocked}>
            {busy ? '正在提交…' : change.action}
          </button>
        </div>
      </footer>
    </form>
    {confirm && <Panel title={confirm==='cancel'?'修改尚未保存':'确认'+change.action} onClose={()=>setConfirm(undefined)}>
      <div className="hire-body">
        <p>{confirm==='cancel'?'离开会丢失刚才的修改。':change.title+'，提交后立即生效。'}</p>
        <div className="hire-actions end">
          <button className="hire-btn" onClick={()=>setConfirm(undefined)}>继续编辑</button>
          <button className={confirm==='cancel'||danger?'hire-btn danger':'hire-btn solid'} onClick={confirm==='cancel'?onClose:send}>{confirm==='cancel'?'放弃修改':'确认'+change.action}</button>
        </div>
      </div>
    </Panel>}
  </Panel>
}

export function Remove({label,path,success,onClose}: {label:string;path:string;success:()=>void;onClose:()=>void}) {
  return <Edit change={{title:'确认删除',action:'确认删除',method:'DELETE',path}} danger onClose={onClose} success={success}>
    <p className="span-full">删除「{label}」后无法恢复。</p>
  </Edit>
}
