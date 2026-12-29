import { useCallback, useEffect, useRef, useState } from 'react'
import type { EditorResume } from './types'

export type SaveState = 'pending' | 'saving' | 'saved' | 'failed' | 'conflict'
export class DraftConflict extends Error {}
type Change = (previous: EditorResume) => EditorResume

// Snapshots share unchanged sections. Only one PUT may be in flight per editor.
export function useResumeDraft(initial: EditorResume, onSave: (draft: EditorResume) => Promise<void>) {
  const [resume, show] = useState(initial)
  const [state, status] = useState<SaveState>('saved')
  const [actor] = useState(() => localStorage.getItem('xingtu_token'))
  const conflict = useRef(false)
  const latest = useRef(initial)
  const persisted = useRef(initial)
  const undo = useRef<EditorResume[]>([])
  const redo = useRef<EditorResume[]>([])
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const flight = useRef<Promise<boolean> | null>(null)
  const save = useRef(onSave)
  save.current = onSave

  const flush = useCallback((): Promise<boolean> => {
    clearTimeout(timer.current)
    // 切换账号也会触发卸载，旧草稿不能借用新账号的凭据发送。
    if (conflict.current || !actor || actor !== localStorage.getItem('xingtu_token')) return Promise.resolve(false)
    if (flight.current) return flight.current
    if (persisted.current === latest.current) return Promise.resolve(true)
    const write = async () => {
      status('saving')
      try {
        while (latest.current !== persisted.current) {
          const snapshot = latest.current
          await save.current(snapshot)
          if (actor !== localStorage.getItem('xingtu_token')) return false
          persisted.current = snapshot
        }
        status('saved')
        return true
      } catch (error) {
        conflict.current = error instanceof DraftConflict
        status(conflict.current ? 'conflict' : 'failed')
        return false
      } finally {
        flight.current = null
      }
    }
    flight.current = write()
    return flight.current
  }, [actor])

  const display = useCallback((next: EditorResume) => {
    latest.current = next
    show(next)
    clearTimeout(timer.current)
    if (flight.current || conflict.current) return
    if (next === persisted.current) { status('saved'); return }
    status('pending')
    timer.current = setTimeout(() => { void flush() }, 650)
  }, [flush])

  const edit = useCallback((change: Change) => {
    const next = change(latest.current)
    if (next === latest.current) return
    undo.current.push(latest.current)
    if (undo.current.length > 50) undo.current.shift()
    redo.current = []
    display(next)
  }, [display])

  const travel = (from: EditorResume[], to: EditorResume[]) => {
    const next = from.pop()
    if (!next) return
    to.push(latest.current)
    display(next)
  }

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (latest.current === persisted.current && !flight.current) return
      e.preventDefault()
      e.returnValue = true
    }
    const onHide = () => { if (document.hidden) void flush() }
    window.addEventListener('beforeunload', warn)
    document.addEventListener('visibilitychange', onHide)
    return () => {
      window.removeEventListener('beforeunload', warn)
      document.removeEventListener('visibilitychange', onHide)
      void flush()
    }
  }, [flush])

  return {
    resume, latest, state, edit, flush, actor,
    undoCount: undo.current.length, redoCount: redo.current.length,
    undo: () => travel(undo.current, redo.current), redo: () => travel(redo.current, undo.current),
  }
}
