import { useEffect, useState } from 'react'

export async function hiringApi<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch('/api/enterprise/' + path, {
    ...options,
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
  })
  const result = await response.json().catch(() => null)
  if (!response.ok || !result?.success) {
    const detail = Array.isArray(result?.detail) ? result.detail[0]?.msg?.replace(/^Value error, /, '') : result?.detail
    const hint = result?.error?.message || detail
    throw new HiringError(typeof hint === 'string' && /[\u4e00-\u9fa5]/.test(hint) && hint.length <= 120
      ? hint : response.status === 422 ? '请检查输入格式和长度' : '请求未完成，请稍后重试')
  }
  return result.data
}

class HiringError extends Error {}
export const errorText = (e: unknown) => e instanceof HiringError ? e.message : '连接中断，请检查网络后重试'

/** Keep the last layout during refresh, but never enable actions for stale filters. */
export function useHiringList<T>(path: string) {
  const [generation, setGeneration] = useState(0)
  const [result, setResult] = useState<{data?: T; key: string; scope?:string; error?: string}>({ key: '' })
  const key = generation + ':' + path
  useEffect(() => {
    const controller = new AbortController()
    const {signal} = controller
    hiringApi<T>(path, {signal}).then(data => {
      if (!signal.aborted) setResult({key, data, scope:path})
    }).catch(e => {
      if (!signal.aborted) setResult(previous => ({key, data: previous.data, error: errorText(e)}))
    })
    return () => controller.abort()
  }, [path, key])
  const loading = result.key !== key
  return {data: result.data, scope:result.scope, loading, error: loading ? '' : result.error, reload: () => setGeneration(g => g + 1)}
}

export function useUnsavedChanges(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return
    const prompt = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', prompt)
    return () => window.removeEventListener('beforeunload', prompt)
  }, [dirty])
}
