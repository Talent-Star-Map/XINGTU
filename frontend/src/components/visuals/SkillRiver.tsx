import { useMemo, useState } from 'react'
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { COLORS, chartTooltip, EmptyVisual } from './VisualPrimitives'
export interface SkillWindow { date: string; samples?: number; observed_days?: number; repo_count?: number; counts?: Record<string, number>; skills?: { name: string; count: number }[] }
export default function SkillRiver({ windows, note }: { windows: SkillWindow[]; note: string }) {
  const [selection, setFocused] = useState('')
  const [mode, setMode] = useState<'count' | 'rate'>(windows.some(w => w.observed_days != null) ? 'rate' : 'count')
  const names = useMemo(() => {
    const totals = new Map<string, number>()
    windows.forEach(w => Object.entries(w.counts || Object.fromEntries((w.skills || []).map(s => [s.name, s.count]))).forEach(([n, v]) => totals.set(n, (totals.get(n) || 0) + v)))
    return [...totals].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([n]) => n)
  }, [windows])
  const focused = names.includes(selection) ? selection : ''
  const partial = windows.some(w => w.observed_days != null && w.observed_days < 7)
  const data = windows.map(w => {
    const counts = w.counts || Object.fromEntries((w.skills || []).map(s => [s.name, s.count]))
    const samples = w.samples ?? w.repo_count ?? 0
    return { date: w.date, observed_days: w.observed_days, samples, ...Object.fromEntries(names.map((name, i) => [`s${i}`, mode === 'count' ? counts[name] || 0 : samples ? Math.round(1000 * (counts[name] || 0) / samples) / 10 : null])) }
  })
  if (!names.length && windows.length > 0) return <div><EmptyVisual>这些时间窗口没有该类技能记录，切换其他类型查看。</EmptyVisual><p className="text-xs opacity-60">{note}</p></div>
  return <div>
    <div className="flex gap-2 mb-3">{(['count', 'rate'] as const).map(key => <button key={key} aria-pressed={mode === key} onClick={() => setMode(key)} className="text-xs border rounded-lg px-3 py-1.5" style={{ color: mode === key ? 'var(--color-primary)' : undefined }}>{key === 'count' ? '提及数量' : '样本提及率'}</button>)}</div>
    {partial && <p className="text-xs mb-2 text-[var(--color-on-surface-variant)]">部分周记录不足 7 天，数量受采集天数影响。</p>}
    {windows.length < 2 ? <EmptyVisual>当前有 {windows.length} 期记录，至少需要两期才能对比。</EmptyVisual> : mode === 'count' ? <ResponsiveContainer width="100%" height={275}><AreaChart data={data} stackOffset="silhouette"><CartesianGrid vertical={false} strokeDasharray="3 3" opacity={.15} /><XAxis dataKey="date" tickFormatter={v => v.slice(5)} interval="preserveStartEnd" tick={{ fontSize: 10 }} /><YAxis hide /><Tooltip contentStyle={chartTooltip} />{names.map((name, i) => <Area isAnimationActive={false} key={name} name={name} dataKey={`s${i}`} type="linear" stackId="river" fill={COLORS[i]} stroke={COLORS[i]} fillOpacity={!focused || focused === name ? .82 : .15} />)}</AreaChart></ResponsiveContainer>
      : <ResponsiveContainer width="100%" height={275}><AreaChart data={data}><CartesianGrid vertical={false} strokeDasharray="3 3" opacity={.15} /><XAxis dataKey="date" tickFormatter={v => v.slice(5)} interval="preserveStartEnd" tick={{ fontSize: 10 }} /><YAxis unit="%" width={42} tick={{ fontSize: 10 }} /><Tooltip contentStyle={chartTooltip} formatter={(v: number) => `${v}%`} />{names.filter(name => !focused || focused === name).map(name => { const i = names.indexOf(name); return <Area isAnimationActive={false} key={name} name={name} dataKey={`s${i}`} type="linear" fill={COLORS[i]} stroke={COLORS[i]} fillOpacity={.1} /> })}</AreaChart></ResponsiveContainer>}
    <div className="flex flex-wrap gap-3 text-xs mb-3">{names.map((name, i) => <button key={name} aria-pressed={focused === name} onClick={() => setFocused(focused === name ? '' : name)} className="flex min-h-8 items-center gap-1.5 aria-pressed:font-bold aria-pressed:underline" style={{ color: !focused || focused === name ? 'var(--color-on-surface)' : 'var(--color-on-surface-variant)' }}><i className="w-2.5 h-2.5 rounded-full" style={{ background: COLORS[i] }} />{name}</button>)}</div>
    <p className="text-xs leading-relaxed opacity-60">{note} 一个岗位可能包含多项技能。点选图例可单独查看，再点恢复。</p>
    {windows.length > 0 && <details className="mt-3 text-xs"><summary className="cursor-pointer opacity-75">查看日期与样本量</summary><div className="flex flex-wrap gap-2 mt-2">{data.map(w => <span key={w.date} className="border rounded px-2 py-1">{w.date} {w.observed_days != null && `起 · ${w.observed_days} 天`} · {w.samples} 条</span>)}</div></details>}
  </div>
}
