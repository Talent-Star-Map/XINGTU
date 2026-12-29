import {
  ArrowLeft, Undo2, Redo2, Download, Share2,
  FileSearch, FileText, Check,
  Loader2, ChevronDown, Globe, FileType, AlignLeft, Braces, Sparkles,
} from 'lucide-react'
import type { SaveState } from './useResumeDraft'
import { useEffect, useRef, useState } from 'react'
import HealthBadge from './HealthBadge'
import type { HealthItem, HealthReport } from '../../../lib/resumeHealth'

/** 导出格式 — 与后端 POST /api/resume-center/{id}/export?format=... 对齐 */
type ExportFormat = 'pdf' | 'html' | 'docx' | 'txt' | 'json'
type ExportOption = {
  key: string
  format: ExportFormat
  fitOnePage?: boolean
  label: string
  desc: string
  icon: typeof Download
}

/** 6 个导出选项(对应后端 5 种格式;PDF 含两种渲染策略) */
const EXPORT_OPTIONS: ExportOption[] = [
  { key: 'pdf',        format: 'pdf',  fitOnePage: false, label: 'PDF',           desc: '高保真',     icon: FileText },
  { key: 'pdf-fit',    format: 'pdf',  fitOnePage: true,  label: 'PDF 尽量一页',  desc: '内容过长时保留分页',   icon: Sparkles },
  { key: 'html',       format: 'html',                     label: 'HTML',          desc: '浏览器打开', icon: Globe },
  { key: 'docx',       format: 'docx',                     label: 'DOCX',          desc: 'Word 可编辑', icon: FileType },
  { key: 'txt',        format: 'txt',                      label: 'TXT',           desc: '纯文本',     icon: AlignLeft },
  { key: 'json',       format: 'json',                     label: 'JSON',          desc: '原始数据',   icon: Braces },
]

interface Props {
  title: string
  onTitleChange: (title: string) => void
  onBack: () => void
  onShare: () => void
  autoSaveState: SaveState
  waiting: boolean
  onRetry: () => void
  undoCount: number
  redoCount: number
  onUndo: () => void
  onRedo: () => void
  onExport?: (format: ExportFormat, fitOnePage: boolean) => void
  exporting?: boolean
  language: string
  onLanguageChange: (lang: 'zh' | 'en') => void
  health: HealthReport
  onCheck: (item: HealthItem) => void
  /** 打开「简历 ↔ 岗位匹配分析」弹窗 */
  onAnalyze?: () => void
}

export function EditorToolbar({
  title, onTitleChange, onBack, onShare,
  autoSaveState, undoCount, redoCount, onUndo, onRedo,
  waiting, onRetry, onExport, exporting,
  language, onLanguageChange, health, onCheck, onAnalyze,
}: Props) {

  // 导出 Dropdown 状态
  const [exportOpen, setExportOpen] = useState(false)
  const exportRef = useRef<HTMLDivElement>(null)

  // 点击外部关闭
  useEffect(() => {
    if (!exportOpen) return
    const handler = (e: MouseEvent) => {
      if (exportRef.current && !exportRef.current.contains(e.target as Node)) {
        setExportOpen(false)
      }
    }
    const escHandler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExportOpen(false)
    }
    document.addEventListener('mousedown', handler)
    document.addEventListener('keydown', escHandler)
    return () => {
      document.removeEventListener('mousedown', handler)
      document.removeEventListener('keydown', escHandler)
    }
  }, [exportOpen])

  const handleExportClick = (opt: ExportOption) => {
    setExportOpen(false)
    onExport?.(opt.format, !!opt.fitOnePage)
  }

  return (
    <div className="editor-toolbar">
      <div className="editor-filename">
        <button onClick={onBack} disabled={waiting} title="返回" aria-label="返回简历中心">
          <ArrowLeft size={18} />
        </button>
        <input value={title} aria-label="简历标题" aria-invalid={!title.trim()} maxLength={180} onChange={e => onTitleChange(e.target.value)}
          placeholder="简历标题" className="text-sm font-medium bg-transparent" />
        <div className="save-state" data-state={autoSaveState} role="status" aria-live="polite">
          {autoSaveState === 'failed'
            ? title.trim() ? <button onClick={onRetry}>未保存 · 重试</button> : <span>请填写标题</span>
            : autoSaveState === 'conflict' ? <span>版本有变</span>
            : <span key={autoSaveState} className="xt-change">
                {autoSaveState === 'saving' ? <><Loader2 size={14} className="animate-spin"/>保存中</>
                 : autoSaveState === 'saved' ? <><Check size={15}/>已保存</> : '待保存'}
              </span>}
        </div>
      </div>
      <div className="editor-actions">
        <HealthBadge report={health} onCheck={onCheck} />
        <button onClick={onUndo} disabled={undoCount === 0} className="h-8 w-8 inline-flex items-center justify-center rounded text-zinc-500 hover:bg-zinc-100 disabled:opacity-30" title="撤销" aria-label="撤销">
          <Undo2 className="h-4 w-4" />
        </button>
        <button onClick={onRedo} disabled={redoCount === 0} className="h-8 w-8 inline-flex items-center justify-center rounded text-zinc-500 hover:bg-zinc-100 disabled:opacity-30" title="重做" aria-label="重做">
          <Redo2 className="h-4 w-4" />
        </button>

        <span className="mx-1 h-5 w-px bg-zinc-200" />

        {/* 导出 Dropdown */}
        <div ref={exportRef} className="editor-export relative">
          <button
            onClick={() => onExport && setExportOpen(o => !o)}
            disabled={!onExport || exporting || waiting} aria-expanded={exportOpen}
            className="h-8 px-2 inline-flex items-center gap-1 rounded text-xs text-zinc-600 hover:bg-zinc-100 disabled:opacity-50 disabled:cursor-not-allowed"
            title="导出"
          >
            {exporting
              ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
              : <Download className="h-3.5 w-3.5" />}
            导出
            <ChevronDown className="h-3 w-3 opacity-60" />
          </button>
          {exportOpen && (
            <ul
              className="xt-pop absolute right-0 top-full mt-1 w-48 rounded-lg border shadow-lg overflow-y-auto z-50"
              style={{ background: 'var(--color-surface)', borderColor: 'var(--color-outline-variant)' }}
            >
              {EXPORT_OPTIONS.map(opt => {
                const Icon = opt.icon
                return (
                  <li key={opt.key}>
                    <button
                      onClick={() => handleExportClick(opt)}
                      className="w-full px-3 py-2 flex items-center gap-2.5 text-left hover:bg-zinc-100 dark:hover:bg-zinc-800"
                    >
                      <Icon className="h-3.5 w-3.5 text-zinc-500 shrink-0" />
                      <div className="flex-1 min-w-0">
                        <div className="text-xs font-medium text-zinc-700">{opt.label}</div>
                        <div className="text-[10px] text-zinc-400">{opt.desc}</div>
                      </div>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>

        <button onClick={onShare} disabled={waiting} title="分享" aria-label="分享简历">
          <Share2 size={16} /><span>分享</span>
        </button>
        <button onClick={onAnalyze} disabled={!onAnalyze || waiting} title="匹配分析" aria-label="匹配分析">
          <FileSearch size={16} /><span>匹配分析</span>
        </button>
        <select aria-label="模板语言"
          value={language}
          onChange={(e) => onLanguageChange(e.target.value as 'zh' | 'en')}
          className="h-8 px-2 rounded text-xs border outline-none"
          style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface)' }}
        >
          <option value="zh">中文</option>
          <option value="en">English</option>
        </select>
      </div>
    </div>
  )
}