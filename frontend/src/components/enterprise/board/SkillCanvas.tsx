import { useEffect, useMemo, useRef, useState } from 'react'
import ForceGraph2D, { type ForceGraphMethods } from 'react-force-graph-2d'
import { Maximize2, Minus, MousePointer2, Plus } from 'lucide-react'

import { fieldColor, type SkillNode, type SkillLink } from './SkillNetwork'

interface Props {
  nodes: SkillNode[]
  links: SkillLink[]
  selected?: string
  onSelect: (name: string) => void
  theme: 'light' | 'dark'
  height?: number
}

const MIN_SCALE = .4
const MAX_SCALE = 6

function zoom(graph: ForceGraphMethods<SkillNode, SkillLink> | undefined, factor: number, event?: WheelEvent) {
  if (!graph) return
  const old = graph.zoom()
  const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, old * factor))
  if (old === next) return
  const center = graph.centerAt()
  const point = event ? graph.screen2GraphCoords(event.offsetX, event.offsetY) : center
  graph.zoom(next)
  if (event) graph.centerAt(
    point.x + (center.x - point.x) * old / next,
    point.y + (center.y - point.y) * old / next,
  )
}

export default function SkillCanvas({ nodes, links, selected, onSelect, theme, height = 440 }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const fgRef = useRef<ForceGraphMethods<SkillNode, SkillLink> | undefined>(undefined)
  const [width, setWidth] = useState(0)
  const [hover, setHover] = useState<SkillNode | null>(null)
  const [visible, setVisible] = useState(false)

  const data = useMemo(() => ({
    nodes: nodes.map(n => ({ ...n })),
    links: links.map(l => ({ ...l })),
  }), [nodes, links])

  const [settled, setSettled] = useState<typeof data>()
  const neighbors = useMemo(() => {
    const names = new Set<string>()
    for (const link of links) {
      const a = typeof link.source === 'string' ? link.source : link.source.id
      const b = typeof link.target === 'string' ? link.target : link.target.id
      if (a === selected) names.add(b)
      if (b === selected) names.add(a)
    }
    return names
  }, [links, selected])

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const size = new ResizeObserver(() => setWidth(el.clientWidth))
    const view = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting))
    view.observe(el)
    size.observe(el)
    const wheel = (event: WheelEvent) => {
      if (!(event.ctrlKey || event.metaKey) || !(event.target instanceof HTMLCanvasElement)) return
      event.preventDefault()
      const dy = event.deltaY * (event.deltaMode === 0 ? 1 : event.deltaMode === 1 ? 16 : el.clientHeight)
      zoom(fgRef.current, Math.exp(-Math.max(-.32, Math.min(.32, dy * .002))), event)
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => {
      size.disconnect()
      view.disconnect()
      el.removeEventListener('wheel', wheel)
    }
  }, [])

  useEffect(() => {
    if (!width) return
    const graph = fgRef.current
    if (visible) graph?.resumeAnimation()
    else graph?.pauseAnimation()
  }, [visible, width])

  useEffect(() => {
    if (!width || settled !== data) return
    const id = requestAnimationFrame(() => fgRef.current?.zoomToFit(0, 42))
    return () => cancelAnimationFrame(id)
  }, [data, width, height, settled])

  const max = Math.max(...nodes.map(n => n.value), 1)
  const linkEndId = (end: string | SkillNode) => (typeof end === 'object' ? end.id : end)

  const nodeRadius = (node: SkillNode) => 4 + Math.sqrt((node.value || 1) / max) * 6

  const drawNode = (node: SkillNode, ctx: CanvasRenderingContext2D, globalScale: number) => {
    if (!Number.isFinite(node.x) || !Number.isFinite(node.y)) return
    const r = nodeRadius(node)
    const active = node.id === selected || node.id === hover?.id
    const dim = selected && !active && !neighbors.has(node.id)
    ctx.beginPath()
    ctx.arc(node.x!, node.y!, r, 0, Math.PI * 2)
    ctx.fillStyle = fieldColor(node.field)
    ctx.globalAlpha = dim && !active ? 0.20 : 0.92
    ctx.fill()
    ctx.globalAlpha = 1
    if (active) {
      ctx.lineWidth = 2 / globalScale
      ctx.strokeStyle = theme === 'dark' ? '#f8fafc' : '#0f172a'
      ctx.stroke()
    }
  }

  // Draw labels last. Keep the selected skill readable even among tightly spaced nodes.
  const labelNodes = (ctx: CanvasRenderingContext2D, scale: number) => {
    const candidates = data.nodes.filter(n => n.id === selected || neighbors.has(n.id))
      .sort((a, b) => Number(b.id === selected) - Number(a.id === selected) || b.value - a.value)
    const regions: { x: number; y: number; half: number }[] = []
    const size = 12 / scale
    ctx.save()
    ctx.font = `600 ${size}px system-ui, sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'top'
    ctx.lineWidth = 4 / scale
    ctx.lineJoin = 'round'
    ctx.strokeStyle = theme === 'dark' ? '#12151f' : '#fafbff'
    ctx.fillStyle = theme === 'dark' ? '#e2e8f0' : '#1e293b'
    for (const node of candidates) {
      if (regions.length >= (width < 540 ? 4 : 8)) break
      if (node.x == null || node.y == null || !Number.isFinite(node.x + node.y + scale)) continue
      const { x } = node
      const y = node.y + nodeRadius(node) + 4 / scale
      const half = ctx.measureText(node.name).width / 2 + 4 / scale
      if (regions.some(b => Math.abs(b.x - x) < b.half + half && Math.abs(b.y - y) < size * 1.45)) continue
      if (node.id !== selected && data.nodes.some(other =>
        other !== node && other.x != null && other.y != null &&
        Math.abs(other.x - x) < half + nodeRadius(other) &&
        Math.abs(other.y - y - size / 2) < size * .65 + nodeRadius(other))) continue
      ctx.strokeText(node.name, x, y)
      ctx.fillText(node.name, x, y)
      regions.push({ x, y, half })
    }
    ctx.restore()
  }

  const linkColor = (link: SkillLink) => {
    const base = theme === 'dark' ? 'rgba(148,163,184,0.15)' : 'rgba(100,116,139,0.15)'
    if (!selected) return base
    const sid = linkEndId(link.source)
    const tid = linkEndId(link.target)
    return sid === selected || tid === selected ? 'rgba(109,94,252,0.55)' : base
  }

  const hoverNode = hover ? (
    <div className="pointer-events-none absolute left-3 top-14 max-w-[calc(100%-1.5rem)] z-10 rounded-lg border px-3 py-2 text-xs shadow-lg backdrop-blur"
      style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}>
      <p className="font-bold" style={{ color: 'var(--color-on-surface)' }}>{hover.name}</p>
      <p className="mt-1" style={{ color: 'var(--color-on-surface-variant)' }}>
        需求 {hover.value} 个岗位 · {hover.field}
      </p>
      <p style={{ color: 'var(--color-on-surface-variant)' }}>
        薪资中位 {hover.median_salary_k != null ? `${hover.median_salary_k}K` : '样本不足'}
        {hover.premium_pct != null && (
          <span style={{ color: hover.premium_pct >= 0 ? 'var(--accent-green)' : 'var(--accent-red)' }}>
            {' '}· {hover.premium_pct >= 0 ? '+' : ''}{hover.premium_pct}%
          </span>
        )}
      </p>
    </div>
  ) : null

  return (
    <div ref={wrapRef} className="relative w-full overflow-hidden rounded-xl border"
      style={{
        height,
        borderColor: 'var(--color-outline-variant)',
        background: theme === 'dark'
          ? 'radial-gradient(circle at 50% 40%, rgba(109,94,252,0.12), transparent 62%), #12151f'
          : 'radial-gradient(circle at 50% 40%, rgba(109,94,252,0.07), transparent 62%), #fafbff',
      }}>
      {hoverNode}
      <div className="xt-skill-zoom absolute right-2 top-2 z-10 flex items-center gap-1">
        <button aria-label="缩小关系图" onClick={() => zoom(fgRef.current, .8)}><Minus size={16} /></button>
        <button aria-label="放大关系图" onClick={() => zoom(fgRef.current, 1.25)}><Plus size={16} /></button>
        <button onClick={() => fgRef.current?.zoomToFit(0, 42)}><Maximize2 size={13} /> 适配</button>
      </div>
      {width > 0 && <ForceGraph2D<SkillNode, SkillLink>
        ref={fgRef}
        graphData={data}
        width={width}
        height={height}
        backgroundColor="transparent"
        onEngineStop={() => setSettled(data)}
        cooldownTicks={0}
        warmupTicks={100}
        onRenderFramePost={labelNodes}
        enableZoomInteraction={false}
        minZoom={MIN_SCALE}
        maxZoom={MAX_SCALE}
        nodeRelSize={4}
        nodeLabel={() => ''}
        linkColor={linkColor}
        linkWidth={(link: SkillLink) => 0.35 + Math.min(2.3, (link.weight || 0) / 11)}
        nodeCanvasObject={(node: SkillNode, ctx: CanvasRenderingContext2D, scale: number) => drawNode(node, ctx, scale)}
        nodePointerAreaPaint={(node: SkillNode, color: string, ctx: CanvasRenderingContext2D) => {
          if (!Number.isFinite(node.x) || !Number.isFinite(node.y)) return
          ctx.fillStyle = color
          ctx.beginPath()
          ctx.arc(node.x!, node.y!, nodeRadius(node) + 4, 0, Math.PI * 2)
          ctx.fill()
        }}
        onNodeHover={node => setHover(node)}
        onNodeClick={(node: SkillNode) => onSelect(node.name)}
      />}
      <div className="pointer-events-none absolute bottom-2 left-3 flex items-center gap-2 text-xs"
        style={{ color: 'var(--color-on-surface-variant)' }}>
        <MousePointer2 className="h-3 w-3" />
        点选技能查看关联，双指或按住 Ctrl 滚动缩放。
      </div>
    </div>
  )
}
