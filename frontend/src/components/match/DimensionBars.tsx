export interface DimensionScore {
  score: number
  weight: number
  weighted: number
}

interface Props {
  dims: Record<string, DimensionScore>
  dimensions?: Record<string, string>
}

const LABELS: Record<string, string> = {
  skill: '技能', experience: '经验', education: '学历', location: '地点', salary: '月薪',
}

export default function DimensionBars({ dims, dimensions }: Props) {
  if (!dims) return null
  return (
    <dl className="space-y-4 mt-3 mb-2">
      {Object.entries(LABELS).map(([key, label]) => {
        const d = dims[key]
        if (!d || !Number.isFinite(d.score) || !Number.isFinite(d.weighted)) return null
        const rule = dimensions?.[key]
        return (
          <div key={key} className="grid grid-cols-[auto_1fr] items-baseline gap-x-4 gap-y-1 text-sm">
            <dt className="font-semibold">{label}</dt>
            <dd className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <div className="h-2 flex-1 min-w-8 rounded-full overflow-hidden" style={{ background: 'var(--color-surface-container-high)' }}>
                  <div className="xt-measure h-full rounded-full"
                    style={{ transform: 'scaleX(' + Math.min(1, Math.max(0, d.score / 100)) + ')', background: 'var(--color-primary)' }} />
                </div>
                <span className="tabular-nums text-right text-xs">
                  {d.score} × {Math.round(d.weight * 100)}% = <strong>{d.weighted} 分</strong>
                </span>
              </div>
            </dd>
            {typeof rule === 'string' && rule && <dd className="col-span-2 leading-relaxed text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>{rule}</dd>}
          </div>
        )
      })}
    </dl>
  )
}
