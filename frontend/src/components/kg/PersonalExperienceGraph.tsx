import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Vector3 } from 'three'
import { mountOrbit, type Orbit } from './orbit'
import { Expand, Pause, Play, RotateCcw, RefreshCw, ArrowUpRight, Plus, Minus } from 'lucide-react'
import { kgApi } from './api'
import './PersonalExperienceGraph.css'

type Kind = 'person' | 'project' | 'work' | 'skill'
interface GraphNode {
  id: string; kind: Kind; name: string; description?: string; role?: string
  startDate?: string; endDate?: string; current?: boolean; highlights?: string[]
  evidenceIds?: string[]; experienceIds?: string[]; source?: string; selfDeclared?: boolean
}
interface GraphEdge { id: string; source: string; target: string; kind: string; label: string; evidenceId?: string }
interface Evidence { id: string; experienceId: string; skillId: string; quote: string; basis: string; source: string }
export interface PersonalGraphData {
  nodes: GraphNode[]; edges: GraphEdge[]; evidence: Evidence[]
  sourceResume: { id: number | null; title: string; ai_generated?: boolean; updatedAt?: string }
  summary: { experiences: number; skills: number; supportedSkills: number; unlinkedSkills: number }
  notice: string
}
const KIND_NAME: Record<Kind, string> = { person: '个人', project: '项目经历', work: '工作经历', skill: '技术' }
const PALETTE = [0x8bc8d7, 0xf2bc51, 0xc0afe8]
const PERSON_COLOR = 0xffd77e

