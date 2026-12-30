import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { MatchSession } from './matchSession'

const fields = {
  match: ['jt_search'],
  'job-detail': ['jt_search', 'jt_job_detail', 'jt_diagnosis_skills'],
  diagnosis: ['jt_search', 'jt_diagnosis_job', 'jt_diagnosis_skills', 'jt_diagnosis_result'],
} as const

type Page = keyof typeof fields
type Field = typeof fields[Page][number]
type Visit = { id: string; page: Page; values: Partial<Record<Field, string | null>> }
const budget = 256_000

function visits(session: MatchSession): Visit[] {
  try {
    const rows = JSON.parse(session.getItem('jt_visits') || '[]')
    if (Array.isArray(rows)) return rows.filter(v => typeof v?.id === 'string' && v.values && typeof v.values === 'object')
  } catch { /* Leave a damaged tab history out of the next selection. */ }
  return []
}

function restore(session: MatchSession, page: Page) {
  const mark = history.state?.xtMatchVisit
  if (mark?.page === page) {
    // A missing entry may have belonged to another account. Never substitute
    // the latest job, skill set or resume analysis from this account.
    const prior = visits(session).find(v => v.id === mark.id && v.page === page)
    if (prior || page !== 'match') return prior ?? null
  }
  const values: Visit['values'] = {}
  if (mark?.page !== page) {
    for (const key of fields[page]) values[key] = session.getItem(key)
  }
  // A completed analysis carries its own job. A resume preview, however,
  // still needs its companion skill list until an analysis is saved.
  if (values.jt_diagnosis_result) delete values.jt_diagnosis_job
  const id = crypto.getRandomValues(new Uint32Array(4)).join('-')
  return { id, page, values }
}

/** Browser history only carries an opaque handle. Keep at most 24 entries in
 * the owner's tab and write on departure, never in the keystroke path. */
export function useMatchVisit(session: MatchSession, page: Page) {
  const [restored] = useState(() => history.state?.xtMatchVisit?.page === page)
  const [visit] = useState(() => restore(session, page))
  const latest = useRef(visit)
  const remember = useCallback((key: Field, value: string) => {
    const current = latest.current
    if (!current) return
    const values = { ...current.values, [key]: value }
    if (key === 'jt_diagnosis_result') {
      delete values.jt_diagnosis_job
      delete values.jt_diagnosis_skills
    }
    latest.current = { ...current, values }
  }, [])
  useLayoutEffect(() => {
    if (!visit || !session.current()) return
    if (location.hash.replace(/^#\/?/, '').split('?')[0] !== page) return
    try {
      history.replaceState({ ...history.state, xtMatchVisit: { id: visit.id, page } }, '')
    } catch { return }
    if (restored && page !== 'match') {
      if (visit.values.jt_search) session.setItem('jt_search', visit.values.jt_search)
      else session.removeItem('jt_search')
    }
    function save() {
      const entry = latest.current
      if (!entry || !session.current()) return
      if (page === 'match' && entry.values.jt_search) session.setItem('jt_search', entry.values.jt_search)
      const rows = visits(session).filter(v => v.id !== entry.id).slice(0, 23)
      const parts: string[] = []
      let space = budget - 2
      for (const row of [entry, ...rows]) {
        const part = JSON.stringify(row)
        if (part.length > space) break
        parts.push(part)
        space -= part.length + 1
      }
      if (!parts.length) return
      if (!session.setItem('jt_visits', '[' + parts.join(',') + ']')) {
        session.setItem('jt_visits', '[' + parts[0] + ']')
      }
    }
    window.addEventListener('pagehide', save)
    return () => {
      window.removeEventListener('pagehide', save)
      save()
    }
  }, [visit, session, page, restored])
  return { initial: visit?.values, remember, restored }
}
