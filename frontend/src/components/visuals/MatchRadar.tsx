import type { DimensionScore } from '../match/DimensionBars'

/** Keep labels and values in the viewBox even inside the narrow resume dialog. */
export default function MatchRadar({ dims }: { dims: Record<string, DimensionScore> }) {
  const values = [['skill', '技能'], ['experience', '经验'], ['education', '学历'], ['salary', '月薪'], ['location', '地点']]
    .map(([key, label]) => ({ label, score: dims?.[key]?.score }))
    .filter(item => Number.isFinite(item.score))
  if (values.length < 3) return null
  const point = (index: number, radius: number) => {
    const angle = 2 * Math.PI * index / values.length
    return { x: 130 + radius * Math.sin(angle), y: 116 - radius * Math.cos(angle) }
  }
  const polygon = (factor?: number) => values.map(({ score }, i) => {
    const { x, y } = point(i, 76 * (factor ?? score / 100))
    return x + ',' + y
  }).join(' ')
  return (
    <figure className="min-w-0 self-center text-center">
      <svg viewBox="0 0 260 230" className="w-full max-w-[18rem] mx-auto" fill="none" aria-hidden="true">
        {[1, .75, .5, .25].map(level => <polygon key={level} points={polygon(level)} stroke="var(--color-outline-variant)" />)}
        {values.map(({ label }, i) => {
          const p = point(i, 76)
          return <line key={label} x1={130} y1={116} x2={p.x} y2={p.y} stroke="var(--color-outline-variant)" />
        })}
        <polygon points={polygon()} fill="var(--color-primary)" fillOpacity={.13} stroke="var(--color-primary)" strokeWidth={2} />
        {values.map(({ label, score }, i) => {
          const pos = point(i, 100)
          const value = point(i, 76 * score / 100)
          return (
            <g key={label} textAnchor="middle" fontSize={13} className="tabular-nums">
              <circle cx={value.x} cy={value.y} r={3} fill="var(--color-primary)" />
              <text x={pos.x} y={pos.y - 1} fill="var(--color-on-surface-variant)">{label}</text>
              <text x={pos.x} y={pos.y + 15} fill="var(--color-on-surface)" fontWeight={600}>{score}</text>
            </g>
          )
        })}
      </svg>
      <figcaption className="text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>各项原始分，外圈为 100 分</figcaption>
    </figure>
  )
}
