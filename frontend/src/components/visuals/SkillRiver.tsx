import { useMemo, useState } from 'react'
import { EmptyVisual } from './VisualPrimitives'

export interface SkillWindow {
  date: string
  samples: number
  observed_days?: number
  counts: Record<string, number>
}

// All rows use one vertical scale. A missing week is a gap, never a zero.
function series(windows: SkillWindow[], rate: boolean) {
  const totals = new Map<string, number>()
  for (const { counts } of windows) {
    for (const [name, count] of Object.entries(counts)) totals.set(name, (totals.get(name) ?? 0) + count)
  }
  const top = [...totals].sort((a, b) => b[1] - a[1]).slice(0, 8)
  const rows = top.map(([name]) => ({
    name, values: windows.map(({ samples, counts }) => {
      if (!samples) return null
      const count = counts[name] ?? 0
      return rate ? Math.round(1000 * count / samples) / 10 : count
    }),
  }))
  const height = Math.max(1, ...rows.flatMap(row => row.values.map(v => v ?? 0)))
  const last = Math.max(windows.length - 1, 1)
  const consecutive = windows.map((w, i) => i > 0 &&
    Date.parse(w.date) - Date.parse(windows[i - 1].date) === (w.observed_days == null ? 1 : 7) * 86400000)
  return rows.map(({ name, values }) => {
    const points = values.map((v, i) => v == null ? null : {
      x: 100 * i / last, y: 94 - v / height * 88,
    })
    const path = points.map((p, i) => {
      if (!p) return ''
      return `${points[i - 1] && consecutive[i] ? 'L' : 'M'}${p.x},${p.y}h0`
    }).join('')
    return { name, values, path, points }
  })
}

export default function SkillRiver({ windows, note }: { windows: SkillWindow[]; note: string }) {
  const weekly = windows.some(w => w.observed_days != null)
  const [rate, setRate] = useState(weekly)
  const [skill, setSkill] = useState('')
  const [date, setDate] = useState('')
  const rows = useMemo(() => series(windows, rate), [windows, rate])
  const index = windows.findIndex(w => w.date === date)
  const i = index < 0 ? windows.length - 1 : index
  const current = windows[i]
  const focused = rows.find(row => row.name === skill)
  if (!rows.length) return <div><EmptyVisual>暂无该类技能记录，可以换一个筛选条件。</EmptyVisual>
    <p className="text-xs text-[var(--color-on-surface-variant)]">{note}</p></div>

  const dateLabel = current.date + (weekly ? ' 起' : '')
  const rangeLabel = weekly ? '查看统计周' : '查看记录日期'
  const samples = `${current.samples.toLocaleString()} 条样本`
  return <div className="min-w-0 text-xs tabular-nums">
    <div className="flex flex-wrap gap-2 mb-3">
      {['提及数量', '样本提及率'].map((label, j) =>
        <button key={label} aria-pressed={rate === (j === 1)} onClick={() => setRate(j === 1)}
          className="min-h-8 border rounded-lg px-3 py-1.5 aria-pressed:text-[var(--color-primary)] aria-pressed:border-current">{label}</button>)}
    </div>
    <div className="flex flex-wrap gap-x-2 items-baseline justify-between">
      <strong>{dateLabel}</strong>
      <span className="whitespace-nowrap">
        {current.observed_days != null && `采集 ${current.observed_days} 天 · `}
        <span className="inline-block text-right" style={{ minWidth: `${Math.max(...windows.map(w => w.samples.toLocaleString().length))}ch` }}>
          {current.samples.toLocaleString()}
        </span> 条样本
      </span>
    </div>
    {windows.length > 1 ? <label className="flex items-center gap-2 text-[var(--color-on-surface-variant)]">
      <span>{windows[0].date.slice(5)}</span>
      <input type="range" aria-label={rangeLabel} min={0} max={windows.length - 1} value={i}
        aria-valuetext={`${dateLabel} · ${samples}`} onChange={e => setDate(windows[e.target.valueAsNumber].date)}
        className="min-w-0 flex-1 h-9 cursor-pointer accent-[var(--color-primary)]"/>
      <span>{windows[windows.length - 1].date.slice(5)}</span>
    </label> : <p className="my-2">只有一期记录，暂时无法比较趋势。</p>}

    <div className="mt-1 flex justify-between gap-1 px-2 text-[var(--color-on-surface-variant)]">
      <span>按累计提及数排序</span><span>本期{rate ? '提及率' : '提及数'}</span>
    </div>
    <div className="mt-1" role="group" aria-label="按提及总数排序的技能">
      {rows.map(row => {
        const point = row.points[i]
        const value = row.values[i]
        const selected = row === focused
        return <button key={row.name} aria-pressed={selected}
          onClick={() => setSkill(selected ? '' : row.name)}
          className="xt-interactive grid w-full min-h-10 gap-2 items-center px-2 py-1 rounded-lg text-left aria-pressed:bg-[var(--color-primary-fixed)]"
          style={{ gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.3fr) minmax(3.75rem, auto)' }}>
          <span className="font-medium [overflow-wrap:anywhere]">{row.name}</span>
          <span className="relative h-6 mx-1" aria-hidden="true">
            {windows.length > 1 && <>
              <svg viewBox="0 0 100 100" preserveAspectRatio="none"
                className="h-full w-full overflow-visible text-[var(--color-primary)] transition-opacity"
                style={{ opacity: focused && !selected ? .42 : 1 }}>
                <path d={row.path} fill="none" stroke="currentColor" vectorEffect="non-scaling-stroke"
                  strokeWidth={selected ? 2.35 : 1.6} strokeLinecap="round" strokeLinejoin="round"/>
                {point && <path d={`M${point.x},${point.y}h0`} strokeLinecap="round" strokeWidth={5}
                  vectorEffect="non-scaling-stroke" stroke="currentColor"/>}
              </svg>
            </>}
          </span>
          <strong className="text-right">{value === null ? '—' : value.toLocaleString() + (rate ? '%' : '')}</strong>
        </button>
      })}
    </div>
    <p className="mt-2 min-h-[3em] leading-normal [overflow-wrap:anywhere]" aria-live="polite" aria-atomic="true">
      {focused && current.samples
        ? `${focused.name} 见于 ${(current.counts[focused.name] ?? 0).toLocaleString()} 条样本，再点取消。`
        : !current.samples ? '本期没有可用样本，无法计算提及率。' : '点选查看提及数，每条招聘可含多项技能。'}
    </p>
    <p className="leading-relaxed text-[var(--color-on-surface-variant)]">{note} 各行刻度相同，缺少记录的{weekly ? '周' : '日期'}不连线。
      {windows.some(w => w.observed_days != null && w.observed_days < 7) && '部分周采集不足 7 天，数量受采集天数影响。'}</p>
    {windows.length > 1 && <details className="mt-1">
      <summary className="cursor-pointer min-h-8 py-2">查看日期与样本量</summary>
      <div className="flex flex-wrap gap-2 mt-2">{windows.map(w =>
        <button key={w.date} className="border rounded min-h-8 px-2 py-1 aria-pressed:border-current"
          aria-pressed={w === current} onClick={() => setDate(w.date)}>
          {w.date}{w.observed_days != null && ` 起 · ${w.observed_days} 天`} · {w.samples} 条
        </button>)}</div>
    </details>}
  </div>
}
