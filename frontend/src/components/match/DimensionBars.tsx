interface DimensionScore {
  score: number
  weight: number
  weighted: number
}

interface Props {
  dims: {
    skill: DimensionScore
    experience: DimensionScore
    education: DimensionScore
    salary: DimensionScore
    location?: DimensionScore
  }
  dimensions?: Record<string, any>
}

const DIM_LABELS: Record<string, string> = {
  skill: '技能匹配',
  experience: '经验匹配',
  education: '学历匹配',
  salary: '薪资匹配',
  location: '地域匹配',
}

const DIM_COLORS: Record<string, string> = {
  skill: 'var(--color-primary)',
  experience: 'var(--accent-purple)',
  education: 'var(--accent-green)',
  salary: 'var(--accent-orange)',
  location: 'var(--accent-cyan)',
}

const DIM_TOOLTIP: Record<string, string> = {
  skill: `三级匹配分档
──────────────
完全匹配    ×1.0
同义词匹配  ×0.9
子串包含    ×0.7

核心技能权重 +0.2
多源出现仅作来源说明，不加分`,
  location: '同城90，同省72；远程/不限75；信息缺失55，异地25',
  experience: `区间内   85 ~ 100
（中心 100，边缘 85）
───────────────
「X年以上」≥X → 90+ 饱和
不足下限 → 高斯衰减
超出上限 → 缓衰减至 60`,
  education: `达到岗位学历要求 = 100
每差一级 −25
用户未填写 = 60
岗位无明确要求 = 80`,
  salary: `有重叠 = 50 + 覆盖率×50
覆盖率 = 重叠区 / 较大区间
──────────────────
无重叠 → 高斯衰减
（差 15K → 30 分，平滑归零）`,
}

export default function DimensionBars({ dims }: Props) {
  if (!dims) return null

  return (
    <div className="rounded-2xl border p-6" style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}>
      <h3 className="text-sm font-bold mb-4" style={{ color: 'var(--color-on-surface)' }}>
        岗位要求符合度 · 维度分析
      </h3>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-5 items-start">
        {(Object.entries(DIM_LABELS) as [string, string][]).map(([key, label]) => {
          const d = dims[key as keyof typeof dims]
          if (!d) return null
          const color = DIM_COLORS[key] || 'var(--color-primary)'
          return (
            <div key={key} className="min-w-0">
              <div className="flex items-center justify-between text-xs mb-1.5">
                <span style={{ color: 'var(--color-on-surface-variant)' }}>{label}</span>
                <span className="font-bold" style={{ color }}>{Math.round(d.score)}%</span>
              </div>
              <div className="h-2.5 rounded-full overflow-hidden" style={{ background: 'var(--color-surface-container-high)' }}>
                <div
                  className="xt-measure h-full rounded-full"
                  style={{ transform: 'scaleX(' + Math.min(1, Math.max(0, d.score / 100)) + ')', background: color }}
                />
              </div>
              <div className="flex justify-between text-[10px] mt-1" style={{ color: 'var(--color-on-surface-variant)' }}>
                <span>权重 {(d.weight * 100).toFixed(0)}%</span>
                <span>加权 {d.weighted.toFixed(1)}</span>
              </div>

              <details className="mt-1 text-xs">
                <summary className="cursor-pointer py-1" style={{ color }} aria-label={label + '说明'}>如何计算</summary>
                <pre className="font-sans text-xs leading-relaxed mb-2 whitespace-pre-wrap [overflow-wrap:anywhere]" style={{ color: 'var(--color-on-surface)' }}>{DIM_TOOLTIP[key]}</pre>
                <div className="pt-2 mt-1 border-t flex flex-wrap gap-1 items-center justify-between" style={{ borderColor: 'var(--color-outline-variant)' }}>
                  <span style={{ color: 'var(--color-on-surface-variant)' }}>当前计算</span>
                  <span className="font-mono font-bold" style={{ color }}>
                    {Math.round(d.score)} × {(d.weight * 100).toFixed(0)}% = {d.weighted.toFixed(1)}
                  </span>
                </div>
              </details>
            </div>
          )
        })}
      </div>
    </div>
  )
}
