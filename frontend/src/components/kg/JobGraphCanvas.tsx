import { useLayoutEffect, useRef, useState } from 'react'
import { Minus, Pause, Play, Plus, Scan } from 'lucide-react'
import { Vector3, type Matrix4, type PerspectiveCamera } from 'three'
import { mountOrbit, halfHeightAt, type Orbit } from './orbit'

export interface RecruitmentSample {
  posting_id: string
  title: string
  company?: string
  city?: string
  source: string
  source_url?: string
  experience?: string
  education?: string
  reference_time?: string
  time_basis?: string
  description?: string
  skills?: { id: string; name: string; status: string; quote?: string }[]
}
export interface GraphNode {
  id: string
  type: 'Nature' | 'Cluster' | 'Skill' | 'Recruitment'
  label?: string
  name?: string
  member_count?: number
  recruitment?: RecruitmentSample
}
export interface GraphData {
  nodes: GraphNode[]
  links: { source: string; target: string; type: string }[]
}

export const kind = {
  Nature: { name: '工作性质', color: '#40dfc4' },
  Cluster: { name: '岗位方向', color: '#ffc078' },
  Skill: { name: '技能', color: '#68c9ff' },
  Recruitment: { name: '企业招聘', color: '#f5a5cd' },
}

type Props = {
  data: GraphData
  onSelect: (id: string) => void
  onUnavailable: () => void
  suspended: boolean
}

interface Box { left: number; right: number; top: number; bottom: number; index: number }
const goldenAngle = Math.PI * (3 - Math.sqrt(5))

/** Keep the full graph in world coordinates, but draw text at screen resolution.
 * Every visible label participates in both collision checks and picking. */
