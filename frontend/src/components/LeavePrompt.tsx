import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useUnsavedChanges } from '../lib/management'
import ActionDialog from './ActionDialog'

export type LeaveGuard = {current: (() => Promise<boolean>) | null}

/** Resolve simultaneous navigation attempts with one decision, including Back and logout. */
export default function LeavePrompt({guard, active, title, children, onOpen, stay = '继续编辑', leave = '放弃修改'}:{
  guard?: LeaveGuard
  active: boolean
  onOpen?: (opened:boolean) => void
  title: string
  children: ReactNode
  stay?: string
  leave?: string
}) {
  const [open, setOpen] = useState(false)
  const pending = useRef<((result: boolean) => void)[]>([])
  useUnsavedChanges(active)
  const answer = (result: boolean) => {
    pending.current.splice(0).forEach(resolve => resolve(result))
    setOpen(false)
  }
  useEffect(() => {
    if (!guard || !active) return
    const confirm = () => new Promise<boolean>(resolve => {
      pending.current.push(resolve)
      setOpen(true)
    })
    guard.current = confirm
    return () => {
      if (guard.current === confirm) guard.current = null
      answer(false)
    }
  }, [active, guard])
  useEffect(() => {onOpen?.(open && active)}, [open,active,onOpen])
  if (!active || !open) return null
  return <ActionDialog label={title} onClose={() => answer(false)}>
    <section className="max-w-sm space-y-4 p-5 text-sm leading-6">
      <h2 className="text-base font-semibold">{title}</h2>
      <p>{children}</p>
      <footer className="flex flex-wrap justify-end gap-2">
        <button type="button" className="rounded-lg px-4 py-2" onClick={() => answer(false)}
          style={{background:'var(--color-primary)',color:'var(--color-on-primary)'}}>{stay}</button>
        <button type="button" className="rounded-lg border px-4 py-2" onClick={() => answer(true)}
          style={{color:'var(--color-error)',borderColor:'var(--color-outline-variant)'}}>{leave}</button>
      </footer>
    </section>
  </ActionDialog>
}
