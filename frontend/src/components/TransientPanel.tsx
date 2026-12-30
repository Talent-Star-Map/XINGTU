import { useEffect, useRef, useState, type HTMLAttributes } from 'react'

type Props = HTMLAttributes<HTMLElement> & { open: boolean; as?: 'div' | 'nav' }

/** Disable interaction on close. Retain content only until this exit finishes.
 * Reopening reverses the CSS transition without remounting the inbox. */
export default function TransientPanel({ open, as: Panel = 'div', className, ...props }: Props) {
  const panel = useRef<HTMLDivElement>(null)
  const [present, setPresent] = useState(open)

  useEffect(() => {
    if (open) {
      setPresent(true)
      return
    }
    const exit = panel.current?.getAnimations?.()
    if (!exit?.length) {
      setPresent(false)
      return
    }
    let cancelled = false
    void Promise.allSettled(exit.map(a => a.finished)).then(() => {
      if (!cancelled) setPresent(false)
    })
    return () => { cancelled = true }
  }, [open])

  return open || present
    ? <Panel {...props} ref={panel} inert={!open} className={`xt-flyout ${className ?? ''}`} />
    : null
}