/** Production uses only the authenticated API; no demo or random fallback data. */
export default function PersonalExperienceGraph({ onOpenResume }: { onOpenResume: () => void }) {
  const [data, setData] = useState<PersonalGraphData | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [version, setVersion] = useState(0)
  const [selected, setSelected] = useState('person')
  const [filter, setFilter] = useState('all')
  const [expanded, setExpanded] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [fallback, setFallback] = useState(false)
  const [compact, setCompact] = useState(() => window.innerWidth < 760)
  useEffect(() => {
    const media = matchMedia('(max-width: 759px)')
    const update = () => setCompact(media.matches)
    media.addEventListener('change', update);return () => media.removeEventListener('change', update)
  }, [])
  const shell = useRef<HTMLElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const sceneActions = useRef<Orbit | null>(null)
  const active = useRef(selected)
  const select = useCallback((id:string) => {
    sceneActions.current?.rotate(false)
    setSelected(id)
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError('')
    kgApi.personalGraph(controller.signal).then((value: PersonalGraphData) => {
      if (controller.signal.aborted) return
      setData(value)
      setSelected(id => value.nodes.some(node => node.id===id) ? id : 'person')
    }).catch(() => {
      if (!controller.signal.aborted) setError('暂时无法读取经历图谱，请重试。')
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false)
    })
    return () => controller.abort()
  }, [version])
  useEffect(() => {
    const detail = shell.current?.querySelector('.peg-detail')
    if (detail) detail.scrollTop = 0
  }, [selected])
  useEffect(() => { active.current = selected; sceneActions.current?.refresh() }, [selected])

  const visible = useMemo(() => {
    if (!data) return { nodes: [], edges: [], total: 0 }
    let experiences = data.nodes.filter(n => n.kind === 'project' || n.kind === 'work')
    if (filter !== 'all') experiences = experiences.filter(n => n.kind === filter)
    const allExperienceIds = new Set(experiences.map(n => n.id))
    const eligibleSkills = new Set(data.edges.filter(e => allExperienceIds.has(e.source)).map(e => e.target))
    const total = 1 + experiences.length + data.nodes.filter(n => n.kind === 'skill' && (eligibleSkills.has(n.id) || (experiences.length === 0 && filter === 'all'))).length
    experiences = experiences.slice(0, expanded ? 8 : compact ? 3 : 4)
    const ids = new Set(experiences.map(n => n.id))
    const connectedSkills = new Set(data.edges.filter(e => ids.has(e.source)).map(e => e.target))
    let skills = data.nodes.filter(n => n.kind === 'skill' && (connectedSkills.has(n.id) || (experiences.length === 0 && filter === 'all')))
    skills = skills.slice(0, expanded ? (compact ? 16 : 24) : compact ? 8 : 12)
    const nodes = [...data.nodes.filter(n => n.kind === 'person'), ...experiences, ...skills]
    if (selected !== 'person' && !nodes.some(n => n.id === selected)) {
      const chosen = data.nodes.find(n => n.id === selected)
      if (chosen) {
        nodes.push(chosen)
        for (const id of chosen.experienceIds || []) {
          const related = data.nodes.find(n => n.id === id)
          if (related && !nodes.some(n => n.id === id)) nodes.push(related)
        }
      }
    }
    const included = new Set(nodes.map(n => n.id))
    return { nodes, edges: data.edges.filter(e => included.has(e.source) && included.has(e.target)), total }
  }, [data, expanded, filter, selected, compact])

  // Keep a stable scene while selecting its existing nodes.
  const sceneKey = visible.nodes.map(n => n.id).join('|')
  useEffect(() => {
    const host = viewport.current
    if (!host || !data || data.nodes.length <= 1) return
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    if (!ctx) { setFallback(true); return }
    setFallback(false)
    canvas.style.cssText = 'width:100%;height:100%;cursor:grab;'
    canvas.setAttribute('role','img')
    canvas.setAttribute('aria-label','个人、经历与技术三维图谱，下方列表可选择所有节点')
    host.prepend(canvas)
    const positions = new Map<string, Vector3>()
    const experiences = visible.nodes.filter(n => n.kind === 'project' || n.kind === 'work')
    const skills = visible.nodes.filter(n => n.kind === 'skill')
    // Each skill branches from its source experience. Shared skills sit between branches.
    const colors = new Map<string, number>([['person', PERSON_COLOR]])
    positions.set('person', new Vector3(0, 0, 0))
    experiences.forEach((n, i) => {
      const angle = Math.PI * .78 - i * Math.PI * 2 / Math.max(1, experiences.length)
      positions.set(n.id, new Vector3(Math.cos(angle) * 23, Math.sin(angle) * 22, i % 2 ? -8 : 8))
      colors.set(n.id, PALETTE[i % PALETTE.length])
    })
    const owners = new Map<string, string>()
    for (const n of skills) {
      const linked = experiences.filter(e => n.experienceIds?.includes(e.id))
      owners.set(n.id, linked.length === 1 ? linked[0].id : 'shared')
    }
    for (const n of skills) {
      const owner = owners.get(n.id)!
      const peers = skills.filter(x => owners.get(x.id) === owner), i = peers.indexOf(n)
      if (owner !== 'shared') {
        const center = positions.get(owner)!, base = Math.atan2(center.y, center.x)
        const angle = base + (i - (peers.length - 1) / 2) * Math.min(.46, 2.1 / Math.max(1, peers.length - 1))
        const radius = 36 + (i % 2) * 5
        positions.set(n.id, new Vector3(Math.cos(angle) * radius, Math.sin(angle) * radius, (i % 3 - 1) * 14))
        colors.set(n.id, colors.get(owner)!)
      } else {
        const angle = Math.PI / 2 + i * 2.399963229728653
        positions.set(n.id, new Vector3(Math.cos(angle) * 32, Math.sin(angle) * 32, i % 2 ? -24 : 24))
        colors.set(n.id, PALETTE[2])
      }
    }
    const labelLayer=document.createElement('div')
    labelLayer.className='peg-labels'
    host.append(labelLayer)
    const entries=visible.nodes.map(node=>{
      const label=document.createElement('button')
      const color='#'+colors.get(node.id)!.toString(16).padStart(6,'0')
      label.type='button'
      label.className='peg-label'
      label.textContent=node.name
      label.title=node.name
      label.style.setProperty('--node-color', color)
      label.dataset.nodeId=node.id
      label.dataset.kind=node.kind
      label.onclick=()=>select(node.id)
      labelLayer.append(label)
      return {node,label,color,pos:positions.get(node.id)!.multiplyScalar(.026),x:0,y:0,z:0,w:0,h:0,index:0}
    })
    const byId=new Map(entries.map(entry=>[entry.node.id,entry]))
    const links=visible.edges.map(({source,target})=>({a:byId.get(source)!,b:byId.get(target)!}))
    const projected=new Vector3()
    let width=0,height=0
    const offsets=[[0,1],[0,-1],[1,0],[-1,0],[1,1],[-1,1],[1,-1],[-1,-1],[0,2],[0,-2]]
    const orbit=mountOrbit(canvas,ctx,{
      resize(w,h) {
        width=w; height=h
        for (const entry of entries) {
          entry.w=entry.label.offsetWidth
          entry.h=entry.label.offsetHeight
          entry.index=0
        }
      },
      draw(matrix,camera,zoom) {
        const current=active.current
        const linked=new Set([current])
        const distance=camera.position.length()
        for (const item of entries) {
          projected.copy(item.pos).applyMatrix4(matrix)
          item.x=(.5 + projected.x*.45)*width
          item.y=(.5 - projected.y*.43)*height
          item.z=item.pos.dot(camera.position)/distance
        }
        for (const {a,b} of links) {
          const focus=a.node.id===current || b.node.id===current
          if (focus) { linked.add(a.node.id); linked.add(b.node.id) }
          ctx.strokeStyle=a.node.id==='person' ? b.color : a.color
          ctx.lineWidth=focus?1.45:1
          ctx.globalAlpha=focus ? .8 : current==='person' ? .46 : .12
          ctx.beginPath()
          ctx.moveTo(a.x,a.y)
          ctx.quadraticCurveTo((a.x+b.x)*.54-width*.04,(a.y+b.y)*.54-height*.04,b.x,b.y)
          ctx.stroke()
        }
        for (const item of entries) {
          const {x,y,color,node}=item
          const r=(node.kind==='person'?10:node.kind==='skill'?4.5:7)*Math.sqrt(zoom)*(1+.15*item.z)
          ctx.fillStyle=color
          ctx.globalAlpha=current==='person' || linked.has(node.id)?1:.36
          ctx.beginPath()
          if (node.kind==='person') ctx.rect(x-r,y-r,r*2,r*2)
          else if (node.kind==='skill') ctx.arc(x,y,r,0,Math.PI*2)
          else { ctx.moveTo(x,y-r);ctx.lineTo(x+r,y);ctx.lineTo(x,y+r);ctx.lineTo(x-r,y);ctx.closePath() }
          ctx.fill()
          if (node.id===current) {
            ctx.strokeStyle=color;ctx.globalAlpha=.5;ctx.lineWidth=1.25
            ctx.beginPath();ctx.arc(x,y,r+5,0,Math.PI*2);ctx.stroke()
          }
        }
        // Stable placements survive small camera movements. Prioritize the selected
        // item and leave crowded labels in the complete keyboard-accessible list.
        const occupied:{x:number;y:number;w:number;h:number}[]=[]
        const rank=(e:typeof entries[number])=>e.node.id===current?-1:e.node.kind==='skill'?1:0
        for (const item of [...entries].sort((a,b)=>rank(a)-rank(b))) {
          const {x,y,label,node,w,h}=item
          const chosen=node.id===current
          if (label.getAttribute('aria-pressed')!==String(chosen)) label.setAttribute('aria-pressed',String(chosen))
          let placed=false
          for (let turn=0; turn<offsets.length; turn++) {
            const index=(turn+item.index)%offsets.length
            const [dx,dy]=offsets[index]
            const left=Math.round(x-w/2+dx*(w/2+15))
            const top=Math.round(y-h/2+dy*(h/2+(chosen || node.id==='person'?21:14)))
            if (left<4 || top<4 || left+w>width-4 || top+h>height-4) continue
            if (occupied.some(b=>left<b.x+b.w+4 && left+w>b.x-4 && top<b.y+b.h+4 && top+h>b.y-4)) continue
            if (!chosen && entries.some(b=>b!==item && b.x>left-7 && b.x<left+w+7 && b.y>top-7 && b.y<top+h+7)) continue
            occupied.push({x:left,y:top,w,h})
            item.index=index
            label.style.transform=`translate(${left}px,${top}px)`
            ctx.globalAlpha=.36;ctx.strokeStyle=item.color;ctx.lineWidth=1
            ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(left+w/2,top+h/2);ctx.stroke()
            placed=true
            break
          }
          label.style.visibility=placed?'visible':'hidden'
        }
        ctx.globalAlpha=1
        host.dataset.frames=String(Number(host.dataset.frames || 0)+1)
      },
      pick(x,y,touch) {
        let picked=-1, closest=touch?19:13
        entries.forEach((item,i)=>{
          const dist=Math.hypot(item.x-x,item.y-y)
          if (dist<closest) { picked=i;closest=dist }
        })
        return picked
      },
      select: index=>select(entries[index].node.id),
      playing:setPlaying,
      reset:()=>{entries.forEach(entry=>{entry.index=0});select('person')},
    })
    setPlaying(false)
    sceneActions.current=orbit
    host.dataset.ready='true'
    return () => {
      orbit.dispose()
      sceneActions.current=null
      canvas.remove()
      labelLayer.remove()
      delete host.dataset.ready
    }
    // Rebuild only for updated evidence or membership. Keep the camera while refreshing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sceneKey, data, select])

  const chosen = data?.nodes.find(n => n.id === selected) || data?.nodes[0]
  const proofs = data?.evidence.filter(e => e.experienceId === selected || e.skillId === selected) || []
  const related = data?.nodes.filter(n => n.id !== selected && (selected !== 'person' || n.kind !== 'skill') && data.edges.some(e => (e.source === selected && e.target === n.id) || (e.target === selected && e.source === n.id))) || []
  const fullScreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(()=>{})
    else void shell.current?.requestFullscreen?.().catch(()=>{})
  }
  const enabled = !fallback && !!data && data.nodes.length>1
  const retry = () => { sceneActions.current?.rotate(false); setVersion(v=>v+1) }
  return <section ref={shell} className="peg-shell" data-theme="dark" aria-label="项目与技术图谱">
    <header className="peg-header"><div><h2>项目与技术能力图谱</h2><p className="peg-subtitle">拖动旋转 · 滚轮缩放 · 点击节点查看对应经历</p></div>
      <div className="peg-tools"><button onClick={retry} disabled={loading} aria-label="刷新图谱"><RefreshCw size={15} className={loading?'animate-spin':''}/></button>
        <button onClick={()=>sceneActions.current?.rotate(!playing)} disabled={!enabled} aria-label={playing?'暂停旋转':'开始旋转'} aria-pressed={playing}>{playing?<Pause size={15}/>:<Play size={15}/>}<span>{playing?'暂停旋转':'开始旋转'}</span></button>
        <button onClick={()=>sceneActions.current?.reset()} disabled={!enabled} aria-label="复位图谱"><RotateCcw size={15}/><span>复位</span></button>
        {document.fullscreenEnabled && <button onClick={fullScreen} aria-label="全屏图谱"><Expand size={15}/></button>}
      </div>
    </header>
    {!data && loading && <div className="peg-state peg-loading" role="status">正在读取你的经历与技术关系…</div>}
    {error && <div className={data?'peg-refresh':'peg-state'} role="alert">
      {data?'暂时无法更新，保留上次读取的经历与技术。':error}
      <button onClick={retry} disabled={loading}>重新读取</button>
    </div>}
    {data && <>
      <div className="peg-summary"><span>{data.summary.experiences} 段经历</span><span>{data.summary.skills} 项技术</span><span>{data.summary.supportedSkills} 项有经历关联</span><span className="peg-source">{data.sourceResume.id ? `来自：${data.sourceResume.title || '当前简历'}` : '来自个人资料与技能记录'}</span></div>
      {data.sourceResume.ai_generated && <p className="peg-source-warning">此简历含AI生成或润色内容，请核对原文；图谱不作为独立能力认证。</p>}
      {data.nodes.length === 1 ? <div className="peg-state">还没有可展示的经历或技术。<button onClick={onOpenResume}>去简历中心补充资料</button></div> : <>
        <div className="peg-body"><div className="peg-stage"><div ref={viewport} className="peg-viewport" aria-label="三维关系画布" />{fallback && <div className="peg-fallback">当前设备无法显示三维图谱，可通过下方列表查看所有经历与原文。</div>}{!fallback && <><div className="peg-stage-caption">拖动旋转 · 点选查看关联</div><div className="peg-zoom"><button onClick={() => sceneActions.current?.zoom(.85)} aria-label="放大图谱"><Plus size={15} /></button><button onClick={() => sceneActions.current?.zoom(1.18)} aria-label="缩小图谱"><Minus size={15} /></button></div></>}</div>
          <aside className="peg-detail" aria-live="polite"><p className="peg-kind">{chosen && KIND_NAME[chosen.kind]}</p><h3>{chosen?.name}</h3>{chosen?.role && <p className="peg-role">{chosen.role}</p>}
            {chosen?.startDate && <p className="peg-date">{chosen.startDate} — {chosen.current ? '至今' : chosen.endDate || '结束时间未提供'}</p>}
            <p className="peg-description">{chosen?.description || (chosen?.kind === 'skill' ? (proofs.length ? '以下经历的资料中包含这项技术。' : '这项技术存在于技能记录中，尚无明确的经历关联。') : '选择一段经历，查看它与技术之间的联系。')}</p>
            {chosen?.highlights?.map((h, i) => <p className="peg-highlight" key={i}>{h}</p>)}
            {related.length > 0 && <div className="peg-related"><h4>相关{chosen?.kind === 'skill' ? '经历' : chosen?.kind === 'person' ? '经历' : '技术'}</h4><div>{related.filter(n => n.kind !== 'person').map(n => <button key={n.id} onClick={() => select(n.id)}>{n.name}</button>)}</div></div>}
            {proofs.length > 0 && <div className="peg-proofs"><h4>原文依据 <span>{proofs.length}</span></h4>{proofs.map(p => <article key={p.id}><p className="peg-proof-label">{data.nodes.find(n => n.id === p.experienceId)?.name} · {p.basis}</p><blockquote>{p.quote}</blockquote><small>{p.source === 'profile' ? '个人资料' : '当前简历'}中的陈述，未经独立核实</small></article>)}</div>}
            <button className="peg-resume-link" onClick={onOpenResume}>打开简历中心 <ArrowUpRight size={14} /></button>
          </aside></div>
        <footer className="peg-footer"><div className="peg-filters">{[['all', '全部'], ['project', '项目'], ['work', '工作 / 实习']].filter(([k])=>k==='all'||filter===k||data.nodes.some(n=>n.kind===k)).map(([id, name]) => <button key={id} aria-pressed={filter === id} onClick={() => { setFilter(id);setSelected('person') }}>{name}</button>)}</div><div className="peg-legend"><span><i data-kind="person" />个人</span><span><i data-kind="project" />经历</span><span><i data-kind="skill" />技术</span></div></footer>
        <div className="peg-bottom"><p>{data.notice}{data.summary.unlinkedSkills > 0 ? ` ${data.summary.unlinkedSkills}项仅有技能记录，可在完整列表中查看。` : ''}{visible.nodes.length < data.nodes.length ? ' 更多内容可在完整列表中选择。' : ''}</p>{!expanded && visible.nodes.length < visible.total && <button onClick={() => setExpanded(true)}>展开更多节点（{visible.nodes.length}/{visible.total}）</button>}{expanded && <button onClick={() => { setExpanded(false);setSelected('person') }}>收起图面</button>}</div>
        <details className="peg-directory"><summary>查看全部经历与技术列表</summary><div>{data.nodes.filter(n => n.kind !== 'person').map(n => <button key={n.id} aria-pressed={selected === n.id} onClick={() => {
          setFilter('all')
          select(n.id)
          shell.current?.querySelector('.peg-detail')?.scrollIntoView({block:'nearest'})
        }}><span>{KIND_NAME[n.kind]}</span>{n.name}</button>)}</div></details>
      </>}
    </>}
  </section>
}
