import { useCallback, useEffect, useState } from 'react'

// All visible charts share one clock. A quick visit to a source link should
// not reset a selection or trigger two back-to-back refreshes on return.
export function useTrendRefresh() {
  const [revision, setRevision] = useState(0)
  const refresh = useCallback(() => setRevision(value => value + 1), [])
  useEffect(() => {
    const deadline = Date.now() + 60_000
    let timer: number
    const tick = () => {
      window.clearTimeout(timer)
      if (document.hidden) return
      const delay = deadline - Date.now()
      if (delay <= 0) refresh()
      else timer = window.setTimeout(tick, delay)
    }
    tick()
    document.addEventListener('visibilitychange', tick)
    return () => { window.clearTimeout(timer); document.removeEventListener('visibilitychange', tick) }
  }, [refresh, revision])
  return { revision, refresh }
}

type Sample<T> = { path: string; value: T }

// One outstanding request per source. A retained result is only valid for
// the same query. Failed refreshes must not relabel another filter's data.
export function useTrendSource<T>(path: string | null, revision: number) {
  const [retryId, retry] = useState(0)
  const [sample, setSample] = useState<Sample<T>>()
  const [result, setResult] = useState<{ request: string; failed: boolean }>()
  const request = JSON.stringify([path, revision, retryId])
  useEffect(() => {
    setResult(undefined)
    if (!path) return
    const controller = new AbortController()
    const timeout = window.setTimeout(() => {
      controller.abort()
      setResult({ request, failed: true })
    }, 20_000)
    const token = localStorage.getItem('xingtu_token')
    fetch(path, { signal: controller.signal, headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then(response => {
        if (!response.ok) throw new Error()
        return response.json()
      })
      .then(payload => {
        if (controller.signal.aborted) return
        if (!payload.success || payload.data == null || payload.data.status === 'unavailable') throw new Error()
        setSample({ path, value: payload.data })
        setResult({ request, failed: false })
      })
      .catch(() => { if (!controller.signal.aborted) setResult({ request, failed: true }) })
      .finally(() => window.clearTimeout(timeout))
    return () => { controller.abort(); window.clearTimeout(timeout) }
  }, [path, request])
  return {
    data: sample?.path === path ? sample.value : undefined, previous: sample?.value,
    loading: !!path && request !== result?.request,
    failed: !!path && request === result?.request && result.failed,
    retry: () => retry(value => value + 1),
  }
}

export function sourceTime(value?: string | null) {
  if (!value) return '暂无记录'
  const normalized = value.replace(' ', 'T')
  const date = new Date(/(?:Z|[+-]\d\d:\d\d)$/.test(normalized) ? normalized : `${normalized}Z`)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
}
