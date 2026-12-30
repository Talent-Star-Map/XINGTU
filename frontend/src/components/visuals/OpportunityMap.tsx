import { useEffect, useMemo, useRef, useState } from 'react'
import mapUrl from '../../assets/maps/china-provinces.paths.json?url'
import { EmptyVisual } from './VisualPrimitives'

export interface RegionStat { city: string; jobs: number; companies: number; salary_samples: number; median_salary_k: number | null; q1: number | null; q3: number | null; minimum: number | null; maximum: number | null }

type Region = { name: string; d: string }
let geometry: Region[] | undefined
let pending: Promise<Region[]> | undefined

// Only public geometry is reusable. A failed file request must be retryable.
function readRegions() {
  return pending ??= fetch(mapUrl).then(async response => {
    if (!response.ok) throw new Error('map')
    const regions: Region[] = await response.json()
    if (!Array.isArray(regions) || !regions.length || regions.some(r => !r?.name || !r.d)) throw new Error('map')
    geometry = regions
    return geometry
  }).finally(() => { pending = undefined })
}

function useRegions(enabled: boolean) {
  const slot = useRef<HTMLDivElement>(null)
  const [regions, setRegions] = useState(geometry)
  const [error, setError] = useState(false)
  useEffect(() => {
    const el = slot.current
    if (!enabled || !el || regions || error) return
    let active = true
    const load = () => {
      if (geometry) setRegions(geometry)
      else readRegions().then(
        data => { if (active) setRegions(data) },
        () => { if (active) setError(true) },
      )
    }
    let observer: IntersectionObserver | undefined
    if (typeof IntersectionObserver === 'undefined') load()
    else {
      // Observe the shell's actual scroller so clipping at its edge doesn't
      // consume the lead time for the map download.
      observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          observer?.disconnect()
          load()
        }
      }, { root: el.closest('main'), rootMargin: '460px 0px' })
      observer.observe(el)
    }
    return () => { active = false; observer?.disconnect() }
  }, [enabled, error, regions])
  return { slot, regions, error, retry: () => setError(false) }
}

