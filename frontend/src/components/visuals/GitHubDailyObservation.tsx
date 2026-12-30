import { useMemo, useRef, useState } from 'react'
import GitWordCloud, { useGitPlot } from './GitWordCloud'
import { COLORS, EmptyVisual, VisualCard } from './VisualPrimitives'

type Label = { name: string; count: number }
type Repo = { source_id: string; url: string; primary_language?: string; topics?: string[]; rank?: number; description?: string; stars?: number; stars_today?: number | null }
export type Snapshot = { date: string; repo_count: number; skills: Label[]; repos?: Repo[]; source_url?: string }

const polar = (radius: number, angle: number) => [240 + Math.cos(angle) * radius, 220 + Math.sin(angle) * radius]
function petal(radius: number, start: number, end: number) {
  const a = polar(radius, start), b = polar(radius, end)
  return `M240,220 L${a[0]},${a[1]} A${radius},${radius} 0 ${end - start > Math.PI ? 1 : 0},1 ${b[0]},${b[1]} Z`
}

type Selection = { date: string; name: string }

export default function GitHubDailyObservation({ snapshots, daily, onDate }: { snapshots: Snapshot[]; daily?: Snapshot; onDate: (date: string) => void }) {
  const [view, setView] = useState<'rose' | 'cloud'>('rose')
  const [selection, setSelection] = useState<Selection>()
  const labels = useMemo(() => (daily?.skills || []).filter(s => s.count > 0)
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)), [daily])
  const visible = labels.slice(0, 12)
  const { plot, minimum } = useGitPlot(visible.length > 0)
  const controls = useRef<HTMLDivElement>(null)
  const links = useRef<HTMLDivElement>(null)
  const focus = (node: HTMLElement | null) => {
    node?.focus({ preventScroll: true })
    node?.scrollIntoView({ block: 'start' })
  }
  const max = visible[0]?.count || 1
  const selected = selection && selection.date === daily?.date && labels.some(s => s.name === selection.name) ? selection.name : ''
  const highlight = visible.some(s => s.name === selected)
  const repos = selected ? (daily?.repos || []).filter(r => [r.primary_language || '', ...(r.topics || [])]
    .some(t => t.trim().toLowerCase() === selected.toLowerCase())) : []
  const pick = (name: string) => daily && setSelection(prev => prev && prev.name === name && prev.date === daily.date
    ? undefined : { name, date: daily.date })
  const legend = (values: Label[], secondary = false) => <div className="grid grid-cols-2 sm:grid-cols-3 gap-1 text-xs tabular-nums">
    {values.map(({ name, count }, i) => <button key={name} aria-pressed={name === selected}
      aria-label={`${name}：${count}个仓库`} onClick={() => pick(name)}
      className="xt-interactive flex items-center gap-1.5 min-h-[44px] text-left min-w-0 px-1.5 border border-transparent rounded-lg aria-pressed:border-[var(--color-primary)] aria-pressed:bg-[var(--color-primary-fixed)]">
      {view === 'rose' && !secondary && <>
        <i className="h-2.5 w-2.5 rounded-full shrink-0" style={{ background: COLORS[i % COLORS.length] }} />
        <span className="text-[var(--color-on-surface-variant)]">{i + 1}.</span>
      </>}
      <span className="min-w-0 [overflow-wrap:anywhere]">{name}</span>
      <b className="ml-auto">{count}</b>
    </button>)}
  </div>
  return <VisualCard title="GitHub每日技术观察" description="选择技术标签查看来源仓库，再选一次取消筛选。">
    {!daily ? <EmptyVisual>暂无已保存的每日榜单</EmptyVisual> : <>
      <div className="flex flex-wrap items-center gap-2 mb-2 text-xs">
        <select aria-label="GitHub榜单日期" value={daily.date} onChange={e => { onDate(e.target.value); setSelection(undefined) }}
          className="min-h-10 border border-[var(--color-outline-variant)] rounded-lg px-2 bg-[var(--color-surface-container-lowest)]">
          {snapshots.map(s => <option key={s.date}>{s.date}</option>)}
        </select>
        {(['rose', 'cloud'] as const).map(v => <button key={v} aria-pressed={view === v} onClick={() => setView(v)}
          className="min-h-10 border border-[var(--color-outline-variant)] rounded-lg px-2 aria-pressed:bg-[var(--color-primary-fixed)] aria-pressed:text-[var(--color-primary)] aria-pressed:border-[var(--color-primary)]">
          {v === 'rose' ? '玫瑰图' : '词云'}
        </button>)}
        <span className="text-[var(--color-on-surface-variant)]">{daily.repo_count} 个仓库 · {labels.length} 个标签</span>
      </div>
      {!visible.length ? <EmptyVisual>当天没有可用的语言或 Topics 标签，仍可查看下方榜单。</EmptyVisual> : <>
        <div ref={plot}>
          {view === 'rose' ? <svg viewBox="0 0 480 440" className="xt-screen w-full h-auto max-h-[340px]" role="img" aria-label="GitHub每日技术标签玫瑰图">
            {[.25, .5, .75, 1].map(ratio => <circle key={ratio} cx="240" cy="220" r={180 * Math.sqrt(ratio)} fill="none" stroke="currentColor" opacity={.1} />)}
            {visible.map((label, i) => {
              const step = Math.PI * 2 / visible.length
              const start = -Math.PI / 2 + i * step + .025, end = -Math.PI / 2 + (i + 1) * step - .025
              const pos = polar(201, (start + end) / 2)
              return <g key={label.name} onClick={() => pick(label.name)} className="cursor-pointer">
                <title>{label.name} · {label.count} 个仓库{daily.repo_count > 0 ? ` · ${Math.round(100 * label.count / daily.repo_count)}% 榜单提及率` : ''}</title>
                <path d={petal(180 * Math.sqrt(label.count / max), start, end)} fill={COLORS[i % COLORS.length]}
                  opacity={!highlight || selected === label.name ? .94 : .4} className="transition-opacity"/>
                <text x={pos[0]} y={pos[1]} textAnchor="middle" dominantBaseline="middle" fontSize="20" fontWeight={selected === label.name ? '700' : '500'} fill="currentColor">{i + 1}</text>
              </g>
            })}
          </svg> : <GitWordCloud words={labels} minimum={minimum} selected={selected} onPick={pick} />}
        </div>
        <div ref={controls} tabIndex={-1} className="flex items-center gap-2 justify-between min-h-[44px] text-xs scroll-mt-4">
          <div role="status" className="min-w-0 [overflow-wrap:anywhere]">{selected
            ? <button className="min-h-[44px] text-left underline text-[var(--color-primary)]" onClick={() => focus(links.current)}>
              {selected} · {repos.length ? `查看 ${repos.length} 个已收录来源 ↓` : '暂无仓库明细 ↓'}
            </button>
            : (view === 'rose' ? '扇形面积表示提及该标签的仓库数' : '图中选取部分热门标签，数量见下方列表')}</div>
          {selected && <button className="shrink-0 min-h-[44px] underline text-[var(--color-primary)]"
            onClick={() => { setSelection(undefined); controls.current?.focus({ preventScroll: true }) }}>清除选择</button>}
        </div>
        {legend(visible)}
        {labels.length > 12 && <details key={daily.date} className="mt-1 text-xs">
          <summary className="cursor-pointer leading-[44px] text-[var(--color-primary)]">其余 {labels.length - 12} 个标签</summary>
          {legend(labels.slice(12), true)}
        </details>}
        {selected && <div ref={links} tabIndex={-1} key={selected} className="xt-screen scroll-mt-4 mt-2 rounded-lg border border-[var(--color-outline-variant)] px-3 py-2 text-xs">
          <div className="flex gap-2 justify-between items-center">
            <b className="[overflow-wrap:anywhere]">{selected} · 来源仓库</b>
            <button className="min-h-[44px] shrink-0 underline" onClick={() => focus(controls.current)}>回到标签 ↑</button>
          </div>
          {repos.length ? repos.map(r => <a key={r.source_id} href={r.url} target="_blank" rel="noreferrer"
            className="min-h-[44px] flex items-center break-all underline underline-offset-4 text-[var(--color-primary)]">{r.source_id} ↗</a>)
            : <p className="mt-1">未保存该标签的仓库明细，可查看下方榜单。</p>}
        </div>}
        <p className="text-xs leading-relaxed mt-3 text-[var(--color-on-surface-variant)]">每个仓库的同一标签只计一次，可同时出现多个标签。标签数量不代表招聘需求或每日增长率。</p>
      </>}
      <a href={daily.source_url || 'https://github.com/trending?since=daily'} target="_blank" rel="noreferrer"
        className="inline-flex items-center min-h-[44px] text-xs underline underline-offset-4 text-[var(--color-primary)]">GitHub Trending 每日榜单 ↗</a>
    </>}
  </VisualCard>
}
