import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react'

interface Props {
  scope: string
  page: number
  size: number
  total: number | null
  onPage: (page: number) => void
}

// The parent keys this component by the applied filters. Moving within one
// search keeps its running count, but changing the search discards it.
export default function JobPager({ scope, page, size, total, onPage }: Props) {
  const pager = useRef<HTMLElement>(null)
  const [input, setInput] = useState('')
  const [count, setCount] = useState<number | null>(null)
  const [failed, setFailed] = useState(false)
  const pending = total === null && count === null

  useEffect(() => {
    if (!pending || failed || !pager.current) return
    const op = new AbortController()
    let active = true
    let timer = 0
    let observer: IntersectionObserver | undefined
    async function read() {
      if (!active || timer) return
      observer?.disconnect()
      timer = window.setTimeout(() => op.abort(), 30000)
      try {
        const params = new URLSearchParams(scope)
        params.set('count', 'only')
        const response = await fetch('/api/jobs?' + params, { signal: op.signal })
        const data = await response.json()
        if (!response.ok || !data.success || !Number.isSafeInteger(data.total) || data.total < 0
          || (params.has('period') && data.period !== params.get('period'))) throw new Error()
        if (active) setCount(data.total)
      } catch {
        if (active) setFailed(true)
      } finally {
        window.clearTimeout(timer)
      }
    }
    if (typeof IntersectionObserver === 'undefined') void read()
    else {
      observer = new IntersectionObserver(entries => {
        if (entries.some(item => item.isIntersecting)) void read()
      }, { rootMargin: '540px 0px' })
      observer.observe(pager.current)
    }
    return () => {
      active = false
      observer?.disconnect()
      window.clearTimeout(timer)
      op.abort()
    }
  }, [scope, pending, failed])

  // A page with another row is newer evidence than a conflicting count.
  const stale = total === null && count !== null && count <= page * size
  const found = total ?? (stale ? null : count)
  const last = found === null ? null : Math.max(1, Math.ceil(found / size))
  // Keep existing page targets in place while the remaining pages arrive.
  const start = Math.max(1, total === null ? page - 2 : Math.min(page - 2, (last ?? page) - 4))
  const length = Math.min(5, (last ?? page + 1) - start + 1)
  const validInput = input && Number.isSafeInteger(Number(input)) && Number(input) >= 1
    && last !== null && Number(input) <= last

  function go(target: number) {
    if (!Number.isSafeInteger(target) || target <= 0 || (last && target > last)) return
    setInput('')
    if (target !== page) onPage(target)
  }

  return (
    <nav ref={pager} aria-label="岗位分页" className="xt-job-pager pt-4 text-sm tabular-nums">
      <div className="flex items-center justify-center gap-1">
        <button disabled={page === 1} onClick={() => go(1)} aria-label="第一页">
          <ChevronsLeft className="size-4" />
        </button>
        <button disabled={page === 1} onClick={() => go(page - 1)} aria-label="上一页">
          <ChevronLeft className="size-4" />
        </button>
        <div className="xt-job-pages flex items-center justify-center gap-1" data-deferred={total === null}>
          {Array.from({ length }, (_, i) => start + i).map(n => (
            <button key={n} aria-current={n === page ? 'page' : undefined} onClick={() => go(n)}>{n}</button>
          ))}
        </div>
        <button disabled={page === last} onClick={() => go(page + 1)} aria-label="下一页">
          <ChevronRight className="size-4" />
        </button>
        <button disabled={!last || page === last} onClick={() => last && go(last)} aria-label="最后一页">
          <ChevronsRight className="size-4" />
        </button>
      </div>
      <div className="xt-job-jump flex items-center justify-center gap-2">
        {last === null ? (failed || stale
          ? <button className="xt-link px-2" onClick={() => {
              setCount(null)
              setFailed(false)
            }}>重新统计岗位总数</button>
          : <span role="status">正在统计岗位总数…</span>
        ) : <>
          <span role="status">共 {found?.toLocaleString()} 条</span>
          <input type="number" inputMode="numeric" min={1} max={last} value={input} aria-label="跳转到页码"
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') go(Number(input)) }} />
          <span>/ {last} 页</span>
          <button className="xt-link" disabled={!validInput} onClick={() => go(Number(input))}>跳转</button>
        </>}
      </div>
    </nav>
  )
}
