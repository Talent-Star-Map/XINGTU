import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { InboxRole } from './useUnreadBadge'

export interface Message {
  id: number
  sender_type: string
  content: string
  is_read: number
  created_at: string
}

function merge(current: Message[], received: Message[]) {
  const known = new Set(current.map(m => m.id))
  const extra = received.filter(m => !known.has(m.id))
  return extra.length ? current.concat(extra).sort((a, b) => a.id - b.id) : current
}

// Only acknowledge incoming bubbles actually shown in this dialog. A reply in flight or
// unread history above the viewport must survive an acknowledgement.
function useReceipts(list: React.RefObject<HTMLDivElement | null>, url: string, items: Message[]) {
  const acknowledged = useRef(new Set<number>())
  useEffect(() => {
    const root = list.current
    if (!root || !items.length || !('IntersectionObserver' in window)) return
    const visible = new Set<number>()
    let timer: number | undefined
    let active = true
    let pending = false
    const flush = async () => {
      if (!active || pending || document.hidden || !root.closest('dialog[open]')) return
      const ids = [...visible].filter(id => !acknowledged.current.has(id)).slice(0, 200)
      if (!ids.length) return
      pending = true
      try {
        const response = await fetch(url, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids }), signal: AbortSignal.timeout(12000),
        })
        if (!response.ok || !(await response.json()).success) throw Error()
        ids.forEach(id => acknowledged.current.add(id))
        window.dispatchEvent(new Event('xingtu:msg-read'))
        if (active) timer = window.setTimeout(flush, 240)
      } catch {
        // Retry only if the messages are still on screen.
        if (active) timer = window.setTimeout(flush, 15000)
      } finally { pending = false }
    }
    const observe = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const id = Number((entry.target as HTMLElement).dataset.incoming)
        if (entry.isIntersecting && entry.intersectionRect.height > 0) visible.add(id)
        else visible.delete(id)
      }
      clearTimeout(timer)
      timer = window.setTimeout(flush, 240)
    }, { root, threshold: [0, 0.02] })
    root.querySelectorAll<HTMLElement>('[data-incoming]').forEach(el => {
      if (!acknowledged.current.has(Number(el.dataset.incoming))) observe.observe(el)
    })
    document.addEventListener('visibilitychange', flush)
    return () => {
      active = false
      clearTimeout(timer)
      observe.disconnect()
      document.removeEventListener('visibilitychange', flush)
    }
  }, [items, list, url])
}

export function useMessageHistory(role: InboxRole, record: number, waiting: boolean) {
  const url = '/api/' + role + '/messages/' + record
  const list = useRef<HTMLDivElement>(null)
  const [messages, setMessages] = useState<Message[]>([])
  const [ready, setReady] = useState(false)
  const [company, setCompany] = useState<string>()
  const [paused, setPaused] = useState(false)
  const [hasOlder, setOlder] = useState(false)
  const [loadingPast, setLoadingPast] = useState(false)
  const [more, setMore] = useState(false)
  const [error, setError] = useState<'' | 'load' | 'refresh' | 'past'>('')
  const [revision, retry] = useState(0)
  const latest = useRef(0)
  const tail = useRef(true)
  const viewport = useRef<{ width: number; height: number } | null>(null)
  const anchor = useRef<{ node: HTMLElement; y: number } | null>(null)
  const pastRequest = useRef<AbortController | null>(null)
  useReceipts(list, '/api/' + role + '/messages/read?match_record_id=' + record, messages)

  const read = useCallback(async (query: string, signal: AbortSignal) => {
    const res = await fetch(url + '?size=50&' + query, { signal })
    const body = await res.json()
    if (!res.ok || !body.success || !Array.isArray(body.data?.messages)) throw Error()
    return body.data as { messages: Message[]; has_older: boolean; has_newer: boolean; company?: string; can_send?: boolean }
  }, [url])

  useEffect(() => {
    if (waiting) return
    const request = new AbortController()
    const { signal } = request
    let timer: number | undefined
    let fetching = false
    const sync = async () => {
      if (fetching || document.hidden || signal.aborted) return
      clearTimeout(timer)
      fetching = true
      let wait = 15000
      try {
        const incoming = await read(ready ? 'after=' + latest.current : 'latest=true', signal)
        if (signal.aborted) return
        setPaused(incoming.can_send === false)
        setCompany(incoming.company)
        const rows = incoming.messages
        if (rows.length) {
          latest.current = rows[rows.length - 1].id
          setMessages(prev => merge(prev, rows))
          if (!tail.current) setMore(true)
        }
        if (!ready) {
          setOlder(incoming.has_older)
          setReady(true)
        }
        if (incoming.has_newer) wait = 300
        setError(prev => prev === 'past' ? prev : '')
      } catch {
        if (!signal.aborted) setError(ready ? 'refresh' : 'load')
      } finally {
        fetching = false
        if (ready && !signal.aborted) timer = window.setTimeout(sync, wait)
      }
    }
    // The first response is already current. Subsequent refreshes request only new ids.
    if (!ready || revision) void sync()
    else timer = window.setTimeout(sync, 15000)
    document.addEventListener('visibilitychange', sync)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', sync)
      request.abort()
    }
  }, [waiting, read, revision, ready])

  useEffect(() => () => pastRequest.current?.abort(), [])
  async function previous() {
    if (pastRequest.current || !messages.length) return
    const req = new AbortController()
    pastRequest.current = req
    setLoadingPast(true)
    try {
      const data = await read('before=' + messages[0].id, req.signal)
      if (req.signal.aborted) return
      const node = list.current?.querySelector<HTMLElement>('[data-bubble]')
      if (node && data.messages.length) {
        anchor.current = { node, y: node.getBoundingClientRect().top }
        tail.current = false
      }
      setMessages(prev => merge(prev, data.messages))
      setOlder(data.has_older)
      setError('')
    } catch {
      if (!req.signal.aborted) setError('past')
    } finally {
      pastRequest.current = null
      if (!req.signal.aborted) setLoadingPast(false)
    }
  }
  const end = () => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight
    tail.current = true
    setMore(false)
  }
  // A growing composer or a resized window changes the space left for messages.
  // Keep the bottom pinned only if the reader hasn't scrolled up.
  useLayoutEffect(() => {
    const el = list.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const resize = new ResizeObserver(() => {
      viewport.current = { width: el.clientWidth, height: el.clientHeight }
      if (tail.current && !anchor.current) el.scrollTop = el.scrollHeight
    })
    resize.observe(el)
    return () => resize.disconnect()
  }, [])
  useLayoutEffect(() => {
    const saved = anchor.current
    if (!list.current) return
    if (saved) {
      list.current.scrollTop += saved.node.getBoundingClientRect().top - saved.y
      anchor.current = null
    } else if (tail.current) end()
  }, [messages, ready])
  function scrolled() {
    const el = list.current
    if (!el) return
    // Replacing selected text can clamp scrollTop before ResizeObserver fires.
    // Wait for the new box before interpreting that event as scrolling away.
    const previous = viewport.current
    if (tail.current && previous &&
        (el.clientHeight !== previous.height || el.clientWidth !== previous.width)) return
    tail.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32
    if (tail.current && more) setMore(false)
  }
  function sent(row: Message) {
    tail.current = true
    setMessages(prev => merge(prev, [row]))
  }
  function refresh() {
    setError('')
    if (error === 'past') void previous()
    else retry(n => n + 1)
  }
  return { list, scrolled, end, sent, more, messages, hasOlder, previous, loadingPast, error, refresh, ready, company, paused }
}
