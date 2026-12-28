/**
 * MarketGraph2D — 企业端岗位图谱二维力导向图
 *
 * 读法(与页面顶部常驻图例一致):
 *   紫圆 = 本公司在招岗位;青圆 = 岗位要求技能,圆越大市场越热
 *   技能外环:绿 = 近半年需求上升,红 = 下降
 *
 * 交互:
 *   hover  — 显示市场数据 tooltip
 *   点击   — 进入 focus+context:聚焦节点及其邻居高亮,其余淡化但保留位置(不做布局跳动)
 *   空白   — 退出聚焦
 *   工具栏 — 通过 ref 暴露 fit()
 */
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { animate } from 'framer-motion'
import { useTheme } from '../ThemeProvider'
import ForceGraph2D from 'react-force-graph-2d'
import { forceCollide } from 'd3-force'

export interface MarketNode {
  id: string
  type: 'OwnJob' | 'Skill'
  label: string
  salary_min_k?: number | null
  salary_max_k?: number | null
  market_p25_k?: number | null
  market_p50_k?: number | null
  market_p75_k?: number | null
  bench_count?: number
  candidate_count?: number
  market_percentile?: number | null
  shortage_skills?: number
  skills?: string[]
  demand?: number
  supply?: number
  hot_score?: number | null
  market_avg_salary_k?: number | null
  added?: number
  removed?: number
  net?: number
  x?: number
  y?: number
}

export interface MarketLink {
  source: string | MarketNode
  target: string | MarketNode
  type: string
}

export interface MarketGraphData {
  nodes: MarketNode[]
  links: MarketLink[]
}

export interface MarketGraphHandle {
  fit: () => void
}

interface Props {
  data: MarketGraphData
  selectedId?: string
  onSelect: (id?: string) => void
}

const palette = (host: HTMLElement) => {
  const css = getComputedStyle(host)
  const read = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback
  return {
    job: read('--ent-job', '#5b4bd6'), skill: read('--ent-skill', '#0e7490'),
    up: read('--accent-green', '#047857'), down: read('--accent-red', '#be123c'),
    label: read('--color-on-surface', '#171a26'), link: read('--color-outline', '#7b8194'),
    halo: read('--color-background', '#f6f7fb'),
  }
}

