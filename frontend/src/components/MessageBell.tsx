import { useState, useEffect, useRef } from 'react'
import TransientPanel from './TransientPanel'
import { Bell, X, MessageSquare } from 'lucide-react'
import Inbox from './Inbox'
import { useUnreadBadge } from './useUnreadBadge'

const initialSize = { width: 360, height: 520 }
type Drag = {
  x: number; y: number; pointer: number; panel: HTMLElement; box: DOMRect
  next: typeof initialSize; frame?: number
}

function fit(box: DOMRect, dx: number, dy: number) {
  return {
    width: Math.min(box.right - 12, Math.max(280, box.width + dx)),
    height: Math.min(window.innerHeight - box.top - 12, Math.max(220, box.height + dy)),
  }
}

function preview(panel: HTMLElement, size: typeof initialSize) {
  panel.style.width = size.width + 'px'
  panel.style.height = size.height + 'px'
}

export default function MessageBell() {
  const [open, setOpen] = useState(false)
  const unread = useUnreadBadge('jobseeker')
  const wrapperRef = useRef<HTMLDivElement>(null)

  const trigger = useRef<HTMLButtonElement>(null)
  const [size, setSize] = useState(initialSize)
  const drag = useRef<Drag | null>(null)
  const moved = useRef(false)

  function dismiss() {
    setOpen(false)
    trigger.current?.focus({ preventScroll: true })
  }

  useEffect(() => {
    if (!open) return
    const outside = (e: Event) => {
      if (!wrapperRef.current?.contains(e.target as Node)) setOpen(false)
    }
    const escape = (e: KeyboardEvent) => {
      if (!e.defaultPrevented && e.key === 'Escape' && !wrapperRef.current?.querySelector('dialog[open]')) dismiss()
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  // Only resize the box during the gesture. Commit the final dimensions once.
  useEffect(() => () => {
    if (!drag.current) return
    if (drag.current.frame != null) cancelAnimationFrame(drag.current.frame)
    preview(drag.current.panel, size)
    drag.current = null
  }, [open, size])

  function startResize(e: React.PointerEvent<HTMLButtonElement>) {
    if (!e.isPrimary || e.button !== 0 || drag.current) return
    const panel = e.currentTarget.parentElement!
    e.currentTarget.focus({ preventScroll: true })
    e.currentTarget.setPointerCapture(e.pointerId)
    moved.current = false
    drag.current = { x: e.clientX, y: e.clientY, pointer: e.pointerId, panel, box: panel.getBoundingClientRect(), next: size }
  }

  function onResize(e: React.PointerEvent<HTMLButtonElement>) {
    const start = drag.current
    if (start?.pointer !== e.pointerId) return
    const dx = start.x - e.clientX, dy = e.clientY - start.y
    if (!moved.current && Math.abs(dx) + Math.abs(dy) < 3) return
    moved.current = true
    start.next = fit(start.box, dx, dy)
    start.frame ??= requestAnimationFrame(() => {
      start.frame = undefined
      preview(start.panel, start.next)
    })
  }

  function finish(cancel = false) {
    const start = drag.current
    if (!start) return
    drag.current = null
    if (start.frame != null) cancelAnimationFrame(start.frame)
    preview(start.panel, cancel ? size : start.next)
    if (!cancel) setSize(start.next)
    else moved.current = true
  }

  function resizeKey(e: React.KeyboardEvent<HTMLButtonElement>) {
    if (drag.current) {
      if (e.key === 'Escape') {
        e.preventDefault()
        finish(true)
      }
      return
    }
    const dx = e.key === 'ArrowLeft' ? 24 : e.key === 'ArrowRight' ? -24 : 0
    const dy = e.key === 'ArrowUp' ? -24 : e.key === 'ArrowDown' ? 24 : 0
    if (!dx && !dy) return
    e.preventDefault()
    setSize(fit(e.currentTarget.parentElement!.getBoundingClientRect(), dx, dy))
  }

  return (
    <div className="relative" ref={wrapperRef}>
      {/* ── 铃铛按钮 ── */}
      <button
        onClick={() => setOpen(o => !o)}
        className="relative p-2.5 rounded-lg transition-colors hover:bg-[var(--color-surface-container)]"
        style={{ color: 'var(--color-on-surface-variant)' }}
        ref={trigger} aria-label="消息" aria-expanded={open}
        title="消息"
      >
        <Bell className="h-5 w-5" />
        {unread > 0 && (
          <span
            className="absolute -top-0.5 -right-0.5 inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full text-[10px] font-bold leading-none"
            style={{ background: 'var(--accent-red-strong)', color: 'var(--color-on-error)' }}
          >
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>

      {/* ── 弹窗 ── */}
      <TransientPanel open={open}
        role="region" aria-label="会话列表" className="xt-inbox absolute right-0 top-full mt-2 rounded-2xl border shadow-xl overflow-hidden z-50 flex flex-col"
        style={{
          width: size.width,
          height: size.height,
          borderColor: 'var(--color-outline-variant)',
          background: 'var(--color-surface-container-lowest)',
        }}
      >
        {/* Header */}
        <div className="shrink-0 flex items-center justify-between px-4 py-3 border-b" style={{ borderColor: 'var(--color-outline-variant)' }}>
          <div className="flex items-center gap-2">
            <MessageSquare className="h-4 w-4" style={{ color: 'var(--color-primary)' }} />
            <span className="text-sm font-bold" style={{ color: 'var(--color-on-surface)' }}>消息</span>
            {unread > 0 && (
              <span className="text-[10px] px-1.5 py-0.5 rounded-full font-bold"
                style={{ background: 'var(--accent-red-strong)', color: 'var(--color-on-error)' }}>
                {unread} 未读
              </span>
            )}
          </div>
          <button
            onClick={dismiss}
            className="p-1 rounded hover:bg-[var(--color-surface-container)]"
            style={{ color: 'var(--color-on-surface-variant)' }}
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <Inbox role="jobseeker" compact />
        <button type="button"
          onPointerDown={startResize} onPointerMove={onResize} onKeyDown={resizeKey}
          onPointerCancel={e => { if (e.pointerId === drag.current?.pointer) finish(true) }}
          onLostPointerCapture={e => { if (e.pointerId === drag.current?.pointer) finish() }}
          onClick={e => { if (!e.detail || !moved.current) setSize(initialSize) }}
          className="xt-resize absolute bottom-0 left-0 w-6 h-6 touch-none cursor-nesw-resize"
          aria-label="调整消息面板大小" aria-description="方向键调整大小，按回车恢复默认大小。"
          title="拖动或按方向键调整，单击恢复默认大小"
        />
      </TransientPanel>
    </div>
  )
}
