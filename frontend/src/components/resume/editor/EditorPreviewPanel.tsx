import { useDeferredValue, useLayoutEffect, useEffect, useState, useRef } from 'react'
import { ZoomIn, ZoomOut, Maximize } from 'lucide-react'
import type { EditorResume } from './types'
import { templateName } from '../../../lib/resumeTemplateNames'

interface Props {
  resume: EditorResume
  zoom: number
  onZoomChange: (z: number) => void
  templates: { id: number; name: string; template_key: string; category: string; thumbnail: string }[]
  onTemplateChange: (key: string) => void
}

type Renderer = typeof import('../ResumePreview').ResumePreview

function PreviewSheet({ render: Preview, resume }: { render: Renderer; resume: EditorResume }) {
  const deferred = useDeferredValue(resume)
  return <Preview resume={deferred}/>
}

export function EditorPreviewPanel({ resume, zoom, onZoomChange, templates, onTemplateChange }: Props) {
  const canvas = useRef<HTMLDivElement>(null)
  const position = useRef({ top: 0, left: 0 })
  const [fit, setFit] = useState(0)
  const [Preview, setPreview] = useState<Renderer | null>(null)
  const [failed, setFailed] = useState(false)
  const visible = fit > 0

  // The same container query hides the pane on phones and in split windows.
  // Only request templates and render the document when it has a viewport.
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width
      setFit(width > 2 ? Math.min(1, (width - 2) / (210 * 96 / 25.4)) : 0)
    })
    observer.observe(canvas.current!)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (!visible || Preview || failed) return
    let current = true
    import('../ResumePreview').then(module => {
      if (current) setPreview(() => module.ResumePreview)
    }).catch(() => {
      if (current) setFailed(true)
    })
    return () => { current = false }
  }, [visible, Preview, failed])
  useLayoutEffect(() => {
    if (visible && Preview) canvas.current?.scrollTo(position.current)
  }, [visible, Preview])

  const scale = zoom || fit
  const decrease = () => onZoomChange(Math.max(Math.min(fit, 0.35), +(scale - 0.1).toFixed(2)))
  const increase = () => onZoomChange(Math.min(1.5, +(scale + 0.1).toFixed(2)))

  return (
    <aside className="editor-preview w-1/2 shrink-0 border-l overflow-hidden flex flex-col" style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface)' }}>
      {/* 顶部控件栏 */}
      <div className="preview-tools shrink-0 flex items-center justify-between px-3 h-12 border-b gap-2" style={{ borderColor: 'var(--color-outline-variant)' }}>
        <span className="text-sm font-medium hidden sm:block shrink-0">预览</span>
        <select
          value={resume.template_key}
          onChange={(e) => onTemplateChange(e.target.value)}
          className="h-7 px-2 rounded text-xs border outline-none max-w-[160px]"
          style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface)' }}
          title="切换模板" aria-label="切换模板"
        >
          {!templates.some(t => t.template_key === resume.template_key) &&
            <option value={resume.template_key}>{templateName(resume.template_key)}</option>}
          {templates.map(t => <option key={t.id} value={t.template_key}>{templateName(t.template_key)}</option>)}
        </select>
        <div className="flex items-center gap-1 shrink-0">
          <button onClick={decrease} className="h-7 w-7 inline-flex items-center justify-center rounded text-zinc-500 hover:bg-zinc-100" title="缩小">
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <span className="text-xs text-zinc-500 tabular-nums w-10 text-center">{Math.round(scale * 100)}%</span>
          <button onClick={increase} className="h-7 w-7 inline-flex items-center justify-center rounded text-zinc-500 hover:bg-zinc-100" title="放大">
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          <button className="h-7 w-7 inline-flex items-center justify-center rounded text-zinc-500 hover:bg-zinc-100 ml-1" title="适应宽度" onClick={() => onZoomChange(0)}>
            <Maximize className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* 预览画布 */}
      <div ref={canvas} className="preview-scroll flex-1 overflow-auto" onScroll={event => {
        const el = event.currentTarget
        // Redisplaying the empty viewport fires a zero-offset scroll before the sheet mounts.
        if (visible && Preview && el.clientWidth) position.current = { top: el.scrollTop, left: el.scrollLeft }
      }}>
        {visible && (Preview
          ? <div className="w-fit mx-auto" style={{ zoom: scale }}>
              <PreviewSheet render={Preview} resume={resume}/>
            </div>
          : failed
            ? <p className="p-4 text-center text-sm" role="alert">
                预览加载失败，你仍可以编辑和保存。
                <button type="button" className="compose-link" onClick={() => setFailed(false)}>重新加载预览</button>
              </p>
            : <p className="p-4 text-center text-sm" role="status">正在加载预览…</p>)}
      </div>
    </aside>
  )
}