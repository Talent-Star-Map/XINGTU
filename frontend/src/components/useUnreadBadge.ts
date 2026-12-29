import { useEffect, useState } from 'react'

export type InboxRole = 'enterprise' | 'jobseeker'

/** Keep counts scoped to the mounted account. Acknowledgements supersede any pending poll. */
export function useUnreadBadge(role: InboxRole) {
  const [count, setCount] = useState(0)
  useEffect(() => {
    let active: AbortController | undefined
    let timer: number | undefined
    const poll = async () => {
      clearTimeout(timer)
      active?.abort()
      if (document.hidden) return
      const request = new AbortController()
      active = request
      try {
        const response = await fetch('/api/' + role + '/unread-total', { signal: request.signal })
        const data = await response.json()
        if (!request.signal.aborted && response.ok && data.success && Number.isInteger(data.data?.unread_total)) {
          setCount(data.data.unread_total)
        }
      } catch { /* preserve the last known unread count */ }
      finally {
        if (!request.signal.aborted) timer = window.setTimeout(poll, 20000)
      }
    }
    const accept = (event: Event) => {
      const { role: sender, total } = (event as CustomEvent).detail
      if (sender !== role || !Number.isInteger(total)) return
      active?.abort()
      clearTimeout(timer)
      setCount(total)
      if (!document.hidden) timer = window.setTimeout(poll, 20000)
    }
    void poll()
    document.addEventListener('visibilitychange', poll)
    window.addEventListener('xingtu:msg-read', poll)
    window.addEventListener('xingtu:inbox', accept)
    return () => {
      clearTimeout(timer)
      active?.abort()
      document.removeEventListener('visibilitychange', poll)
      window.removeEventListener('xingtu:msg-read', poll)
      window.removeEventListener('xingtu:inbox', accept)
    }
  }, [role])
  return count
}