export default function OpportunityMap({ rows, selected, onPick }: {
  rows: RegionStat[]; selected: string; onPick: (province: string) => void
}) {
  const { slot, regions, error, retry } = useRegions(rows.length > 0)
  const [mode, setMode] = useState<'jobs' | 'companies' | 'salary'>('jobs')
  const [hover, setHover] = useState('')
  const [preview, setPreview] = useState('')
  const values = useMemo(() => new Map(rows.map(row => [row.city, row])), [rows])
  const value = (row?: RegionStat) => !row ? null : mode === 'salary' ? row.salary_samples >= 3 ? row.median_salary_k : null : row[mode]
  const max = Math.max(1, ...rows.map(row => value(row) || 0))
  // One Tab stop between the province picker and its city buttons. Browsing
  // with the arrow keys previews another region without changing the filter.
  const focused = values.has(preview) ? preview : ''
  const entry = focused || selected || regions?.find(region => values.has(region.name))?.name
  const highlighted = focused || selected || hover
  const active = values.get(highlighted)
  const unit = mode === 'salary' ? 'K/月' : mode === 'jobs' ? '条岗位' : '家企业'
  const quantity = (row: RegionStat) => value(row) === null ? '样本不足' : `${value(row)}${unit}`
  let summary = '选择地区查看城市。灰色表示该指标样本不足，不能据此判断当地没有招聘。'
  if (active) {
    const salary = active.salary_samples >= 3 && active.median_salary_k !== null
      ? `${active.salary_samples}条薪资 · 中位数${active.median_salary_k}K/月`
      : '薪资样本不足3条'
    summary = focused && focused !== selected
      ? `预览${focused} · ${quantity(active)} · 按回车选择`
      : `${highlighted} · ${active.jobs}条岗位 · ${active.companies}家企业 · ${salary}`
  }
  return <div>
    <div className="flex gap-2 mb-2 flex-wrap">{([['jobs', '岗位数量'], ['companies', '招聘企业数'], ['salary', '薪资中位数']] as const).map(([key, title]) => <button key={key} aria-pressed={mode === key} onClick={() => setMode(key)} className="text-xs px-3 py-2 rounded-lg border" style={{ borderColor: mode === key ? 'var(--color-primary)' : 'var(--color-outline-variant)', color: mode === key ? 'var(--color-primary)' : undefined }}>{title}</button>)}</div>
    {!rows.length ? <EmptyVisual>暂无可映射到国内省级区域的岗位</EmptyVisual> : <>
    <select aria-label="查看省级区域下的城市" className="mb-2 w-full border rounded-lg px-2 py-2 text-sm bg-[var(--color-surface-container-lowest)]"
      value={selected} onChange={e => { setHover(''); onPick(e.target.value) }}>
      <option value="">选择省级区域查看城市</option>
      {rows.map(row => <option key={row.city} value={row.city}>{row.city} · {quantity(row)}</option>)}
    </select>
    <div ref={slot} className="aspect-[700/540]">
    {!regions ? <div className="flex h-full items-center justify-center text-center text-sm" role="status">
      {error ? <div>地图未能加载，仍可从上方选择地区。
        <button className="block mx-auto py-2 px-4 underline text-[var(--color-primary)]" onClick={retry}>重试地图</button>
      </div> : '正在加载地图…'}
    </div> : <svg viewBox="0 0 700 540" className="w-full h-auto" aria-label="采集范围内IT招聘分布地图" role="group"
      aria-description="方向键浏览，回车或空格选择或取消，Tab 离开地图。">
      {regions.map(({ name, d }) => {
        const row = values.get(name)
        const n = value(row)
        const ratio = n === null ? 0 : Math.sqrt(n / max)
        const focus = highlighted === name
        const label = `${name} · ${n === null ? '无有效样本' : `${n}${unit}`}`
        return <path key={name} d={d} fill={n === null ? '#e6e9ef' : `hsl(228 74% ${94 - ratio * 42}%)`}
          stroke={focus ? '#122360' : '#fff'} strokeWidth={focus ? 1.75 : .55} vectorEffect="non-scaling-stroke"
          onPointerEnter={e => { if (row && !selected && e.pointerType !== 'touch') setHover(name) }}
          onPointerLeave={() => setHover('')}
          onFocus={e => { if (e.currentTarget.matches(':focus-visible')) setPreview(name) }}
          onBlur={() => setPreview('')}
          onClick={() => { if (row) { setHover(''); onPick(name) } }}
          onKeyDown={e => {
            if (!row || e.ctrlKey || e.metaKey || e.altKey) return
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              if (!e.repeat) { setHover(''); onPick(name) }
              return
            }
            const map = e.currentTarget.ownerSVGElement
            if (!map || !['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
            e.preventDefault()
            const items = Array.from(map.querySelectorAll<SVGPathElement>('path[role="button"]'))
            const delta = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1
            const next = (items.indexOf(e.currentTarget) + delta + items.length) % items.length
            items[e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : next]?.focus()
          }}
          tabIndex={row ? (entry === name ? 0 : -1) : undefined} role={row ? 'button' : 'img'} aria-pressed={row ? selected === name : undefined}
          aria-label={label} className={row ? 'cursor-pointer transition-colors' : ''}>
          <title>{label}</title>
        </path>
      })}
    </svg>}
    </div>
    <div className="flex gap-2 items-center mb-2 text-xs" aria-hidden="true">
      {mode === 'salary' ? '低' : '少'}<span className="w-20 rounded h-2 bg-gradient-to-r from-[#e5eaff] to-[#3b55d6]" />{mode === 'salary' ? '高' : '多'}
      <span className="ml-2 w-3 h-3 rounded bg-[#e6e9ef]" />样本不足
    </div>
    <div className="text-xs min-h-[3.25em] leading-relaxed text-[var(--color-on-surface-variant)]">{summary}</div>
    </>}
    <p className="text-xs text-[var(--color-on-surface-variant)]">省级边界：阿里云DataV公开地图数据；招聘地点映射到省级，不代表企业注册地。仅为本次采集样本。</p>
  </div>
}
