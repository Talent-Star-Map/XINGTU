import { isCompositionKey } from '../../../lib/textInput'
import { memo, useEffect, useRef, useState, type ReactNode } from 'react'
import { Sparkles, ArrowUp, ArrowDown, Loader2, Pencil } from 'lucide-react'
import { RemoveEntry } from './ItemActions'
import { SECTION_ICONS } from './icons'

interface Props {
  sectionType: string
  title: string
  isSelected: boolean
  onSelect: () => void
  onRenameTitle?: (title: string) => void
  onDelete: () => void
  onAIOptimize?: () => Promise<void>  // undefined 表示该类型不支持 AI 优化
  optimizing?: boolean
  children: ReactNode  // 由 EditorCanvas 注入对应 Form
  sectionId: string
  aiBusy: boolean
  moveUp?: () => void
  moveDown?: () => void
}

/** 模块标题、润色、排序与删除
 *  - 选中态用 CSS ring 实现(不引入 framer-motion,降低 GPU 占用)
 *  - 整个组件用 React.memo 包裹,只在 props 真正变化时重渲染
 */
function SectionCardImpl({
  sectionType, title, isSelected, onSelect, onRenameTitle, onDelete,
  onAIOptimize, optimizing, children, sectionId, aiBusy, moveUp, moveDown,
}: Props) {
  const Icon = SECTION_ICONS[sectionType]
  const moduleName = title.endsWith('模块') ? title : title + '模块'
  const [isRenaming, setIsRenaming] = useState(false)
  const [renameValue, setRenameValue] = useState(title)
  const inputRef = useRef<HTMLInputElement>(null)
  const renameButton = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  useEffect(() => {
    if (isRenaming) {
      inputRef.current?.focus()
      inputRef.current?.select()
    } else if (restoreFocus.current) {
      restoreFocus.current = false
      renameButton.current?.focus({ preventScroll: true })
    }
  }, [isRenaming])

  const commitRename = () => {
    const trimmed = renameValue.trim()
    if (trimmed && trimmed !== title && onRenameTitle) {
      onRenameTitle(trimmed)
    } else {
      setRenameValue(title)
    }
    setIsRenaming(false)
  }

  return (
    <div
      data-section-id={sectionId} tabIndex={-1}
      className={`editor-section rounded-xl border transition-colors ${isSelected ? 'ring-2 ring-blue-500' : ''}`}
      style={{ borderColor: 'var(--color-outline-variant)' }}
      onClick={onSelect}
    >
      <div className="flex items-center gap-2 px-4 py-3 border-b" style={{ borderColor: 'var(--color-outline-variant)' }}>
        {Icon && <Icon className="h-4 w-4 text-zinc-500 shrink-0" />}
        {isRenaming ? (
          <input
            ref={inputRef} aria-label="模块名称"
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            onBlur={commitRename}
            onKeyDown={(e) => {
              if (isCompositionKey(e.nativeEvent) || e.repeat) return
              if (e.key === 'Enter' || e.key === 'Escape') {
                e.preventDefault()
                restoreFocus.current = true
              }
              if (e.key === 'Enter') commitRename()
              if (e.key === 'Escape') { setRenameValue(title); setIsRenaming(false) }
            }}
            className="flex-1 text-sm font-medium bg-transparent outline-none border-b border-blue-400"
            onClick={(e) => e.stopPropagation()}
          />
        ) : onRenameTitle ? (
          <button type="button" ref={renameButton} className="editor-rename"
            aria-label={`重命名${moduleName}`} title="修改模块名称"
            onClick={() => { setRenameValue(title); setIsRenaming(true) }}>
            <span>{title}</span><Pencil size={13}/>
          </button>
        ) : <span className="flex-1 text-sm font-medium">{title}</span>}
        <div className="flex items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
          {onAIOptimize && (
            <button
              type="button"
              onClick={onAIOptimize}
              disabled={aiBusy} aria-label={`润色${title}`}
              className="h-7 w-7 inline-flex items-center justify-center rounded-md text-emerald-600 hover:bg-emerald-50 disabled:opacity-50"
              title="AI 优化"
            >
              {optimizing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
            </button>
          )}
          <button type="button" title="上移" aria-label={`上移${title}`} disabled={!moveUp} onClick={moveUp}><ArrowUp size={15}/></button>
          <button type="button" title="下移" aria-label={`下移${title}`} disabled={!moveDown} onClick={moveDown}><ArrowDown size={15}/></button>
          <RemoveEntry name={moduleName} remove={onDelete}/>
        </div>
      </div>

      {/* 卡片内容:由调用方注入对应 Form */}
      <div className="p-5">
        {children}
      </div>
    </div>
  )
}

export const SectionCard = memo(SectionCardImpl)
