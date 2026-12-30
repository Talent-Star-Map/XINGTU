import { useEffect, useMemo, useRef, useState } from 'react'

type Word = { name: string; count: number }
type PlacedWord = Word & { x: number; y: number; size: number; color: string }
const colors = ['blue', 'green', 'purple', 'orange', 'red']

// Horizontal bands inside the three letter strokes, in 720 × 360 viewBox units.
// Fit only the leading labels. The accessible list below the chart includes every tag.
const bands = [
  [62, 40, 248], [62, 84, 248], [60, 274, 250], [60, 318, 250],
  [188, 182, 166], [188, 226, 166], [493, 117, 208], [493, 161, 208],
  [544, 274, 150], [544, 318, 150],
  [19, 142, 86], [19, 230, 86], [19, 186, 86], [391, 50, 76],
  [548, 59, 90], [548, 218, 90], [391, 117, 76], [391, 293, 76],
  [391, 205, 76], [391, 161, 76], [391, 249, 76],
] as const

export function packGitWords(words: Word[], minimum: number): PlacedWord[] {
  const ctx = document.createElement('canvas').getContext('2d')
  if (!ctx) return []
  ctx.font = '600 100px Arial, sans-serif'
  const rows = bands.map(([left, y, width]) => ({ left, y, free: Number(width), items: [] as PlacedWord[] }))
  const max = Math.max(1, words[0]?.count ?? 0)
  let colored = 0
  for (const word of words.slice(0, 40)) {
    const ratio = ctx.measureText(word.name).width / 100
    if (!ratio) continue
    const wanted = Math.min(36, Math.max(minimum, 16 + 20 * Math.sqrt(word.count / max)))
    // Leave a gutter on both sides even for mixed-script tags.
    let slot: typeof rows[number] | undefined
    let size = 0
    for (const row of rows) {
      const fit = Math.min(wanted, Math.floor((row.free - 10) / ratio))
      if (fit < minimum || fit < size || (fit === size && slot && row.free >= slot.free)) continue
      slot = row
      size = fit
    }
    if (!slot) continue
    const used = size * ratio + 10
    slot.items.push({ ...word, x: slot.left + used / 2, y: slot.y, size, color: colors[colored++ % colors.length] })
    slot.left += used
    slot.free -= used
  }
  return rows.flatMap(row => row.items.map(word => ({ ...word, x: word.x + row.free / 2 })))
}

// Observe the shared plot. A change of view can then draw at the known width immediately.
export function useGitPlot(hasData: boolean) {
  const plot = useRef<HTMLDivElement>(null)
  const [minimum, setMinimum] = useState(0)
  useEffect(() => {
    const node = plot.current
    if (!node) return
    const adjust = (width: number) => setMinimum(width < 305 ? 36 : width < 450 ? 30 : width < 550 ? 21 : 17)
    const observer = new ResizeObserver(([entry]) => adjust(Math.min(entry.contentRect.width, 720)))
    observer.observe(node)
    return () => observer.disconnect()
  }, [hasData])
  return { plot, minimum }
}

export default function GitWordCloud({ words, minimum, selected, onPick }: {
  words: Word[]; minimum: number; selected: string; onPick: (name: string) => void
}) {
  const placed = useMemo(() => minimum ? packGitWords(words, minimum) : [], [words, minimum])
  const highlighted = placed.some(item => item.name === selected)
  return <svg viewBox="0 0 720 360" aria-label="GitHub每日技术标签词云" role="img" className="xt-screen w-full h-auto max-h-[360px]">
    <g fill="var(--color-primary)" opacity=".075">
      <path d="M352 106H153Q112 106 112 148V208Q112 254 158 254H253V244H183V144H358V240Q358 350 231 350H151Q9 350 9 210V151Q9 10 151 10H245Q352 10 352 106Z" />
      <rect x="386" y="11" width="86" height="77" rx="26" />
      <rect x="386" y="97" width="86" height="248" rx="14" />
      <path d="M541 17H646V92H706V189H646V226Q646 251 671 251H703V349H642Q541 349 541 248V189H488V92H541Z" />
    </g>
    {placed.map(word => <text key={word.name} x={word.x} y={word.y} textAnchor="middle" dominantBaseline="central"
      fontFamily="Arial, sans-serif" fontWeight="600" fontSize={word.size}
      fill={highlighted && selected !== word.name ? 'var(--color-on-surface-variant)' : `var(--accent-${word.color})`}
      textDecoration={selected === word.name ? 'underline' : undefined}
      onClick={() => onPick(word.name)} className="cursor-pointer hover:underline transition-colors">
      <title>{word.name} · {word.count} 个仓库</title>{word.name}
    </text>)}
  </svg>
}
