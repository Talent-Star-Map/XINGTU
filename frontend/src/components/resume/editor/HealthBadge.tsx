import { useEffect, useRef, useState } from 'react'
import { ClipboardCheck, ChevronDown, ChevronRight, Plus } from 'lucide-react'
import type { HealthReport, HealthItem } from '../../../lib/resumeHealth'

export default function HealthBadge({ report, onCheck }: { report: HealthReport; onCheck: (item: HealthItem) => void }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const outside = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setOpen(false)
      trigger.current?.focus({ preventScroll: true })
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

  return <div ref={ref} className="editor-health relative">
    <button ref={trigger} onClick={() => setOpen(v => !v)} aria-expanded={open} aria-label="投递前检查">
      <ClipboardCheck size={16}/>检查
      {!!report.issues.length && <span className="tabular-nums">{report.issues.length}</span>}
      <ChevronDown size={13}/>
    </button>
    {open && <div className="absolute right-0 top-full mt-1 w-80 rounded-xl border shadow-xl z-50 overflow-y-auto"
      style={{ background: 'var(--panel)', borderColor: 'var(--rule)' }}>
      <div className="px-4 py-3">
        <strong>投递前检查</strong>
        <p className="text-sm" style={{ color: 'var(--muted)' }}>{report.issues.length
          ? '根据目标岗位选择要补充的内容，修改后这里会自动更新。'
          : '基本信息已填写。导出前请核对经历、联系方式和预览排版。'}</p>
      </div>
      {report.issues.map(item => <button key={item.section + (item.field || '')} className="editor-check-row"
        onClick={() => { setOpen(false); onCheck(item) }}>
        <span className="min-w-0 flex-1">
          <strong className="block text-sm">{item.missing ? '添加' : ''}{item.label}</strong>
          <span className="block text-sm" style={{ color: 'var(--muted)' }}>{item.hint}</span>
        </span>
        {item.missing ? <Plus size={15}/> : <ChevronRight size={15}/>}
      </button>)}
    </div>}
  </div>
}
