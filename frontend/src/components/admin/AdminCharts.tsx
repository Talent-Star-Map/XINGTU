import { memo, useRef, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { LoadIssue } from '../Management'

export type NameValue = { name: string; value: number }
type ReadState = { loading: boolean; error?: string; reload: () => void }

/** One notice per request, even when several charts share the result. */
export function DataGroup({ name, state, available, className = '', actions, detail, note, children }: {
  name: string; state: ReadState; available: boolean; className?: string
  actions?: ReactNode; detail?: string; note?: string; children: ReactNode
}) {
  return <section className={'ops-group relative ' + className} aria-label={name} aria-busy={state.loading}>
    <header className="flex items-center flex-wrap justify-between gap-2">
      <h2 className="font-semibold">{name}</h2>
      {actions}
    </header>
    {detail && <p className="hire-sub">{detail}</p>}
    {state.error && <LoadIssue error={(available ? '更新失败，仍显示上次结果。' : '未能读取' + name + '。') + state.error} retry={state.reload} />}
    {!available && state.loading && <p role="status" className="hire-sub ops-wait">正在读取{name}…</p>}
    {available && state.loading && <span role="status" className="sr-only">正在刷新{name}</span>}
    {available && children}
    {note && <p className="hire-sub">{note}</p>}
  </section>
}

export function RankBars({ data, unit = '条', of, empty = '暂无记录' }: {
  data: NameValue[]; unit?: string; of?: number; empty?: string
}) {
  const total = of ?? Math.max(...data.map(d => d.value), 0)
  if (!data.length || !total) return <p className="ops-wait hire-sub">{empty}</p>
  return <ol className="ops-bars">
    {data.map(({ name, value }, index) => {
      const percent = value / total * 100
      const share = percent > 0 && percent < .1 ? '<0.1' : String(+percent.toFixed(1))
      return <li key={name + index}>
        <span>{name}</span>
        <span className="ops-track" aria-hidden="true"><span style={{ transform: 'scaleX(' + Math.min(1, value / total) + ')'}} /></span>
        <span>{value.toLocaleString()} {unit}{of != null && <span className="ops-ratio">{share}%</span>}</span>
      </li>
    })}
  </ol>
}

const series = [
  ['jobseeker', '求职者', '人', '#3478de'],
  ['enterprise', '企业', '家', '#9770e1'],
  ['job', '企业岗位', '个', '#139780'],
  ['resume', '简历', '份', '#d88431'],
] as const
type Counts = Record<(typeof series)[number][0], number>
type Day = Counts & { date: string }
export type Growth = { days: number; items: Day[]; totals: Counts }

const DayLines = memo(function DayLines({ items }: { items: Day[] }) {
  return <div className="ops-lines" aria-hidden="true">
    {series.map(([key,,,color]) => {
      const peak = Math.max(1, ...items.map(row => row[key]))
      const path = items.map((row, i) => (i ? 'L' : 'M') + i + ' ' + (36 - row[key] * 32 / peak)).join('')
      return <svg key={key} viewBox={'0 0 ' + (items.length - 1) + ' 40'} preserveAspectRatio="none">
        <path d={path + ' V40 H0 Z'} fill={color} fillOpacity=".12" />
        <path d={path} fill="none" stroke={color} strokeWidth="1.8" vectorEffect="non-scaling-stroke" strokeLinejoin="round"/>
      </svg>
    })}
  </div>
})

export function TrendChart({ data }: { data: Growth }) {
  const [date, setDate] = useState('')
  // A range input also changes on touch-down during a vertical page scroll.
  // Wait for a tap or intentional horizontal movement before selecting that day.
  const touch = useRef<{ x: number; y: number; day: number } | null>(null)
  const { items, totals } = data
  if (items.length < 2) return <p className="hire-sub ops-wait">暂无每日数据</p>
  const last = items.length - 1
  const selected = items.findIndex(row => row.date === date)
  const index = selected < 0 ? last : selected
  const pick = (day: number) => setDate(items[day].date)
  const row = items[index]
  const value = row.date + '，' + series.map(([key,name,unit]) => name + row[key] + unit).join('，')
  return <>
    <div className="ops-history">
      <span>期间合计</span>
      <div className="flex justify-between"><span>{items[0].date.slice(5)}</span><span>{items[last].date.slice(5)}</span></div>
      <span className="text-right">当日新增</span>
      <div className="ops-series">
        {series.map(([key, name]) => <span key={key}>{name}<b>{totals[key].toLocaleString()}</b></span>)}
      </div>
      <div className="ops-plot">
        <DayLines items={items}/>
        <span className="ops-cursor" aria-hidden="true" style={{ transform: 'translateX(' + index / last * 100 + '%)' }}/>
        <input type="range" min={0} max={last} value={index} aria-label="查看每日新增" aria-valuetext={value}
          onPointerDown={event => {
            touch.current = event.pointerType === 'touch' && event.isPrimary
              ? { x: event.clientX, y: event.clientY, day: index } : null
          }}
          onPointerMove={event => {
            const start = touch.current
            if (!start || !event.isPrimary) return
            if (Math.abs(event.clientX - start.x) > Math.max(5, Math.abs(event.clientY - start.y))) {
              touch.current = null
              pick(start.day)
            }
          }}
          onPointerCancel={() => { touch.current = null }}
          onPointerUp={() => {
            if (touch.current) pick(touch.current.day)
            touch.current = null
          }}
          onChange={event => {
            if (touch.current) touch.current.day = event.currentTarget.valueAsNumber
            else pick(event.currentTarget.valueAsNumber)
          }} />
      </div>
      <div className="ops-series text-right">
        {series.map(([key, name, unit]) => <b key={key}><span className="sr-only">{name}</span>{row[key].toLocaleString()} {unit}</b>)}
      </div>
    </div>
    <div className="flex items-center justify-center gap-2">
      <button type="button" className="hire-btn" aria-label="前一天" disabled={index === 0} onClick={() => pick(index - 1)}><ChevronLeft size={18}/></button>
      <time className="text-sm font-semibold" dateTime={row.date}>{row.date}</time>
      <button type="button" className="hire-btn" aria-label="后一天" disabled={index === last} onClick={() => pick(index + 1)}><ChevronRight size={18}/></button>
    </div>
  </>
}
