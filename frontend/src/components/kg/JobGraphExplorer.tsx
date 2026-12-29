import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowLeft, ExternalLink, Layers, Network, RotateCcw, X } from 'lucide-react'
import JobGraphCanvas, { kind, type GraphData, type GraphNode, type RecruitmentSample } from './JobGraphCanvas'
import NodeListPanel from './NodeListPanel'
import { Panel } from '../Management'
import { website } from '../../lib/profile'
import { useList } from '../../lib/management'
import './jobGraph.css'

type Stage = 'nature' | 'roles' | 'skills' | 'postings' | 'skill_roles' | 'skill_jds'
type Step = { stage: Stage; nature: string; role: string; skill: string; skillName: string; page: number }
interface View extends GraphData {
  ready: boolean
  message?: string
  postings: number
  updated_at?: string
  choices: { sources: string[]; levels: Record<string,string> }
  page: number
  pages: number
}
const start: Step = { stage:'nature', nature:'', role:'', skill:'', skillName:'', page:1 }
const paths = [
  ['nature', '按岗位浏览'], ['skill_roles', '按技能找方向'], ['skill_jds', '按技能找招聘'],
] as const
const hints = {
  Nature:'选择工作性质，查看岗位方向',
  Cluster:'选择岗位方向，查看技能和招聘',
  Skill:'选择技能，查看相关招聘',
  Recruitment:'选择职位，查看招聘要求和来源',
}
function primaryFor({stage, skill}: Step): GraphNode['type'] {
  if (stage==='nature') return 'Nature'
  if (stage==='roles' || (stage==='skill_roles' && skill)) return 'Cluster'
  if (stage==='postings' || (stage==='skill_jds' && skill)) return 'Recruitment'
  return 'Skill'
}

