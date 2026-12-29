import { useEffect, useState } from 'react'

/** Desktop ownership comes from the installed companion extension, never from URL parameters. */
export function useDesktopCompanion() {
  const [available, setAvailable] = useState(false)
  useEffect(() => {
    let lastReply = 0
    const receive = (event: MessageEvent) => {
      if (event.source === window && event.origin === location.origin && event.data?.type === 'xingtu-desktop-state') { lastReply = Date.now(); setAvailable(event.data.available === true) }
    }
    const request = () => {
      if (document.hidden) return
      if (Date.now() - lastReply > 12000) setAvailable(false)
      window.postMessage({ type: 'xingtu-desktop-status-request' }, location.origin)
    }
    window.addEventListener('message', receive)
    window.addEventListener('focus', request)
    let timer: number | undefined
    const resume = () => {
      window.clearInterval(timer)
      if (document.hidden) return
      request()
      timer = window.setInterval(request, 5000)
    }
    document.addEventListener('visibilitychange', resume)
    resume()
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('focus', request)
      window.removeEventListener('message', receive)
    }
  }, [])
  return available
}