export default function JobGraphCanvas({ data, onSelect, onUnavailable, suspended }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const actions = useRef<Orbit | null>(null)
  const [playing, setPlaying] = useState(false)
  const [hint, setHint] = useState<GraphNode | null>(null)
  const select = useRef(onSelect)
  useLayoutEffect(() => { select.current = onSelect })
  useLayoutEffect(() => { if (suspended) actions.current?.rotate(false) }, [suspended])

  useLayoutEffect(() => {
    const el = canvas.current!
    const ctx = el.getContext('2d')
    if (!ctx) { onUnavailable(); return }
    const projected = new Vector3()
    const isNature = data.nodes[0]?.type === 'Nature' && !data.links.length
    const dense = data.nodes.length > 68
    const total = isNature ? data.nodes.reduce((n,p)=>n+(p.member_count || 0),0) : 0
    const degree = new Map<string, number>()
    for (const { source, target } of data.links) {
      degree.set(source, (degree.get(source) || 0) + 1)
      degree.set(target, (degree.get(target) || 0) + 1)
    }
    const weight = (n: GraphNode) => (n.recruitment ? 1e6 : 0) + (n.member_count || 0) + (degree.get(n.id) || 0)
    const nodes = [...data.nodes].sort((a,b) => weight(b) - weight(a))
    // Place a single shared parent at the origin. Unrelated categories never get invented links.
    const hub = nodes.findIndex(n => data.links.length > 1 && degree.get(n.id) === data.links.length)
    if (hub > 0) nodes.unshift(...nodes.splice(hub,1))
    const points = nodes.map((node, i) => ({
      node, x: 0, y: 0, z: 0, r: 0, visible: false, width: 0, label: '', anchor: 0,
      pos: new Vector3(), center: !i && hub >= 0, color: kind[node.type].color,
    }))
    const lookup = new Map(points.map(p => [p.node.id, p]))
    const edges = data.links.flatMap(link => {
      const a = lookup.get(link.source), b = lookup.get(link.target)
      return a && b ? [{ a, b }] : []
    })
    let width = 0, height = 0, sx = 0, sy = 0
    let grid = false
    let over = -1
    const labels: Box[] = []
    const font = '600 13px system-ui, "Microsoft YaHei", sans-serif'
    const labelText = (n: GraphNode) => n.name || n.label || n.recruitment?.title || ''
    const resize = (w:number,h:number) => {
      width=w
      height=h
      ctx.font = font
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      sx = Math.max(40, Math.min((width - (isNature ? 128 : 60)) / 2, height * 1.08))
      sy = Math.max(42, height / 2 - (isNature ? 86 : 66))
      grid = isNature && (width < 640 || points.length < 5)
      const cols = width < 640 ? 2 : 4
      const rows = Math.ceil(points.length / cols)
      const skip = hub >= 0 ? 1 : 0
      points.forEach((p,i) => {
        const angle = (i - skip) * goldenAngle - Math.PI / 2
        const depth = Math.sin((i + 1) * 1.63) * .64
        const inner = dense && !skip ? .07 : dense ? .32 : .19
        const radius = p.center ? 0 : Math.sqrt((i+1-skip)/(points.length-skip))*(1-inner)+inner
        const z = p.center ? 0 : depth
        const scale = halfHeightAt(z)
        if (isNature && !grid) {
          const arc = (i + .5) * Math.PI * 2 / points.length - Math.PI / 2
          p.pos.set(.87*Math.cos(arc)*scale, .87*Math.sin(arc)*scale, z)
        } else if (isNature) {
          const row = Math.floor(i / cols)
          const line = Math.min(cols, points.length - row * cols)
          const x = ((i % cols) - (line - 1)/2) * (width/cols) * .91
          const y = (row - (rows-1)/2) * (height-90) / rows
          p.pos.set(x / sx * scale, -y / sy * scale, z)
        } else {
          p.pos.set(Math.cos(angle)*radius*scale, Math.sin(angle)*radius*scale, z)
        }
        let text = labelText(p.node)
        const max = Math.min(168, isNature ? width / cols - 14 : width - 32)
        while (text.length && ctx.measureText(text).width > max) text = text.slice(0,-1)
        if (text.length < labelText(p.node).length) text = text.slice(0,-1) + '…'
        p.label = text
        p.width = Math.ceil(ctx.measureText(text).width) + 14
        p.anchor = 0
      })
    }

    function draw(matrix:Matrix4,camera:PerspectiveCamera,zoom:number) {
      const c = ctx!
      const active = points[over]
      const distance = camera.position.length()
      for (const p of points) {
        projected.copy(p.pos).applyMatrix4(matrix)
        p.x = width / 2 + projected.x*sx
        p.y = height / 2 - projected.y*sy - (isNature ? 10 : 0)
        p.z = p.pos.dot(camera.position) / distance
        p.visible = projected.z <= 1 && projected.z >= -1 && p.x > -12 && p.x < width + 12 && p.y > -12 && p.y < height + 12
        const size = p.center ? 10 : isNature ? 8+Math.sqrt((p.node.member_count || 0)/Math.max(total,1))*(grid?9:22) : p.node.recruitment ? 6 : dense ? 2.65 : 5
        p.r = Math.max(1.6, Math.min(grid ? 17 : 28, size * Math.sqrt(zoom) * (1 + .17*p.z)))
      }

      for (const highlighted of active ? [false, true] : [false]) {
        c.beginPath()
        for (const {a,b} of edges) {
          if ((a===active || b===active) !== highlighted || (!a.visible && !b.visible)) continue
          c.moveTo(a.x,a.y); c.lineTo(b.x,b.y)
        }
        c.strokeStyle = highlighted ? '#9bf1e6' : '#9ccfff'
        c.lineWidth = highlighted ? 1.4 : .85
        c.globalAlpha = highlighted ? .82 : active ? .055 : dense ? .11 : .27
        c.stroke()
      }
      for (let i=points.length-1;i>=0;i--) {
        const p = points[i]
        if (!p.visible) continue
        const focus = p===active || p.center
        const radius = p.r + (p===active ? 2 : 0)
        c.fillStyle=p.color
        if (focus || !dense || i<18) {
          c.globalAlpha=focus ? .27 : .12
          c.beginPath(); c.arc(p.x,p.y,radius+5,0,Math.PI*2); c.fill()
        }
        c.globalAlpha=focus ? 1 : Math.max(.4, Math.min(.98,.77+.23*p.z))
        c.beginPath(); c.arc(p.x,p.y,radius,0,Math.PI*2); c.fill()
        if (radius > 4) {
          c.globalAlpha=.85
          c.beginPath(); c.arc(p.x,p.y,radius*.65,0,Math.PI*2)
          c.strokeStyle='#071429'; c.lineWidth=1.4; c.stroke()
        }
      }

      c.globalAlpha=1
      labels.length = 0
      const budget = Math.min(48, Math.max(8, Math.floor(width*height / 16000)))
      const count = Math.min(points.length, Math.ceil(budget * Math.max(1.5,zoom*zoom)))
      for (let j=-1;j<count && labels.length<budget;j++) {
        const index = j<0 ? over : j
        if (index<0 || j===over && j>=0) continue
        const p = points[index]
        if (!p.visible || !p.label) continue
        const dist = p.r + 18
        const h = isNature ? 36 : 22
        for (let attempt=0;attempt<4;attempt++) {
          const side = (p.anchor + attempt) % 4
          const x = Math.round(p.x + (side===2 ? 1 : side===3 ? -1 : 0)*(p.width/2 + p.r + 6))
          const y = Math.round(p.y + (side===0 ? 1 : side===1 ? -1 : 0)*(dist + (isNature ? 6 : 0)))
          const left=x-p.width/2, top=y-h/2, right=left+p.width,bottom=top+h
          if (left<5 || right>width-5 || top<6 || bottom>height-5 || (right>width-148 && top<52)) continue
          if (hub >= 0 && index !== 0 && Math.abs(points[0].x-x)<p.width/2+16 && Math.abs(points[0].y-y)<h/2+16) continue
          if (labels.some(b=>left<b.right+6 && right>b.left-6 && top<b.bottom+4 && bottom>b.top-4)) continue
          p.anchor=side
          labels.push({left,right,top,bottom,index})
          c.fillStyle = p===active ? '#1c4270' : 'rgba(10,24,46,.9)'
          c.beginPath()
          if (typeof c.roundRect === 'function') c.roundRect(left,top,p.width,h,6)
          else c.rect(left,top,p.width,h)
          c.fill()
          c.fillStyle = p===active || p.center ? p.color : '#e3effc'
          c.fillText(p.label,x,y+(isNature ? -7 : 0))
          if (isNature) {
            c.font='11px system-ui, sans-serif';c.fillStyle='#9bb3ca'
            c.fillText(`${(p.node.member_count || 0).toLocaleString()} 条招聘`,x,y+8)
            c.font=font
          }
          break
        }
      }
      if (isNature && !grid && total && zoom < 1.15) {
        const x=width/2, y=height/2-5
        if (!labels.some(b=>b.left<x+80 && b.right>x-80 && b.top<y+30 && b.bottom>y-30)
            && !points.some(p=>Math.abs(p.x-x)<88 && Math.abs(p.y-y)<38)) {
          c.fillStyle='#f1f7ff'; c.font='600 24px system-ui, sans-serif'
          c.fillText(total.toLocaleString(),x,y-8)
          c.fillStyle='#9bb3ca'; c.font='12px system-ui, sans-serif'
          c.fillText(`条招聘 · ${points.length} 类工作性质`,x,y+16)
          c.font=font
        }
      }
    }
    function pick(x:number, y:number, touch:boolean) {
      const hit=labels.find(b=>b.left<=x && b.right>=x && b.top<=y && b.bottom>=y)
      if (hit) return hit.index
      let best = -1, distance = Infinity
      points.forEach((p,i)=>{
        if (!p.visible) return
        const d = (x-p.x)**2+(y-p.y)**2
        if (d < distance && d < Math.max(p.r+7,touch?18:10)**2) {
          best=i; distance=d
        }
      })
      return best
    }
    function hover(index:number) {
      if (over===index) return
      over=index
      el.style.cursor = index>=0 ? 'pointer' : 'grab'
      setHint(points[index]?.node || null)
      actions.current?.refresh()
    }
    const orbit=mountOrbit(el,ctx,{
      resize,draw,pick,hover,
      select: index => select.current(nodes[index].id),
      playing: setPlaying,
      reset: () => points.forEach(p=>{p.anchor=0}),
    })
    actions.current=orbit
    setPlaying(false)
    setHint(null)
    return () => {
      actions.current=null
      orbit.dispose()
    }
  }, [data, onUnavailable])
  return <div className="kg-chart">
    <canvas ref={canvas} aria-label="三维岗位关系图，键盘操作可使用节点目录" role="img" />
    <div className="kg-tools">
      <button onClick={()=>actions.current?.zoom(.8)} aria-label="放大图谱" title="放大"><Plus/></button>
      <button onClick={()=>actions.current?.zoom(1.25)} aria-label="缩小图谱" title="缩小"><Minus/></button>
      <button onClick={()=>actions.current?.reset()} aria-label="复位图谱" title="复位"><Scan/></button>
      <button onClick={()=>actions.current?.rotate(!playing)} aria-pressed={playing} aria-label={playing?'暂停旋转':'开始旋转'} title={playing?'暂停旋转':'开始旋转'}>{playing?<Pause/>:<Play/>}</button>
    </div>
    {hint && !suspended && <div className="kg-tip">{hint.recruitment?.title || hint.name}
      <span>{hint.recruitment ? [hint.recruitment.company,hint.recruitment.city].filter(Boolean).join(' · ') :
        hint.member_count ? `${hint.member_count} 条相关招聘` : kind[hint.type].name}</span>
    </div>}
  </div>
}
