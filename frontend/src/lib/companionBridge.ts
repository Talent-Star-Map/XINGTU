import { useEffect, useState } from 'react'

/** Only an active desktop needs a heartbeat. A newly attached host announces itself. */
export function useDesktopCompanion() {
  const [available, setAvailable] = useState(false)
  useEffect(() => {
    let owns = false
    let next: number | undefined
    let expiry: number | undefined
    function cancel() {
      window.clearTimeout(next)
      window.clearTimeout(expiry)
      next = expiry = undefined
    }
    function apply(value: boolean) {
      cancel()
      owns = value
      setAvailable(value)
      if (value && !document.hidden) next = window.setTimeout(request, 5000)
    }
    function receive(event: MessageEvent) {
      if (event.source === window && event.origin === location.origin &&
          event.data?.type === 'xingtu-desktop-state') apply(event.data.available === true)
    }
    function request() {
      if (document.hidden || expiry !== undefined) return
      window.clearTimeout(next)
      // Keep ownership steady while the extension replies after a background tab returns.
      if (owns) expiry = window.setTimeout(() => apply(false), 7000)
      window.postMessage({ type: 'xingtu-desktop-status-request' }, location.origin)
    }
    function resume() {
      if (document.hidden) cancel()
      else request()
    }
    window.addEventListener('message', receive)
    window.addEventListener('focus', request)
    document.addEventListener('visibilitychange', resume)
    request()
    return () => {
      cancel()
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('focus', request)
      window.removeEventListener('message', receive)
    }
  }, [])
  return available
}
