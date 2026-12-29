import { type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, X } from 'lucide-react'
import ActionDialog from '../../components/ActionDialog'
import './hiring.css'

export function Panel({title, onClose, children, busy, wide}: {
  title: string; onClose: () => void; children: ReactNode; busy?: boolean; wide?: boolean
}) {
  return <ActionDialog label={title} onClose={onClose} dismissible={!busy} className={wide ? 'hire-panel wide' : 'hire-panel'}>
    <section>
      <header className="hire-top">
        <h2>{title}</h2>
        <button className="hire-btn" type="button" onClick={onClose} aria-label="关闭" disabled={busy}><X size={19}/></button>
      </header>
      {children}
    </section>
  </ActionDialog>
}

export function Pager({page, total, size, change, busy}: {
  page: number; total: number; size: number; change: (n: number) => void; busy: boolean
}) {
  const pages = Math.ceil(total / size)
  if (pages <= 1) return null
  return <nav className="hire-pager" aria-label="分页">
    <button className="hire-btn" aria-label="上一页" disabled={busy || page <= 1} onClick={() => change(page-1)}><ChevronLeft size={18}/></button>
    <span>第 {page} / {pages} 页</span>
    <button className="hire-btn" aria-label="下一页" disabled={busy || page >= pages} onClick={() => change(page+1)}><ChevronRight size={18}/></button>
  </nav>
}

export function LoadIssue({error, retry}: {error?: string; retry: () => void}) {
  return <div role="alert" className="hire-issue">{error}<button type="button" className="hire-btn" onClick={retry}>重试</button></div>
}
