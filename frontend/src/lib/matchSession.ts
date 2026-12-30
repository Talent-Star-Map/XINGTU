import { useMemo } from 'react'

type MatchKey = 'jt_diagnosis_job' | 'jt_diagnosis_result' | 'jt_diagnosis_skills'
  | 'jt_selected_skills' | 'jt_job_detail' | 'jt_diagnosis_history' | 'jt_search' | 'jt_visits' | 'jt_learning_draft' | 'jt_learning_target'

/** Capture the owner when the session mounts. Never adopt old, unowned jt_* data. */
function matchSession() {
  const token = localStorage.getItem('xingtu_token')
  const owner = () => {
    try {
      const user = JSON.parse(localStorage.getItem('xingtu_user') || 'null')
      if (!token || token !== localStorage.getItem('xingtu_token') || localStorage.getItem('xingtu_role') !== 'jobseeker'
        || (user?.token && user.token !== token) || (user?.role && user.role !== 'jobseeker')) return null
      const id = Number(user?.id)
      return Number.isSafeInteger(id) && id > 0 ? id : null
    } catch { return null }
  }
  const id = owner()
  const current = () => id !== null && owner() === id
  const keyOf = (key: MatchKey) => 'xt:jobseeker:' + id + ':' + key
  // Only unsynced history survives the tab. Searches and drafts are tab-local.
  const store = (key: MatchKey) => key === 'jt_diagnosis_history' ? localStorage : sessionStorage
  return {
    current,
    getItem(key: MatchKey) {
      try { return current() ? store(key).getItem(keyOf(key)) : null } catch { return null }
    },
    setItem(key: MatchKey, value: string) {
      if (!current()) return false
      try { store(key).setItem(keyOf(key), value); return true } catch { return false }
    },
    removeItem(key: MatchKey) {
      try { if (current()) store(key).removeItem(keyOf(key)) } catch { /* unavailable storage */ }
    },
  }
}

export type MatchSession = ReturnType<typeof matchSession>
export function selectedMatchSkills(session: MatchSession): string[] | null {
  try {
    const value = JSON.parse(session.getItem('jt_selected_skills') || 'null')
    if (Array.isArray(value) && value.length && value.every(s => typeof s === 'string' && s.trim())) return value
  } catch { /* Invalid session data falls back to profile skills. */ }
  return null
}

export function useMatchSession(): MatchSession {
  // App remounts the role shell for every token change.
  return useMemo(matchSession, [])
}
