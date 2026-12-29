import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom'
import { EPNav, type EPNavParams, type EPPage } from './NavContext'

type Visit = { key: string; page: EPPage; depth: number; params: EPNavParams; scroll?: number }
const route = (page: EPPage) => '/#/enterprise/' + page
const pageFrom = (hash: string): EPPage => {
  const name = hash.match(/^#\/enterprise\/(\w+)$/)?.[1]
  switch (name) {
    case 'jobs': case 'board': case 'talent': case 'market': case 'company': case 'messages': return name
    default: return 'dashboard'
  }
}

// Only the section name travels with the URL. Search terms and job filters live
// for at most 24 visits in this signed-in workspace, never in browser storage.
export function useEnterpriseNavigation() {
  const { key, hash } = useLocation()
  const navigate = useNavigate()
  const action = useNavigationType()
  const [visit, setVisit] = useState<Visit>(() => ({key, page: pageFrom(hash), depth: 0, params: {}}))
  const past = useRef(new Map<string, Visit>())
  const pending = useRef<{ page: EPPage; params: EPNavParams } | undefined>(undefined)
  const main = useRef<HTMLElement>(null)
  const beforeLeave = useRef<(() => Promise<boolean>) | null>(null)
  const attempt = useRef(0)

  const remember = useCallback((params: EPNavParams) => {
    past.current.set(visit.key, {...visit, params})
  }, [visit])

  async function setPage(page: EPPage, params: EPNavParams = {}) {
    if (page === visit.page) return
    const ticket = ++attempt.current
    if (beforeLeave.current && !await beforeLeave.current()) return
    if (ticket !== attempt.current) return
    pending.current = {page, params}
    navigate(route(page))
  }

  useLayoutEffect(() => {
    if (key === visit.key) return
    const ticket = ++attempt.current
    const cache = past.current
    const page = pageFrom(hash)
    const previous = cache.get(key)
    const intent = pending.current
    pending.current = undefined
    const change = async () => {
      if (action === 'POP') {
        // Back dismisses only the top panel. Its own cancel handler protects
        // unfinished edits and ignores dismissal while a save is in flight.
        const panel = document.querySelector('.xt-enterprise dialog[open]:focus-within')
          ?? Array.from(document.querySelectorAll('.xt-enterprise dialog[open]')).pop()
        if (panel) panel.dispatchEvent(new Event('cancel', {cancelable: true}))
        const stay = panel || (beforeLeave.current && !await beforeLeave.current())
        if (ticket !== attempt.current) return
        if (stay) {
          if (previous && previous.depth !== visit.depth) navigate(visit.depth - previous.depth)
          else navigate(route(visit.page), {replace: true})
          return
        }
      }
      cache.set(visit.key, {...(cache.get(visit.key) ?? visit), scroll: main.current?.scrollTop})
      if (cache.size > 24) cache.delete(cache.keys().next().value!)
      if (previous && action === 'POP' && previous.page === page) setVisit(previous)
      else setVisit({
        key, page, depth: visit.depth + (action === 'REPLACE' ? 0 : 1),
        params: action === 'PUSH' && intent?.page === page ? intent.params : {},
      })
    }
    void change()
    return () => { ++attempt.current }
  }, [visit, key, hash, action, navigate])

  return {main, page: visit.page, params: visit.params, scroll: visit.scroll, remember, beforeLeave, setPage}
}

export function useHiringReturn(ready: boolean) {
  const {scroll} = EPNav.use()
  const list = useRef<HTMLElement>(null)
  const restore = useRef(scroll)
  useLayoutEffect(() => {
    if (!ready || !restore.current) return
    const main = list.current?.closest('main')
    if (main) main.scrollTop = restore.current
    restore.current = undefined
  }, [ready])
  return list
}
