import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import ActionDialog from '../../ActionDialog'
import { JSNav } from '../../../lib/NavContext'
import { useResumeDraft } from './useResumeDraft'
import './editor.css'
import { EditorToolbar } from './EditorToolbar'
import { EditorSidebar } from './EditorSidebar'
import { EditorCanvas } from './EditorCanvas'
import { EditorPreviewPanel } from './EditorPreviewPanel'
import type { EditorResume, EditorSection as ResumeSection } from './types'
import { DEFAULT_SECTION_CONTENT, SECTION_LABELS } from './icons'
import MatchAnalysisDialog from '../analyze/MatchAnalysisDialog'
import { computeResumeHealth, collectResumeSkills } from '../../../lib/resumeHealth'

// ──────────────── 类型 ────────────────
type ResumeItem = EditorResume

interface Props {
  resume: ResumeItem
  notice?: string
  onDismiss?: () => void
  templates: { id: number; name: string; template_key: string; category: string; thumbnail: string }[]
  onBack: () => void
  onSave: (r: ResumeItem) => Promise<void>
  onSaveCopy: (r: ResumeItem) => Promise<void>
  onShare: (draft: ResumeItem) => void
  onPlaceholder: (key: string) => void
  onExport?: (format: 'pdf' | 'html' | 'docx' | 'txt' | 'json', fitOnePage: boolean) => void
  exporting?: boolean
}