export default function JobGraphExplorer() {
  const [trail,setTrail] = useState<Step[]>([start])
  const current = trail[trail.length-1]
  const { stage,nature,role,skill,skillName,page } = current
  const [source,setSource] = useState('')
  const [level,setLevel] = useState('')
  const [showList,setShowList] = useState(false)
  const [wide,setWide] = useState(() => matchMedia('(min-width: 64rem)').matches)
  const [flat,setFlat] = useState(false)
  const [details,setDetails] = useState<RecruitmentSample>()
  const fallback = useCallback(()=>setFlat(true), [])
  useEffect(() => {
    const screen = matchMedia('(min-width: 64rem)')
    const resize = () => setWide(screen.matches)
    screen.addEventListener('change',resize)
    return () => screen.removeEventListener('change',resize)
  }, [])
  const params = new URLSearchParams({stage,nature,role,skill,source,level,page:String(page)}).toString()
  const {data: response,loading,error: loadError,reload} = useList<View>('kg/explorer/employment?'+params)
  const data = response?.ready ? response : undefined
  const error = loading ? '' : loadError ? '图谱暂时无法加载' : !data ? '图谱暂未就绪' : ''
  const reverse = stage==='skill_jds' || stage==='skill_roles'
  const primary = primaryFor(current)
  const path = reverse ? stage : 'nature'
  const showMap = !flat && (!showList || wide)
  const hasPage = (stage==='postings' || stage==='skill_jds') && data && data.pages>1
  const types = useMemo(()=>Array.from(new Set(data?.nodes.map(n=>n.type))),[data])
  const populated = data?.nodes.some(n=>n.type===primary)
  const hint = stage==='skill_roles' && !skill ? '选择技能，查看需要它的岗位方向' : hints[primary]

  function reset() { setSource('');setLevel('');setTrail([start]) }
  function back() { setTrail(list=>list.length>1 ? list.slice(0,-1) : list) }
  function update(changes: Partial<Step>) {
    setTrail(list=>[...list.slice(0,-1), {...list[list.length-1], ...changes}])
  }
  function push(changes: Partial<Step>) {
    setTrail(list=>[...list,{...current, page:1, ...changes}])
  }
  function pick(id:string) {
    if (loading || error) return
    const n = data?.nodes.find(item=>item.id===id)
    if (!n) return
    if (n.recruitment) { setDetails(n.recruitment); return }
    if (n.type==='Nature') {
      if (stage==='roles') back()
      else push({stage:'roles',nature:n.name})
    } else if (n.type==='Cluster') {
      if (role && n.name===role) {
        if (stage==='postings' && skill) back()
        else if (stage==='postings') update({stage:'skills',page:1})
        else update({stage:'postings',page:1})
      } else push({stage:'skills',role:n.name,skill:'',skillName:''})
    } else if (n.type==='Skill') {
      if (skill===id) { back(); return }
      if (reverse) push({skill:id,skillName:n.name})
      else if (stage==='postings' && skill) update({skill:id,skillName:n.name,page:1})
      else push({stage:'postings',skill:id,skillName:n.name})
    }
  }
  function filters(field:'source'|'level',value:string) {
    if (field==='source') setSource(value)
    else setLevel(value)
    setTrail(list=>list.map(entry=>({...entry,page:1})))
  }
  const title = [nature,role,skillName].filter(Boolean).join(' / ')
  const valid = !loading && !error
  return <div className="kg-workspace" onKeyDown={event=>{
    if (event.key==='Escape' && !details && showList) setShowList(false)
  }}>
    <header>
      <h1><Network size={17}/>岗位图谱</h1>
      <span role="status" aria-live="polite">{error ? '加载失败' : !data ? '正在读取招聘' :
        <span className="xt-stat" key={data.postings}>{data.postings.toLocaleString()} 条招聘</span>}</span>
      {data?.updated_at && <time className="kg-date">更新于 {new Date(data.updated_at).toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai'})}</time>}
      <button disabled={loading} onClick={reload}><RotateCcw size={14} className={loading?'animate-spin':''}/>刷新</button>
    </header>
    <div className="kg-filters">
      <nav aria-label="岗位图谱视图">{paths.map(([id,label])=>
        <button key={id} aria-current={id===path ? 'page' : undefined}
          onClick={()=>setTrail([{...start,stage:id}])}>{label}</button>)}</nav>
      <div>
        {(source || (data?.choices?.sources.length || 0)>1) && <select aria-label="招聘来源" value={source} onChange={e=>filters('source',e.target.value)}>
          <option value="">全部来源</option>{data?.choices.sources.map(s=><option key={s}>{s}</option>)}
        </select>}
        <select aria-label="岗位级别" value={level} onChange={e=>filters('level',e.target.value)}>
          <option value="">全部级别</option>{Object.entries(data?.choices?.levels || {}).map(([id,label])=><option key={id} value={id}>{label}</option>)}
        </select>
        {(source || level) && <button onClick={()=>{filters('source','');filters('level','')}}>清除筛选</button>}
      </div>
    </div>
    <section className="kg-frame">
      <div className="kg-path">
        {!flat && <button onClick={()=>setShowList(v=>!v)} aria-expanded={showList}><Layers size={15}/>{showList?'收起目录':'节点目录'}</button>}
        {trail.length>1 && <button onClick={back}><ArrowLeft size={14}/>上一步</button>}
        <strong>{title || hint}</strong>
        {role && !skill && <div role="group" aria-label="岗位展示内容">{([['skills','岗位技能'],['postings','岗位招聘']] as const).map(([id,name])=>
          <button key={id} aria-pressed={stage===id} onClick={()=>{if (stage!==id) update({stage:id,page:1})}}>{name}</button>)}</div>}
        {skill && <button onClick={back}><X size={13}/>{reverse?'重选技能':'清除技能'}</button>}
        {hasPage && !error && <div className="kg-pages">
          <button disabled={loading || data.page<=1} onClick={()=>update({page:data.page-1})}>上一页</button>
          <span>{data.page} / {data.pages}</span>
          <button disabled={loading || data.page>=data.pages} onClick={()=>update({page:data.page+1})}>下一页</button>
        </div>}
      </div>
      <div className="kg-content" aria-busy={loading}>
        {data && !error && (populated || loading) && <div className="kg-panels" inert={loading}>
          {(showList || flat) && <NodeListPanel key={params} primary={primary} nodes={data.nodes} onSelect={pick}/>}
          {showMap && <JobGraphCanvas data={data} onSelect={pick} onUnavailable={fallback} suspended={loading || !!details}/>}
        </div>}
        {loading && <div role="status" className={'kg-state'+(data?' pending':'')}>正在读取岗位图谱…</div>}
        {(error || (valid && !populated)) && <div className="kg-state" role="status">
          {error || '暂时没有符合条件的招聘'}
          {error ? <button onClick={reload}>重试</button> :
            <button onClick={reset}>重置筛选，查看全部岗位</button>}
        </div>}
      </div>
      <footer>
        {showMap && <div aria-label="节点颜色图例">{types.map(type=><span key={type}><i style={{background:kind[type].color}}/>{kind[type].name}</span>)}</div>}
        <span>{flat ? '已切换为列表，可继续查看全部岗位。' : title ? hint : showMap ? '拖动旋转，滚轮或双指缩放' : hint}</span>
      </footer>
    </section>
    {details && <JobEvidence item={details} close={()=>setDetails(undefined)}/>}
  </div>
}

function JobEvidence({item,close}:{item:RecruitmentSample;close:()=>void}) {
  const url = website(item.source_url)
  const quotes = item.skills?.filter(s=>s.status==='body_quote' && s.quote) || []
  const tags = item.skills?.filter(s=>s.status==='list_tag') || []
  return <Panel title={item.title || '招聘详情'} onClose={close}>
    <div className="kg-evidence">
      <strong>{[item.company,item.city,item.experience,item.education].filter(Boolean).join(' · ')}</strong>
      {quotes.length>0 && <section><h3>招聘原文中的技能</h3>{quotes.map(s=><p key={s.id}><strong>{s.name}</strong>　{s.quote}</p>)}</section>}
      {tags.length>0 && <p>招聘方标注的技能　{tags.map(s=>s.name).join('、')}</p>}
      {item.description && <details open={!quotes.length}><summary>职位描述</summary><p>{item.description}</p></details>}
      {url ? <a href={url} target="_blank" rel="noopener noreferrer">{item.source || '招聘来源'} · 查看原文<ExternalLink size={16}/></a> : <p>{item.source} · 暂无原文链接</p>}
    </div>
  </Panel>
}
