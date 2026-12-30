import { useState } from 'react'
import { Network } from 'lucide-react'
import { BoardError, LoadingBlock, EmptyBlock } from './BoardPrimitives'

export interface SkillNode {
  id: string
  name: string
  value: number
  median_salary_k: number | null
  premium_pct: number | null
  field: string
  x?: number
  y?: number
}

export interface SkillLink {
  source: string | SkillNode
  target: string | SkillNode
  weight: number
  lift: number
}

export const FIELD_COLORS: Record<string, string> = {
  人工智能: '#8b5cf6',
  后端开发: '#6d5efc',
  前端开发: '#0ea5e9',
  数据开发: '#10b981',
  测试: '#f59e0b',
  '运维/安全': '#ef4444',
  产品: '#ec4899',
  设计: '#14b8a6',
  '硬件/芯片': '#f97316',
  其他: '#94a3b8',
}

export const fieldColor = (field: string) => FIELD_COLORS[field] || '#64748b'

interface Props {
  nodes: SkillNode[]
  links: SkillLink[]
  selected: string
  related: Array<{ name: string; weight: number }>
  onPair: (skill: string) => void
  onSelect: (name: string) => void
  theme: 'light' | 'dark'
  height?: number
}

type Canvas = typeof import('./SkillCanvas')['default']

export default function SkillNetwork({ selected, related, onPair, ...graph }: Props) {
  const [full, setFull] = useState(false)
  const [Graph, setGraph] = useState<Canvas>()
  const [failed, setFailed] = useState(false)
  const openGraph = () => {
    setFull(true)
    if (!Graph) {
      setFailed(false)
      import('./SkillCanvas').then(module => setGraph(() => module.default)).catch(() => setFailed(true))
    }
  }
  if (!graph.nodes.length) return <EmptyBlock title="暂未发现稳定的技能组合" hint="放宽筛选条件可查看更多样本。" />
  const center = graph.nodes.find(node => node.name === selected) ?? graph.nodes[0]
  const count = related.length
  const rowHeight = 48
  return (
    <>
      <div className="xt-skill-tools">
        <select aria-label="查看技能关联" value={center.name} onChange={e => graph.onSelect(e.target.value)}>
          {graph.nodes.map(node => <option key={node.id} value={node.name}>{node.name}</option>)}
        </select>
        <button type="button" aria-pressed={full} onClick={() => full ? setFull(false) : openGraph()}>
          <Network aria-hidden="true" size={15} /> {full ? '查看组合' : '查看全图'}
        </button>
      </div>
      {full ? Graph
        ? <Graph {...graph} selected={selected} />
        : failed ? <BoardError label="关系图" retry={openGraph} /> : <LoadingBlock label="正在加载关系图…" />
      : (
        <div className="xt-skill-pairs" style={{ height: rowHeight * count }}>
          <div className="xt-skill-center">
            <strong>{center.name}</strong>
            <span>{center.value} 个岗位</span>
          </div>
          <svg viewBox={`0 0 100 ${rowHeight * count}`} preserveAspectRatio="none" aria-hidden="true">
            {related.map(({ name, weight }, i) => {
              const mid = rowHeight * count / 2
              const y = rowHeight * (i + 0.5)
              return <path key={name} d={`M0 ${mid} C46 ${mid} 54 ${y} 100 ${y}`} fill="none"
                stroke="currentColor" strokeOpacity={0.48} vectorEffect="non-scaling-stroke"
                strokeWidth={1 + 5 * weight / related[0].weight} />
            })}
          </svg>
          <div>
            {related.map(item => (
              <button key={item.name} onClick={() => onPair(item.name)}
                aria-label={`查看同时提到 ${center.name} 和 ${item.name} 的 ${item.weight} 个岗位`}>
                <span>{item.name}</span><strong>{item.weight}</strong>
              </button>
            ))}
          </div>
        </div>
      )}
    </>
  )
}