const withAlpha = (hex: string, alpha: number) => {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return hex
  const n = parseInt(hex.slice(1), 16)
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`
}

const linkEndId = (end: string | MarketNode) => (typeof end === 'object' ? end.id : end)

const MarketGraph2D = forwardRef<MarketGraphHandle, Props>(function MarketGraph2D(
  { data, selectedId, onSelect },
  ref,
) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const fgRef = useRef<any>(null)
  const fittedRef = useRef(false)
  const camera = useRef<{ stop: () => void } | null>(null)
  const { theme } = useTheme()
  const [colors, setColors] = useState(() => palette(document.documentElement))
  const [reduce, setReduce] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [size, setSize] = useState({ w: 800, h: 480 })
  const [hoverNode, setHoverNode] = useState<MarketNode | null>(null)
  const tip = useRef<HTMLDivElement>(null)
  const mouse = useRef({ x: 0, y: 0 })

  const stopCamera = () => {
    camera.current?.stop()
    camera.current = null
  }
  const interrupt = () => {
    fittedRef.current = true
    stopCamera()
  }
  const moveCamera = (x: number, y: number, k: number, smooth: boolean) => {
    const fg = fgRef.current
    if (!fg || ![x, y, k].every(Number.isFinite)) return
    interrupt()
    const from = fg.centerAt()
    const zoom = fg.zoom()
    const update = (progress: number) => {
      fg.zoom(zoom + (k - zoom) * progress, 0)
      fg.centerAt(from.x + (x - from.x) * progress, from.y + (y - from.y) * progress, 0)
    }
    if (reduce || !smooth || !from) {
      fg.zoom(k, 0)
      fg.centerAt(x, y, 0)
    } else {
      camera.current = animate(0, 1, { duration: .19, ease: [.2, 0, 0, 1], onUpdate: update })
    }
  }
  const fit = (smooth = false, focus?: Set<string> | null) => {
    const box = fgRef.current?.getGraphBbox(focus ? (node: MarketNode) => focus.has(node.id) : undefined)
    if (!box || size.w < 96 || size.h < 96) return
    const [left, right] = box.x
    const [top, bottom] = box.y
    const k = Math.min(2.6, (size.w - 86) / Math.max(1, right - left), (size.h - 82) / Math.max(1, bottom - top))
    moveCamera((left + right) / 2, (top + bottom) / 2, k, smooth)
  }

  useImperativeHandle(ref, () => ({ fit: () => fit(true) }))

  useEffect(() => {
    if (wrapRef.current) setColors(palette(wrapRef.current))
  }, [theme])

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const media = matchMedia('(prefers-reduced-motion: reduce)')
    const change = () => {
      stopCamera()
      setReduce(media.matches)
    }
    const ro = new ResizeObserver(() => {
      stopCamera()
      const { clientWidth: w, clientHeight: h } = el
      if (w && h) setSize(prev => prev.w === w && prev.h === h ? prev : { w, h })
    })
    media.addEventListener('change', change)
    ro.observe(el)
    return () => {
      stopCamera()
      ro.disconnect()
      media.removeEventListener('change', change)
    }
  }, [])

  const maxHeat = useMemo(() => {
    const vals = data.nodes.filter((n) => n.type === 'Skill')
      .map((n) => (n.hot_score != null ? n.hot_score : (n.demand || 0)))
    return Math.max(1, ...vals)
  }, [data])

  // focus+context:保留全部节点与布局,只做视觉高亮/淡化
  const focusSet = useMemo(() => {
    if (!selectedId) return null
    const set = new Set<string>([selectedId])
    data.links.forEach((l) => {
      const s = linkEndId(l.source)
      const t = linkEndId(l.target)
      if (s === selectedId) set.add(t)
      if (t === selectedId) set.add(s)
    })
    return set
  }, [data, selectedId])

  useEffect(() => {
    const fg = fgRef.current
    if (!fg) return
    // 更紧的簇:弱斥力 + 短链 + 碰撞半径,避免散成一大片
    fg.d3Force('charge')?.strength(-85)
    fg.d3Force('link')?.distance(40)
    fg.d3Force('collide', forceCollide((n: any) => nodeRadius(n as MarketNode) + 7).iterations(2) as any)
    fittedRef.current = false
    fg.d3ReheatSimulation?.()
    return stopCamera
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data])

  useEffect(() => {
    // When the detail panel changes the available area, keep the selected
    // node and its neighbors together. A drag or wheel cancels this move.
    if (fittedRef.current || focusSet) fit(true, focusSet)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size, focusSet])

  const nodeRadius = (n: MarketNode) => {
    if (n.type === 'OwnJob') return 11
    const heat = Math.min(1, Math.sqrt(Math.max(0, (n.hot_score != null ? n.hot_score : (n.demand || 0)) / maxHeat)))
    return 4 + 8.5 * heat
  }

  const paintNode = (node: any, ctx: CanvasRenderingContext2D, scale: number) => {
    const n = node as MarketNode
    const r = nodeRadius(n)
    const nx = node.x
    const ny = node.y
    const isJob = n.type === 'OwnJob'
    const isSelected = selectedId === n.id
    const dimmed = focusSet ? !focusSet.has(n.id) : false
    ctx.globalAlpha = dimmed ? 0.16 : 1
    ctx.beginPath()
    ctx.arc(nx, ny, r, 0, 2 * Math.PI)
    if (isJob) {
      ctx.fillStyle = colors.job
      ctx.fill()
      ctx.lineWidth = 1.5 / scale
      ctx.strokeStyle = colors.halo
      ctx.stroke()
    } else {
      ctx.fillStyle = withAlpha(colors.skill, 0.9)
      ctx.fill()
      ctx.lineWidth = 1 / scale
      ctx.strokeStyle = colors.skill
      ctx.stroke()
      const net = n.net || 0
      if (net !== 0) {
        ctx.beginPath()
        ctx.arc(nx, ny, r + 2.5 / scale, 0, 2 * Math.PI)
        ctx.lineWidth = 1.6 / scale
        ctx.strokeStyle = net > 0 ? colors.up : colors.down
        ctx.stroke()
      }
    }
    if (isSelected) {
      ctx.beginPath()
      ctx.arc(nx, ny, r + 4.5 / scale, 0, 2 * Math.PI)
      ctx.lineWidth = 1.2 / scale
      ctx.setLineDash([3 / scale, 2 / scale])
      ctx.strokeStyle = colors.label
      ctx.stroke()
      ctx.setLineDash([])
    }
    // 标签分级:岗位恒显;聚焦时只标聚焦集合;其余技能仅在 hover/放大时标注
    const showLabel = !dimmed && (
      isJob || focusSet !== null || hoverNode?.id === n.id || scale > 1.5
    )
    if (showLabel) {
      let label = n.label
      if (isJob && label.length > 14) label = `${label.slice(0, 13)}…`
      const fs = Math.max((isJob ? 12.5 : 11) / scale, 3)
      ctx.font = `${isJob ? '600 ' : ''}${fs}px system-ui, sans-serif`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'top'
      ctx.lineWidth = 3 / scale
      ctx.strokeStyle = colors.halo
      ctx.strokeText(label, nx, ny + r + 3 / scale)
      ctx.fillStyle = colors.label
      ctx.fillText(label, nx, ny + r + 3 / scale)
    }
    ctx.globalAlpha = 1
  }

  const tipPosition = () => ({
    left: Math.max(0, Math.min(mouse.current.x + 14, size.w - 250)),
    top: Math.max(0, Math.min(mouse.current.y + 14, size.h - 138)),
  })
  const tooltip = hoverNode && (
    <div
      ref={tip}
      className="absolute z-10 pointer-events-none rounded-lg px-3 py-2 text-xs max-w-[240px] ent-panel"
      style={{
        ...tipPosition(),
        color: 'var(--color-on-surface)',
      }}
    >
      <div className="font-semibold mb-1">{hoverNode.label}</div>
      {hoverNode.type === 'OwnJob' ? (
        <div className="space-y-0.5" style={{ color: 'var(--color-on-surface-variant)' }}>
          <div>薪资:{hoverNode.salary_min_k && hoverNode.salary_max_k ? `${hoverNode.salary_min_k}K-${hoverNode.salary_max_k}K` : '面议'}</div>
          <div>对标中位:{hoverNode.market_p50_k != null ? `${hoverNode.market_p50_k}K` : '无样本'}</div>
          <div>对标市场分位:{hoverNode.market_percentile != null ? `${hoverNode.market_percentile}%` : '无市场样本'}</div>
          <div>候选命中:{hoverNode.candidate_count ?? 0} 人</div>
        </div>
      ) : (
        <div className="space-y-0.5" style={{ color: 'var(--color-on-surface-variant)' }}>
          <div>市场需求:{hoverNode.demand ?? 0} 个在招岗位</div>
          <div>人才池供给:{hoverNode.supply ?? 0} 人</div>
          <div>市场均价:{hoverNode.market_avg_salary_k != null ? `${hoverNode.market_avg_salary_k}K` : '无样本'}</div>
          {(hoverNode.net || 0) !== 0 && (
            <div style={{ color: (hoverNode.net || 0) > 0 ? 'var(--accent-green)' : 'var(--accent-red)' }}>
              近半年:{(hoverNode.net || 0) > 0 ? '+' : ''}{hoverNode.net} 次需求变化
            </div>
          )}
        </div>
      )}
    </div>
  )

  return (
    <div
      ref={wrapRef}
      className="relative w-full h-full overflow-hidden"
      onPointerDownCapture={interrupt}
      onWheelCapture={interrupt}
      onPointerLeave={() => setHoverNode(null)}
      onMouseMove={(e) => {
        const rect = wrapRef.current?.getBoundingClientRect()
        if (!rect) return
        mouse.current = { x: e.clientX - rect.left, y: e.clientY - rect.top }
        if (tip.current) {
          const { left, top } = tipPosition()
          tip.current.style.left = left + 'px'
          tip.current.style.top = top + 'px'
        }
      }}
    >
      <ForceGraph2D
        ref={fgRef}
        width={size.w}
        height={size.h}
        graphData={data as any}
        nodeId="id"
        nodeCanvasObject={paintNode}
        nodePointerAreaPaint={(node: any, color: string, ctx: CanvasRenderingContext2D) => {
          ctx.fillStyle = color
          ctx.beginPath()
          ctx.arc(node.x, node.y, nodeRadius(node as MarketNode) + 3, 0, 2 * Math.PI)
          ctx.fill()
        }}
        onNodeHover={(n: any) => setHoverNode((n as MarketNode) || null)}
        onNodeClick={(n: MarketNode) => {
          setHoverNode(null)
          onSelect(n.id === selectedId ? undefined : n.id)
        }}
        onBackgroundClick={() => onSelect(undefined)}
        onEngineStop={() => {
          if (!fittedRef.current) fit(false, focusSet)
        }}
        linkCanvasObject={(link: any, ctx: CanvasRenderingContext2D) => {
          const s = link.source
          const t = link.target
          if (!s || !t || s.x == null || t.x == null) return
          const inFocus = !focusSet || (focusSet.has(s.id) && focusSet.has(t.id))
          ctx.strokeStyle = withAlpha(colors.link, inFocus ? 0.45 : 0.08)
          ctx.lineWidth = 1
          ctx.beginPath()
          ctx.moveTo(s.x, s.y)
          ctx.lineTo(t.x, t.y)
          ctx.stroke()
        }}
        warmupTicks={40}
        cooldownTicks={reduce ? 0 : 18}
        cooldownTime={280}
        d3AlphaDecay={0.02}
      />
      {tooltip}
    </div>
  )
})

export default MarketGraph2D