export default function ResumeEditor({ resume: initial, notice, onDismiss, templates, onBack, onSave, onSaveCopy, onShare, onPlaceholder, onExport, exporting }: Props) {
  const { resume, latest, state, edit, flush, actor, undo, redo, undoCount, redoCount } = useResumeDraft(initial, onSave)
  const { beforeLeave } = JSNav.use()
  const [panel, setPanel] = useState<'modules' | 'edit' | 'preview'>('edit')
  const root = useRef<HTMLDivElement>(null)
  const acting = useRef(false)
  const [waiting, setWaiting] = useState(false)
  const [discard, setDiscard] = useState(false)
  const [copying, setCopying] = useState(false)
  const saveCopy = async () => {
    if (acting.current || !actor || actor !== localStorage.getItem('xingtu_token')) return
    acting.current = true
    setCopying(true)
    try {
      await onSaveCopy(latest.current)
    } catch {
      onPlaceholder('副本未确认保存。当前修改还在，请检查网络后重试。')
    } finally {
      setCopying(false)
      acting.current = false
    }
  }
  const [proposal, propose] = useState<{ section: ResumeSection; content: any } | null>(null)

  useEffect(() => {
    if (!beforeLeave) return
    beforeLeave.current = flush
    return () => { if (beforeLeave.current === flush) beforeLeave.current = null }
  }, [beforeLeave, flush])

  const afterSave = async (action: () => void) => {
    if (acting.current || state === 'conflict') return
    acting.current = true
    setWaiting(true)
    try {
      if (await flush() && root.current) action()
    } finally {
      acting.current = false
      setWaiting(false)
    }
  }
  const [selectedSectionId, setSelectedSectionId] = useState<string | null>(
    initial.sections[0] ? String(initial.sections[0].id) : null
  )
  const [previewZoom, setPreviewZoom] = useState(0)
  const [optimizingId, setOptimizingId] = useState<string | null>(null)
  const [analyzeOpen, setAnalyzeOpen] = useState(false)

  const health = useMemo(() => computeResumeHealth(resume.sections), [resume.sections])
  const hasSkills = useMemo(() => collectResumeSkills(resume.sections).length > 0, [resume.sections])

  const existingTypes = useMemo(
    () => new Set(resume.sections.map(s => (s as any).type || (s as any).section_type).filter(Boolean)),
    [resume.sections]
  )

  const focusSection = (id: string, field?: string) => {
    setSelectedSectionId(id)
    setPanel('edit')
    requestAnimationFrame(() => {
      const card = root.current?.querySelector<HTMLElement>('[data-section-id="' + CSS.escape(id) + '"]')
      const input = field && card?.querySelector<HTMLElement>('[id$="' + CSS.escape(field) + '"]')
      if (input) input.focus({ preventScroll: true })
      else card?.focus({ preventScroll: true })
      card?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
    })
  }

  // ── 修改 section 内容 ──
  const updateSectionContent = useCallback((sectionId: string, content: any) => {
    edit(prev => ({
      ...prev,
      sections: prev.sections.map(s =>
        String(s.id) === sectionId ? { ...s, content } : s
      ),
    }))
  }, [edit])

  // ── 重命名 section ──
  const renameSection = useCallback((sectionId: string, title: string) => {
    edit(prev => ({
      ...prev,
      sections: prev.sections.map(s =>
        String(s.id) === sectionId ? { ...s, title } : s
      ),
    }))
  }, [edit])

  // Moving the section must also move keyboard focus and the active sidebar item.
  const follow = useRef<string | null>(null)
  useLayoutEffect(() => {
    const id = follow.current
    if (!id) return
    follow.current = null
    const card = root.current?.querySelector<HTMLElement>('[data-section-id="' + CSS.escape(id) + '"]')
    if (!card) return
    card.focus({ preventScroll: true })
    card.firstElementChild?.scrollIntoView({ block: 'nearest', behavior: 'instant' })
  }, [resume.sections])

  const deleteSection = useCallback((sectionId: string) => {
    const ordered = [...latest.current.sections].sort((a, b) => a.sort_order - b.sort_order)
    const index = ordered.findIndex(s => String(s.id) === sectionId)
    if (index < 0) return
    ordered.splice(index, 1)
    const adjacent = ordered[index] || ordered[index - 1]
    follow.current = adjacent ? String(adjacent.id) : null
    setSelectedSectionId(follow.current)
    if (!adjacent) setPanel('modules')
    edit(prev => ({ ...prev, sections: ordered.map((s, i) => ({ ...s, sort_order: i })) }))
  }, [edit, latest])

  // ── 移动 section(↑↓ 按钮) ──
  const moveSection = useCallback((sectionId: string, dir: 'up' | 'down') => {
    edit(prev => {
      const sorted = [...prev.sections].sort((a, b) => a.sort_order - b.sort_order)
      const idx = sorted.findIndex(s => String(s.id) === sectionId)
      const target = dir === 'up' ? idx - 1 : idx + 1
      if (idx < 0 || target < 0 || target >= sorted.length) return prev
      ;[sorted[idx], sorted[target]] = [sorted[target], sorted[idx]]
      follow.current = sectionId
      setSelectedSectionId(sectionId)
      return {
        ...prev,
        sections: sorted.map((s, i) => ({ ...s, sort_order: i })),
      }
    })
  }, [edit])

  // ── 拖拽重排序:把 fromId 移动到目标索引位置 ──
  const reorderSection = useCallback((fromId: string, toIndex: number) => {
    edit(prev => {
      const sorted = [...prev.sections].sort((a, b) => a.sort_order - b.sort_order)
      const fromIdx = sorted.findIndex(s => String(s.id) === fromId)
      if (fromIdx < 0) return prev
      // 计算目标位置(剔除自身后再插)
      const moving = sorted.splice(fromIdx, 1)[0]
      const clamped = Math.max(0, Math.min(toIndex, sorted.length))
      sorted.splice(clamped, 0, moving)
      return {
        ...prev,
        sections: sorted.map((s, i) => ({ ...s, sort_order: i })),
      }
    })
  }, [edit])

  // Local keys only survive the edit session. Persisted sections get numeric server IDs.
  const additions = useRef(0)
  const addSection = (sectionType: string, field?: string) => {
    const id = `draft-${++additions.current}`
    edit(prev => ({
      ...prev,
      sections: [...prev.sections, {
        id, section_type: sectionType,
        title: SECTION_LABELS[sectionType] || sectionType,
        sort_order: prev.sections.length, visible: 1,
        content: structuredClone(DEFAULT_SECTION_CONTENT[sectionType] || {}),
      }],
    }))
    focusSection(id, field)
  }

  // ── AI 优化 ──
  const handleAIOptimize = useCallback(async (section: ResumeSection) => {
    setOptimizingId(String(section.id))
    try {
      const r = await fetch('/api/resume-center/optimize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          section_type: (section as any).type || (section as any).section_type,
          content: section.content,
          instruction: '优化措辞,更专业、更有说服力',
          language: resume.language || 'zh',
        }),
      })
      const d = await r.json()
      if (d.success && d.data?.content) {
        const current = latest.current.sections.find(s => s.id === section.id)
        if (current?.content !== section.content) onPlaceholder('你刚刚修改了这一段，已保留你的编辑。')
        else propose({ section, content: d.data.content })
      } else onPlaceholder(d.error?.message || '暂时无法润色，原文已保留。')
    } catch {
      onPlaceholder('连接中断，原文已保留。')
    } finally {
      setOptimizingId(null)
    }
  }, [resume.language, latest, onPlaceholder])

  return (
    <div ref={root} className="resume-editor flex flex-col h-full" data-panel={panel}>
      <EditorToolbar
        title={resume.title}
        onTitleChange={title => edit(prev => ({ ...prev, title }))}
        onBack={() => void afterSave(onBack)}
        onShare={() => void afterSave(() => onShare(latest.current))}
        autoSaveState={state}
        onRetry={() => void flush()}
        waiting={waiting || state === 'conflict'}
        undoCount={undoCount}
        redoCount={redoCount}
        onUndo={undo}
        onRedo={redo}
        onExport={onExport && ((format, fit) => void afterSave(() => onExport(format, fit)))}
        exporting={exporting}
        language={resume.language || 'zh'}
        onLanguageChange={language => edit(prev => ({ ...prev, language }))}
        health={health}
        onCheck={item => {
          const candidates = resume.sections.filter(s => (s.type || s.section_type) === item.section)
          const section = candidates.find(s => s.visible !== false && s.visible !== 0) || candidates[0]
          if (section) focusSection(String(section.id), item.hidden ? undefined : item.field)
          else addSection(item.section, item.field)
        }}
        onAnalyze={() => void afterSave(() => setAnalyzeOpen(true))}
      />

      {state === 'conflict' ? (
        <div className="editor-notice editor-conflict" role="alert">
          <span>原简历已在别处修改或删除。此处的改动还在，另存后可继续编辑。</span>
          <div className="flex gap-3 items-center">
            <button onClick={() => setDiscard(true)}>放弃本次修改</button>
            <button onClick={saveCopy}>另存为副本</button>
          </div>
          {copying && <ActionDialog label="正在另存" onClose={() => {}} dismissible={false}>
            <div className="p-5" role="status">正在保存副本…</div>
          </ActionDialog>}
          {discard && <ActionDialog label="放弃本次修改" onClose={() => setDiscard(false)}>
            <div className="p-5">
              <p>放弃这个窗口未保存的修改并返回？此操作无法撤销。</p>
              <div className="flex mt-4 gap-4 justify-end">
                <button onClick={() => setDiscard(false)}>继续编辑</button>
                <button style={{color:'var(--color-error)'}} onClick={onBack}>放弃并返回</button>
              </div>
            </div>
          </ActionDialog>}
        </div>
      ) : notice && <div role="status" className="editor-notice">
        <span>{notice}</span><button onClick={onDismiss}>知道了</button>
      </div>}
      <nav className="editor-tabs" aria-label="切换简历视图">
        {(['modules', 'edit', 'preview'] as const).map((key, i) => (
          <button key={key} aria-pressed={panel === key} onClick={() => setPanel(key)}>
            {['模块', '编辑', '预览'][i]}
          </button>
        ))}
      </nav>
      <div className="editor-panes flex-1 flex overflow-hidden">
        <EditorSidebar
          resumeSections={resume.sections}
          callbacks={{
            onSelectSection: focusSection,
            onAddSection: addSection,
            // 拖拽排序发生在侧栏列表，之前这个回调被误传给了 EditorCanvas
            onReorderSection: reorderSection,
            selectedSectionId,
            existingSectionTypes: existingTypes,
          }}
        />

        <EditorCanvas
          resumeSections={resume.sections}
          selectedSectionId={selectedSectionId}
          optimizingId={optimizingId}
          callbacks={{
            onUpdateContent: updateSectionContent,
            onRenameSection: renameSection,
            onRestore: id => edit(prev => ({
              ...prev, sections: prev.sections.map(s => String(s.id) === id ? { ...s, visible: 1 } : s),
            })),
            onDeleteSection: deleteSection,
            onMoveSection: moveSection,
            onSelectSection: setSelectedSectionId,
            onAIOptimize: handleAIOptimize,
          }}
        />

        <EditorPreviewPanel
          resume={resume}
          zoom={previewZoom}
          onZoomChange={setPreviewZoom}
          templates={templates}
          onTemplateChange={template_key => edit(prev => ({ ...prev, template_key }))}
        />
      </div>

      {proposal && (
        <RewriteReview before={proposal.section} after={proposal.content}
          close={() => propose(null)}
          apply={() => {
            if (latest.current.sections.find(s => s.id === proposal.section.id)?.content === proposal.section.content) {
              updateSectionContent(String(proposal.section.id), proposal.content)
              onPlaceholder('已应用润色，可撤销。')
            } else onPlaceholder('原文已经变更，已保留你的编辑。')
            propose(null)
          }}
        />
      )}
      {analyzeOpen && (
        <MatchAnalysisDialog
          resumeId={resume.id}
          resumeTitle={resume.title}
          hasSkills={hasSkills}
          onClose={() => setAnalyzeOpen(false)}
        />
      )}
    </div>
  )
}
function RewriteReview({ before, after, apply, close }: {
  before: ResumeSection; after: any; apply: () => void; close: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  const passages = (content: any) => content.text ? [content.text] :
    (content.items || []).flatMap((item: any) => [item.description, ...(item.highlights || [])].filter(Boolean))
  return <dialog ref={dialog} className="rewrite-review" aria-label="核对润色结果" onCancel={close}>
    <h2 className="text-lg font-semibold">{before.title} · 核对润色结果</h2>
    <div className="my-4 grid gap-4 sm:grid-cols-2">
      {[before.content, after].map((content, i) => <section key={i}>
        <h3 className="text-sm">{i ? '建议写法' : '原文'}</h3>
        {passages(content).map((line: string, j: number) => <p className="my-2 whitespace-pre-wrap break-words text-sm" key={j}>{line}</p>)}
      </section>)}
    </div>
    <footer className="flex justify-end gap-3">
      <button onClick={close}>保留原文</button>
      <button className="editor-primary" onClick={apply}>应用润色</button>
    </footer>
  </dialog>
}
