import LiveSearchInput from '../LiveSearchInput'
import { useMemo, useRef, useState } from 'react'
import { ChevronRight, Search, X } from 'lucide-react'
import { kind, type GraphNode } from './JobGraphCanvas'

interface Props {
  nodes: GraphNode[]
  onSelect: (id: string) => void
  primary: GraphNode['type']
}

const title = (n: GraphNode) => n.recruitment?.title || n.name || n.label || '未命名'
const subtitle = (n: GraphNode) => {
  const job = n.recruitment
  if (job) return [job.company, job.city, job.source].filter(Boolean).join(' · ')
  return n.member_count ? `${n.member_count.toLocaleString()} 条招聘` : kind[n.type].name
}

export default function NodeListPanel({ nodes, onSelect, primary }: Props) {
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(45)
  const field = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const items = useMemo(() => {
    const target = nodes.filter(n => n.type === primary)
    if (primary !== 'Recruitment') target.sort((a,b) => (b.member_count || 0) - (a.member_count || 0))
    return target.map(n => ({ n, title:title(n), subtitle:subtitle(n) }))
  }, [nodes,primary])
  const term = query.trim().toLowerCase()
  const filtered = term ? items.filter(row => (row.title+' '+row.subtitle).toLowerCase().includes(term)) : items
  function search(text:string) {
    setQuery(text)
    setLimit(45)
    list.current?.scrollTo(0,0)
  }
  return <aside className="kg-list" aria-label="节点目录">
    <div className="kg-search">
      <Search size={15} aria-hidden />
      <LiveSearchInput ref={field} aria-label="搜索节点" value={query} type="text" onValueChange={search}
        onKeyDown={e=>{if(e.key==='Escape' && query){e.stopPropagation();search('')}}}
        placeholder={primary==='Recruitment' ? '在本页搜职位、企业或城市' : '搜索'+kind[primary].name} />
      {query ? <button onClick={()=>{search('');field.current?.focus()}} aria-label="清空搜索"><X size={16}/></button> :
        <span>{items.length}</span>}
    </div>
    <div className="kg-results" ref={list}>
      {filtered.slice(0,limit).map(({n,title,subtitle}) =>
        <button key={n.id} onClick={()=>onSelect(n.id)}>
          <i style={{background:kind[n.type].color}}/>
          <span><strong>{title}</strong><small>{subtitle}</small></span>
          <ChevronRight size={15} aria-hidden/>
        </button>)}
      {filtered.length>limit && <button onClick={()=>setLimit(v=>v+45)}>显示更多 · 还剩 {filtered.length-limit} 项</button>}
      {!filtered.length && <p role="status">没有匹配结果。<button onClick={()=>{search('');field.current?.focus()}}>清空搜索</button></p>}
    </div>
  </aside>
}
