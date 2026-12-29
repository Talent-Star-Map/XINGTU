export interface PlanPhase { phase: number; title: string; duration: string; skills: string[] }

export function phaseWindow(duration: string, previousEnd: number): { start: number; end: number } | null {
  const explicit = /第\s*(\d+)\s*[-~—至到]\s*(\d+)\s*周/.exec(duration)
  if (explicit && Number(explicit[2]) >= Number(explicit[1]) && Number(explicit[1]) > 0) return { start: Number(explicit[1]) - 1, end: Number(explicit[2]) }
  const single = /第\s*(\d+)\s*周/.exec(duration)
  if (single && Number(single[1]) > 0) return { start: Number(single[1]) - 1, end: Number(single[1]) }
  const weeks = /^\s*(\d+)\s*周\s*$/.exec(duration)
  if (weeks && Number(weeks[1]) > 0) return { start: previousEnd, end: previousEnd + Number(weeks[1]) }
  return null
}

export default function LearningGantt({ phases, withSkills = false }: { phases: PlanPhase[]; withSkills?: boolean }) {
  let previous = 0
  const windows = phases.map(p => {
    const range = phaseWindow(p.duration || '', previous)
    if (range) previous = range.end
    return { ...p, range }
  })
  const total = Math.max(0, ...windows.map(p => p.range?.end || 0))
  if (!total && !withSkills) return null
  return (
    <ol className="space-y-4" aria-label="学习阶段与预计时间">
      {windows.map(({ phase, title, duration, range, skills }) => (
        <li key={phase} className="text-sm min-w-0 [overflow-wrap:anywhere]">
          <div className="flex gap-x-4 gap-y-1 flex-wrap justify-between items-center">
            <span className="font-medium">{phase}. {title}</span>
            <span className="text-xs tabular-nums" style={{ color: 'var(--color-on-surface-variant)' }}>
              {range ? range.end === range.start + 1 ? `第 ${range.end} 周` : `第 ${range.start + 1}–${range.end} 周` : duration || '时间待定'}
            </span>
          </div>
          {range && total > 0 && (
            <div className="h-2 rounded-full overflow-hidden mt-2 relative" aria-hidden="true" style={{ background: 'var(--color-surface-container-high)' }}>
              <span className="absolute inset-0 rounded-full" style={{
                left: 100 * range.start / total + '%', width: 100 * (range.end - range.start) / total + '%',
                background: 'var(--color-primary)',
              }} />
            </div>
          )}
          {withSkills && <p className="mt-1.5 text-xs leading-relaxed" style={{ color: 'var(--color-on-surface-variant)' }}>
            {skills.slice(0, 4).join('、')}{skills.length > 4 && ` 等 ${skills.length} 项`}
          </p>}
        </li>
      ))}
    </ol>
  )
}
