import { useState, useEffect, useRef } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { Bell, X, MessageSquare } from 'lucide-react'
import Inbox from './Inbox'
import { useUnreadBadge } from './useUnreadBadge'

export default function MessageBell() {
  const [open, setOpen] = useState(false)
  const unread = useUnreadBadge('jobseeker')
  const wrapperRef = useRef<HTMLDivElement>(null)

  const trigger = useRef<HTMLButtonElement>(null)
  const [size, setSize] = useState({ width: 360, height: 520 })
  const resizeRef = useRef<{ startX: number; startY: number; startW: number; startH: number; right: number; top: number } | null>(null)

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

  // The panel stays anchored to the bell on its right edge.
  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!e.isPrimary || e.button !== 0) return
    const box = e.currentTarget.parentElement!.getBoundingClientRect()
    e.currentTarget.setPointerCapture(e.pointerId)
    resizeRef.current = {
      startX: e.clientX, startY: e.clientY, startW: box.width, startH: box.height,
      right: box.right, top: box.top,
    }
  }
  const onResize = (e: React.PointerEvent<HTMLDivElement>) => {
    const start = resizeRef.current
    if (!start || !e.currentTarget.hasPointerCapture(e.pointerId)) return
    setSize({
      width: Math.min(start.right - 12, Math.max(280, start.startW + start.startX - e.clientX)),
      height: Math.min(window.innerHeight - start.top - 12, Math.max(220, start.startH + e.clientY - start.startY)),
    })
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
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: -8, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.96 }}
            transition={{ duration: 0.15 }}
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
            <div
              onPointerDown={startResize} onPointerMove={onResize}
              onLostPointerCapture={() => { resizeRef.current = null }}
              className="xt-resize absolute bottom-0 left-0 w-6 h-6 touch-none cursor-nesw-resize"
              title="拖动调整大小"
            />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
