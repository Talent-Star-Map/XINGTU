import { useLayoutEffect, useRef, type ReactNode } from 'react'

interface Props {
  label: string
  children: ReactNode
  className?: string
  onClose: () => void
  dismissible?: boolean
}

/** The native top layer keeps Tab, Escape and return focus with the active task. */
export default function ActionDialog({ label, children, className = '', onClose, dismissible = true }: Props) {
  const ref = useRef<HTMLDialogElement>(null)
  const outside = useRef(false)
  useLayoutEffect(() => {
    const element = ref.current!
    element.showModal()
    return () => element.close()
  }, [])

  return <dialog ref={ref} className={`xt-dialog ${className}`} aria-label={label}
    onCancel={e => { e.stopPropagation(); e.preventDefault(); if (dismissible) onClose() }}
    onPointerDown={e => { outside.current = e.target === e.currentTarget }}
    onPointerCancel={() => { outside.current = false }}
    onClick={e => {
      if (dismissible && outside.current && e.target === e.currentTarget) onClose()
      outside.current = false
    }}>
    {children}
  </dialog>
}
