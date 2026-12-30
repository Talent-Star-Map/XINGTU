import LiveSearchInput from '../../components/LiveSearchInput'
import { isCompositionKey } from '../../lib/textInput'
import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Search, LayoutGrid, List, MoreHorizontal, Plus, Wand2, Pencil, Trash2, Share2, Loader2, FileText, X, Upload, Copy, Video } from 'lucide-react'
import TransientPanel from '../../components/TransientPanel'
import ActionDialog from '../../components/ActionDialog'
import { DraftConflict } from '../../components/resume/editor/useResumeDraft'
import ResumeEditor from '../../components/resume/editor/ResumeEditor'
import ImportResumeDialog from '../../components/resume/ImportResumeDialog'
import ShareResumeDialog from '../../components/resume/ShareResumeDialog'
import GenerateResumeDialog from '../../components/resume/GenerateResumeDialog'
import { JSNav, type ResumeTarget } from '../../lib/NavContext'
import { resumeUrl } from '../../lib/resumeLinks'
import { templateName as tplName } from '../../lib/resumeTemplateNames'
import type { EditorResume } from '../../components/resume/editor/types'

// ─── 类型 ───
interface Template { id: number; name: string; template_key: string; category: string; thumbnail: string }
/** 列表里的简历 id 来自后端自增主键，一定是数字（新建草稿在保存后才会拿到真实 id） */
type ResumeItem = Omit<EditorResume, 'id'> & {
  id: number
  updated_at?: string
  revision?: string
}
type Card = Omit<ResumeItem, 'sections'> & { job_title?: string }
type CardAction = { card: Card; mode: 'rename' | 'delete' }
const classic: Template = { id: 0, name: '经典', template_key: 'classic', category: '', thumbnail: '' }

function cardOf(r: ResumeItem): Card {
  const {sections, ...item} = r
  return { ...item, job_title: sections.find(s => (s.section_type || s.type) === 'personal_info')?.content?.jobTitle || '' }
}

async function readCenter(path: string, parent: AbortSignal) {
  const controller = new AbortController()
  const abort = () => controller.abort()
  parent.addEventListener('abort', abort, { once: true })
  const limit = setTimeout(abort, 15000)
  try {
    const response = await fetch('/api/resume-center/' + path, {signal: controller.signal})
    return {ok: response.ok, data: await response.json()}
  } finally {
    clearTimeout(limit)
    parent.removeEventListener('abort', abort)
  }
}

function draftBody(r: EditorResume) {
  return {title:r.title.trim(), language:r.language, template_key:r.template_key, sections:r.sections}
}

type SortOption = 'lastEdited' | 'created' | 'nameAsc' | 'nameDesc'
type ViewMode = 'grid' | 'list'

const VIEW_PREF_KEY = 'xingtu_resume_view'

function displayTitle(r: Card): string {
  const name = (r.title || '').trim()
  if (name && name !== '未命名简历') return name
  const date = (r.updated_at || r.created_at || '').slice(0,10)
  return [r.job_title?.trim() || '简历', date].filter(Boolean).join(' - ')
}

function sortResumes(resumes: Card[], sort: SortOption) {
  const sorted = [...resumes]
  if (sort === 'nameAsc' || sort === 'nameDesc') {
    const order = sort === 'nameDesc' ? -1 : 1
    return sorted.sort((a,b) => order * displayTitle(a).localeCompare(displayTitle(b), 'zh-CN'))
  }
  const time = (r: Card) => (sort === 'lastEdited' && r.updated_at) || r.created_at || ''
  return sorted.sort((a,b) => time(b).localeCompare(time(a)) || b.id - a.id)
}

// ─── 纯 CSS 模板缩略图（仿 JadeAI，用线框示意模板布局） ───
function TemplateThumb({ template }: { template: string }) {
  const isSidebar = ['sidebar', 'two-column'].includes(template)
  const isModern = ['modern', 'clean', 'minimal', 'nordic', 'gradient'].includes(template)
  const isBold = ['bold', 'blocks', 'mosaic', 'zigzag', 'ribbon'].includes(template)
  return (
    <div className={`flex h-full w-full ${isSidebar ? 'flex-row' : 'flex-col'} ${isModern ? 'p-2' : 'p-2.5'}`}>
      {isSidebar && <div className="w-6 shrink-0 bg-zinc-300 dark:bg-zinc-600" style={{ marginRight: 6 }} />}
      <div className="flex-1 min-w-0">
        {/* 头部 */}
        <div className={`mb-1.5 ${isModern ? 'pb-1' : 'border-b-2 pb-1.5'} ${isBold ? 'border-zinc-900 dark:border-zinc-100' : 'border-zinc-700'}`}>
          <div className={`mx-auto rounded-full ${isModern ? 'h-1.5 w-10 bg-zinc-800 dark:bg-zinc-200' : 'h-1.5 w-12 bg-zinc-700'}`} />
          <div className="mx-auto mt-1 h-1 w-8 rounded-full bg-zinc-400" />
          <div className="mx-auto mt-0.5 flex justify-center gap-1">
            <div className="h-0.5 w-4 rounded-full bg-zinc-300" />
            <div className="h-0.5 w-4 rounded-full bg-zinc-300" />
          </div>
        </div>
        {/* 正文行 */}
        <div className="space-y-1.5">
          {[10, 8, 9, 6, 8].map((w, i) => (
            <div key={i}>
              <div className="h-1 w-6 rounded-full bg-zinc-500" />
              <div className="mt-0.5 space-y-0.5">
                <div className={`h-0.5 rounded-full bg-zinc-200 dark:bg-zinc-600`} style={{ width: `${w}0%` }} />
                <div className="h-0.5 w-3/4 rounded-full bg-zinc-200 dark:bg-zinc-600" />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

export default function ResumeCenter() {
  const { setPage, beforeLeave, params } = JSNav.use()
  // Keep the selected posting in this visit only. A copied link cannot carry it across accounts.
  const [launchTarget] = useState(() => params.resumeTarget)
  const [actor] = useState(() => localStorage.getItem('xingtu_token'))
  const live = useRef(true)
  const active = useCallback(() => live.current && actor === localStorage.getItem('xingtu_token'), [actor])
  const [templates, setTemplates] = useState<Template[]>([])
  const [resumes, setResumes] = useState<Card[]>([])
  const [loading, setLoading] = useState(true)
  const [toast, setToast] = useState({ message: '', visible: false })
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [loadError, setLoadError] = useState(false)
  const [creating, setCreating] = useState('')
  const [templateError, setTemplateError] = useState(false)
  const [templateRetry, setTemplateRetry] = useState(0)
  const [dialogError, setDialogError] = useState('')
  const [action, setAction] = useState<CardAction | null>(null)
  const [more, setMore] = useState<Card | null>(null)
  const [busy, setBusy] = useState(0)
  const [opening, setOpening] = useState(0)
  const [readError, setReadError] = useState(0)
  const detail = useRef<AbortController | null>(null)
  const list = useRef<AbortController | null>(null)
  const revision = useRef<string | undefined>(undefined)
  const mutating = useRef(false)
  const [notice, setNotice] = useState('')
  const [sourceJob, setSourceJob] = useState<ResumeTarget>()

  // 搜索/排序/视图
  const [searchQuery, setSearchQuery] = useState('')
  const [sortOption, setSortOption] = useState<SortOption>('lastEdited')
  const [viewMode, setViewMode] = useState<ViewMode>(() => localStorage.getItem(VIEW_PREF_KEY) === 'list' ? 'list' : 'grid')

  // 新建/AI 生成弹窗
  const [createOpen, setCreateOpen] = useState(false)
  const [genOpen, setGenOpen] = useState(false)

  // 分享（弹窗内部自己读写分享状态）
  const [shareTarget, setShareTarget] = useState<Card | null>(null)

  // 导入旧简历
  const [importOpen, setImportOpen] = useState(false)

  // 当前编辑中的简历（进编辑器）
  const [editing, setEditing] = useState<ResumeItem | null>(null)

  // 导出 loading 状态(避免双击连发)
  const [exporting, setExporting] = useState(false)

  const [renameDraft, setRenameDraft] = useState('')

  // 导出处理器 — 调后端 /api/resume-center/{id}/export 拿二进制,触发浏览器下载
  const handleExport = useCallback(async (
    format: 'pdf' | 'html' | 'docx' | 'txt' | 'json',
    fitOnePage: boolean,
  ) => {
    if (!editing) return
    setExporting(true)
    try {
      const qs = new URLSearchParams({
        format,
        ...(fitOnePage && { fit_one_page: 'true' }),
      })
      const r = await fetch(`/api/resume-center/${editing.id}/export?${qs}`, {
        method: 'POST', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ expected_revision: revision.current }),
      })
      if (!active()) return
      if (!r.ok) {
        // 后端错误是 JSON {success:false, error:{message}}
        const errJson = await r.json().catch(() => null)
        const msg = errJson?.error?.message || errJson?.detail || '请稍后重试。'
        showToast(`未能导出。${msg}`)
        return
      }
      // 从响应头拿 Content-Disposition 里的文件名,fallback 到默认
      const disp = r.headers.get('Content-Disposition') || ''
      const m = disp.match(/filename="?([^";]+)"?/)
      const encoded = disp.match(/filename\*=UTF-8''([^;]+)/i)
      let filename = m?.[1] || `${editing.title}-${Date.now()}.${format}`
      if (encoded) {
        try { filename = decodeURIComponent(encoded[1]) } catch { /* retain the plain filename */ }
      }

      const blob = await r.blob()
      if (!active()) return
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      // 等浏览器开始下载再 revoke(否则大文件可能下载不完整)
      setTimeout(() => URL.revokeObjectURL(url), 5000)
      showToast('已开始下载')
    } catch {
      showToast('下载中断，简历已保存。请检查网络后重试。')
    } finally {
      setExporting(false)
    }
  }, [editing, active])

  const showToast = useCallback((msg: string) => {
    clearTimeout(toastTimer.current)
    setToast({ message: msg, visible: !!msg })
    if (msg) toastTimer.current = setTimeout(() => setToast({ message: msg, visible: false }), 3400)
  }, [])

  const loadAll = useCallback(async () => {
    list.current?.abort()
    const controller = list.current = new AbortController()
    setLoadError(false)
    try {
      const {ok, data} = await readCenter('list?cards=1', controller.signal)
      if (controller.signal.aborted || !active()) return
      if (!ok || !data.success || !Array.isArray(data.data)) throw Error()
      setResumes(data.data)
    } catch {
      if (!controller.signal.aborted && active()) setLoadError(true)
    } finally {
      if (!controller.signal.aborted && active()) setLoading(false)
    }
  }, [active])

  const needsTemplates = !!(editing || createOpen || genOpen)
  useEffect(() => {
    if (!needsTemplates || templates.length) return
    const controller = new AbortController()
    setTemplateError(false)
    readCenter('templates/list', controller.signal)
      .then(({ok, data: d}) => {
        if (controller.signal.aborted || !active()) return
        if (!ok || !d.success || !d.data.length) throw Error()
        setTemplates(d.data)
      }).catch(() => { if (!controller.signal.aborted) setTemplateError(true) })
    return () => controller.abort()
  }, [needsTemplates, templateRetry, templates.length, active])

  const clearLink = () => {
    if (location.hash.startsWith('#/resume-center?')) history.replaceState(history.state, '', '#/resume-center')
  }

  const closeGenerator = () => {
    setGenOpen(false)
    setSourceJob(undefined)
    clearLink()
  }

  const closeImport = () => {
    setImportOpen(false)
    clearLink()
  }

  const cancelOpen = useCallback(() => {
    detail.current?.abort()
    setOpening(0)
    setReadError(0)
  }, [])

  const openResume = useCallback((resume: ResumeItem, message = '') => {
    if (!active()) return
    cancelOpen()
    setImportOpen(false)
    setGenOpen(false)
    setSourceJob(undefined)
    revision.current = resume.revision
    setNotice(message)
    setEditing(resume)
    setResumes(items => [cardOf(resume), ...items.filter(item => item.id !== resume.id)])
    history.replaceState(history.state, '', resumeUrl(resume.id))
  }, [active, cancelOpen])

  const readResume = useCallback(async (id: number, linked = false) => {
    if (!active() || mutating.current) return
    cancelOpen()
    const controller = detail.current = new AbortController()
    const hash = location.hash
    setOpening(id)
    try {
      const {ok, data} = await readCenter(String(id), controller.signal)
      if (!active() || hash !== location.hash || controller.signal.aborted) return
      if (data.error?.code === 'NOT_FOUND') {
        clearLink()
        showToast('这份简历已删除或无法访问')
        void loadAll()
      } else if (ok && data.success) openResume(data.data)
      else throw Error()
    } catch {
      if (!controller.signal.aborted && active() && hash === location.hash) {
        setReadError(id)
        if (linked) void loadAll()
      }
    } finally {
      if (detail.current === controller) setOpening(0)
    }
  }, [active, cancelOpen, loadAll, openResume, showToast])

  useEffect(() => {
    live.current = true
    const openLinked = async (event?: HashChangeEvent) => {
      const hash = location.hash
      if (event && !hash.startsWith('#/resume-center')) { cancelOpen(); return }
      if (event && beforeLeave?.current && !await beforeLeave.current()) return
      if (!active() || location.hash !== hash) return
      cancelOpen()
      setEditing(null)
      setShareTarget(null)
      setMore(null)
      setGenOpen(false)
      setImportOpen(false)
      setSourceJob(undefined)
      const query = new URLSearchParams(hash.split('?')[1] || '')
      const id = query.get('resumeId')
      if (id && /^[1-9]\d*$/.test(id)) {
        setLoading(true)
        void readResume(Number(id), true)
        return
      }
      if (query.get('compose') === 'selected') {
        if (launchTarget) {
          setSourceJob(launchTarget)
          setGenOpen(true)
        } else {
          clearLink()
          showToast('没有保留上次的岗位。请从岗位详情重新选择，或在这里起草。')
        }
      } else if (query.get('compose') === 'profile') {
        setSourceJob({ title: (query.get('job') || '').slice(0, 120), company: '', skills: [] })
        setGenOpen(true)
      } else if (query.get('import') === '1') setImportOpen(true)
      void loadAll()
    }
    void openLinked()
    window.addEventListener('hashchange', openLinked)
    return () => {
      live.current = false
      list.current?.abort()
      detail.current?.abort()
      clearTimeout(toastTimer.current)
      window.removeEventListener('hashchange', openLinked)
    }
  }, [active, beforeLeave, cancelOpen, loadAll, readResume, launchTarget, showToast])

  const handleViewChange = (mode: ViewMode) => { setViewMode(mode); localStorage.setItem(VIEW_PREF_KEY, mode) }

  // 筛选 + 排序
  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    const list = q ? resumes.filter(r => [displayTitle(r), r.job_title, r.template_key, tplName(r.template_key)].some(v => v?.toLowerCase().includes(q))) : resumes
    return sortResumes(list, sortOption)
  }, [resumes, searchQuery, sortOption])

  const createResume = async (templateKey: string) => {
    if (mutating.current || !active()) return
    mutating.current = true
    setCreating(templateKey)
    setDialogError('')
    try {
      const r = await fetch('/api/resume-center', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: '未命名简历', template_key: templateKey }),
      })
      const d = await r.json()
      if (!r.ok || !d.success) throw Error()
      if (!active()) return
      setCreateOpen(false)
      openResume(d.data)
    } catch { setDialogError('暂时无法确认是否已创建，请返回列表查看。') }
    finally { setCreating(''); mutating.current = false }
  }

  const ask = (card: Card, mode: CardAction['mode']) => {
    cancelOpen()
    setDialogError('')
    setRenameDraft(displayTitle(card))
    setAction({card, mode})
  }

  const changeCard = async (card: Card, mode: CardAction['mode'] | 'duplicate') => {
    if (mutating.current || !active()) return
    const title = renameDraft.trim()
    if (mode === 'rename' && (!title || title === displayTitle(card))) { setAction(null); return }
    cancelOpen()
    mutating.current = true
    setBusy(card.id)
    setDialogError('')
    const message = mode === 'duplicate' ? showToast : setDialogError
    try {
      const url = `/api/resume-center/${card.id}`
      const response = await fetch(mode === 'duplicate' ? url + '/duplicate' : url, mode === 'rename' ? {
        method:'PUT', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({title, expected_title: card.title}),
      } : mode === 'duplicate' ? {method:'POST'} : {
        method:'DELETE', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({title:card.title, updated_at:card.updated_at, revision:card.revision}),
      })
      const d = await response.json()
      if (!active()) return
      if (response.status === 409) {
        setDialogError(mode === 'delete' ? '这份简历刚刚更新，已停止删除。请返回列表核对。' : '另一窗口已经改名。请核对最新名称后再修改。')
        void loadAll()
        return
      }
      if (d.error?.code === 'NOT_FOUND') {
        setAction(null)
        showToast('这份简历已经不存在')
        void loadAll()
        return
      }
      if (!response.ok || !d.success) throw Error()
      list.current?.abort()
      setAction(null)
      setResumes(items => mode === 'delete' ? items.filter(item => item.id !== card.id)
        : [cardOf(d.data), ...items.filter(item => item.id !== d.data.id)])
      showToast(mode === 'duplicate' ? '已复制一份' : mode === 'delete' ? '简历已删除' : '已重命名')
    } catch {
      message(mode === 'rename' ? '改名未完成，输入已保留，请重试。' : '暂时无法确认结果，请刷新列表后再试。')
      if (mode !== 'rename') void loadAll()
    } finally { setBusy(0); mutating.current = false }
  }

  // 模板中文名：数据库里存的是英文 key，统一走 lib 里的显示名映射
  const templateName = (key: string) => tplName(key)

  // Toast 挂到 body：编辑器分支会早 return，放在任一分支的 JSX 里都会漏掉另一处
  const toastNode = createPortal(
    <div role="status">
      <TransientPanel open={toast.visible}
        className="xt-toast fixed bottom-5 inset-x-0 z-[80] mx-auto w-fit max-w-[92%] pointer-events-none px-4 py-2 rounded-lg text-sm shadow-lg"
        style={{ background: 'var(--color-surface-container-high)', color: 'var(--color-on-surface)' }}>
        {toast.message}
      </TransientPanel>
    </div>,
    document.body,
  )

  // ── 编辑器视图(JadeAI 风格三栏:模块导航 + 表单编辑 + 实时预览) ──
  if (editing) {
    return (
      <>
      <ResumeEditor
        key={editing.id}
        notice={notice}
        onDismiss={() => setNotice('')}
        resume={editing}
        templates={templates}
        onBack={() => {
          setEditing(null)
          setNotice('')
          clearLink()
          void loadAll()
        }}
        onShare={draft => setShareTarget(cardOf({ ...editing, ...draft, id: editing.id, revision:revision.current }))}
        onPlaceholder={(msg) => showToast(typeof msg === 'string' ? msg : '')}
        onExport={handleExport}
        exporting={exporting}
        onSave={async r => {
          if (!r.title.trim()) throw new Error('请填写简历标题')
          const resp = await fetch(`/api/resume-center/${r.id}`, {
            method: 'PUT', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...draftBody(r), expected_revision: revision.current }),
          })
          const d = await resp.json()
          if (resp.status === 409 || d.error?.code === 'NOT_FOUND') throw new DraftConflict()
          if (!resp.ok || !d.success || !active()) throw new Error('保存失败')
          revision.current = d.data.revision
          setResumes(items => items.map(item => item.id === r.id ? cardOf(d.data) : item))
          setEditing(item => item?.id === r.id ? d.data : item)
        }}
        onSaveCopy={async r => {
          const response = await fetch(`/api/resume-center/${r.id}/duplicate`, {
            method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(draftBody(r)),
          })
          const d = await response.json()
          if (!response.ok || !d.success) throw Error()
          openResume(d.data, '已另存为副本。原简历和分享链接不变。')
        }}
      />
      {shareTarget && (
        <ShareResumeDialog
          resumeId={shareTarget.id}
          revision={shareTarget.revision}
          resumeTitle={displayTitle(shareTarget)}
          onClose={() => setShareTarget(null)}
        />
      )}
      {toastNode}
      </>
    )
  }

  return (
    <div className="resume-workbench h-full flex flex-col">
      {/* ── 顶部操作栏 ── */}
      <header className="shrink-0 border-b" style={{ borderColor: 'var(--color-outline-variant)' }}>
        <div className="max-w-[1400px] mx-auto px-4 sm:px-8 py-5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <FileText className="h-5 w-5" style={{ color: 'var(--accent-blue)' }} />
            <h1 className="text-lg font-semibold" style={{ color: 'var(--color-on-surface)' }}>简历工作台</h1>
            <span className="text-xs tabular-nums px-2 py-0.5 rounded-full"
              style={{ background: 'var(--accent-blue-dim, #dbeafe)', color: 'var(--accent-blue, #3b82f6)' }}>
              {loading ? '读取中…' : loadError ? '加载失败' : `共 ${resumes.length} 份`}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button onClick={() => setPage('interview')}
              className="h-9 px-4 rounded-lg text-sm font-medium flex items-center gap-1.5 border"
              style={{ borderColor: 'var(--color-outline-variant)', color: 'var(--accent-blue)' }}>
              <Video className="h-4 w-4" /> AI 视频模拟面试
            </button>
            <button disabled={genOpen || importOpen} onClick={() => {cancelOpen(); setGenOpen(true)}} data-tour="dash-ai-generate"
              className="h-9 px-4 rounded-lg text-sm font-medium flex items-center gap-1.5"
              style={{ background: 'var(--color-primary)', color: 'var(--color-on-primary)' }}>
              <Wand2 className="h-4 w-4" /> 起草简历
            </button>
            <button disabled={genOpen || importOpen} onClick={() => {cancelOpen(); setImportOpen(true)}}
              className="h-9 px-4 rounded-lg text-sm font-medium flex items-center gap-1.5 border"
              style={{ borderColor: 'var(--color-outline-variant)', color: 'var(--color-on-surface-variant)' }}
              title="上传已有的 PDF / Word 简历，自动整理成在线简历">
              <Upload className="h-4 w-4" /> 导入旧简历
            </button>
            <button onClick={() => {cancelOpen(); setDialogError(''); setCreateOpen(true)}} data-tour="dash-create"
              className="h-9 px-4 rounded-lg text-sm font-medium flex items-center gap-1.5 border"
              style={{ borderColor: 'var(--color-outline-variant)', color: 'var(--color-on-surface-variant)' }}>
              <Plus className="h-4 w-4" /> 新建
            </button>
          </div>
        </div>
      </header>

      {/* ── 工具栏（搜索/排序/视图切换） ── */}
      <div className="shrink-0 border-b" style={{ borderColor: 'var(--color-outline-variant)' }}>
        <div className="resume-filters max-w-[1400px] mx-auto px-4 sm:px-8 py-3 flex items-center justify-between gap-3">
          <div className="relative w-72">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4" style={{ color: 'var(--color-on-surface-variant)' }} />
            <LiveSearchInput value={searchQuery} onValueChange={setSearchQuery} aria-label="搜索简历或岗位" type="search" placeholder="搜索简历"
              className="w-full h-9 pl-9 pr-3 rounded-lg text-sm border outline-none"
              style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface)', color: 'var(--color-on-surface)' }} />
          </div>
          <div className="flex items-center gap-2">
            <select aria-label="简历排序" value={sortOption} onChange={e => setSortOption(e.target.value as SortOption)}
              className="h-9 px-3 rounded-lg text-sm border outline-none"
              style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface)', color: 'var(--color-on-surface)' }}>
              <option value="lastEdited">最近编辑</option>
              <option value="created">最新创建</option>
              <option value="nameAsc">名称 A-Z</option>
              <option value="nameDesc">名称 Z-A</option>
            </select>
            <div className="flex items-center border rounded-lg overflow-hidden" style={{ borderColor: 'var(--color-outline-variant)' }}>
              <button aria-label="网格视图" aria-pressed={viewMode==='grid'} onClick={() => handleViewChange('grid')}
                className="h-9 w-9 flex items-center justify-center"
                style={{ background: viewMode === 'grid' ? 'var(--accent-blue-dim, #dbeafe)' : 'transparent', color: viewMode === 'grid' ? 'var(--accent-blue, #3b82f6)' : 'var(--color-on-surface-variant)' }}>
                <LayoutGrid className="h-4 w-4" />
              </button>
              <button aria-label="列表视图" aria-pressed={viewMode==='list'} onClick={() => handleViewChange('list')}
                className="h-9 w-9 flex items-center justify-center"
                style={{ background: viewMode === 'list' ? 'var(--accent-blue-dim, #dbeafe)' : 'transparent', color: viewMode === 'list' ? 'var(--accent-blue, #3b82f6)' : 'var(--color-on-surface-variant)' }}>
                <List className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* ── 内容区 ── */}
      <div className="flex-1 overflow-auto">
        <div className="max-w-[1400px] mx-auto px-4 sm:px-8 py-6">
          {!!readError && <div className="editor-read-alert flex items-center justify-center flex-wrap gap-3 py-3" role="alert">
            无法打开这份简历
            <button className="underline" onClick={() => void readResume(readError)}>重试</button>
            <button onClick={() => {cancelOpen();clearLink()}}>关闭</button>
          </div>}
          {loading ? (
            <div role="status" className="flex items-center justify-center gap-2 h-40">
              <Loader2 className="h-5 w-5 animate-spin"/>正在打开简历…
              {!!opening && <button className="underline" onClick={() => {cancelOpen();clearLink();void loadAll()}}>取消</button>}
            </div>
          ) : loadError ? (
            <div role="alert" className="text-center py-8">暂时读不到简历。<button className="underline" onClick={loadAll}>重新加载</button></div>
          ) : filtered.length === 0 ? (
            <div className="text-center py-20">
              <FileText className="h-12 w-12 mx-auto mb-4 opacity-30" style={{ color: 'var(--color-on-surface-variant)' }} />
              <p className="text-sm" style={{ color: 'var(--color-on-surface-variant)' }}>{searchQuery ? '没有匹配的简历' : '还没有简历，可以「导入旧简历」「起草简历」或从模板新建'}</p>
            </div>
          ) : (
            <div className={viewMode === 'grid' ? 'cv-library' : 'cv-library cv-library-list'}>
              {filtered.map(r => (
                <ResumeCard key={r.id} card={r} isList={viewMode === 'list'}
                  opening={r.id === opening} busy={busy === r.id}
                  onEdit={() => r.id === opening ? cancelOpen() : void readResume(r.id)}
                  onShare={() => {cancelOpen(); setShareTarget(r)}}
                  onMore={() => {cancelOpen(); setMore(r)}}
                  onAction={mode => mode === 'duplicate' ? void changeCard(r, mode) : ask(r, mode)}/>
              ))}
            </div>
          )}
        </div>
      </div>

      {more && <ActionDialog label="简历操作" onClose={() => setMore(null)}>
        <div className="cv-menu">
          <h2>{displayTitle(more)}</h2>
          <button onClick={() => { setMore(null); ask(more,'rename') }}><Pencil size={17}/>重命名</button>
          <button onClick={() => { setMore(null); setShareTarget(more) }}><Share2 size={17}/>分享</button>
          <button onClick={() => { setMore(null); void changeCard(more,'duplicate') }}><Copy size={17}/>复制一份</button>
          <button onClick={() => { setMore(null); ask(more,'delete') }}><Trash2 size={17}/>删除</button>
          <button onClick={() => setMore(null)}>取消</button>
        </div>
      </ActionDialog>}

      {action && <ActionDialog label={action.mode === 'rename' ? '重命名简历' : '删除简历'}
        onClose={() => setAction(null)} dismissible={!busy}>
        <form className="cv-confirm" onSubmit={e => {
          e.preventDefault()
          if (!busy) void changeCard(action.card, action.mode)
        }}>
          <h2>{action.mode === 'rename' ? '重命名简历' : '永久删除这份简历？'}</h2>
          {action.mode === 'rename' ?
            <input autoFocus maxLength={200} aria-label="简历新名称" value={renameDraft} disabled={!!busy}
              onChange={e => setRenameDraft(e.target.value)} onFocus={e => e.target.select()}
              onKeyDown={e => { if (isCompositionKey(e.nativeEvent) && e.key === 'Enter') e.preventDefault() }}/> :
            <p>删除后无法恢复「{displayTitle(action.card)}」，这份简历的分享链接也会失效。</p>}
          {dialogError && <p role="alert">{dialogError}</p>}
          <div className="flex items-center justify-end gap-2">
            <button type="button" disabled={!!busy} onClick={() => setAction(null)}>取消</button>
            <button type="submit" data-action={action.mode} disabled={!!busy || (action.mode === 'rename' && !renameDraft.trim())}>
              {busy ? '处理中…' : action.mode === 'rename' ? '保存名称' : '确认删除'}
            </button>
          </div>
        </form>
      </ActionDialog>}

      {createOpen && (
        <ActionDialog label="选择模板新建简历" className="cv-create" dismissible={!creating}
          onClose={() => { setCreateOpen(false); if (dialogError) void loadAll() }}>
          <div className="p-4 sm:p-6">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-base font-semibold">选择模板新建简历</h3>
              <button aria-label="关闭" disabled={!!creating} className="p-2" onClick={() => {
                setCreateOpen(false); if (dialogError) void loadAll()
              }}><X size={18}/></button>
            </div>
            {templateError && <div role="alert" className="mb-3 text-sm">暂时只有经典模板。
              <button className="underline" onClick={() => setTemplateRetry(t => t+1)}>重试</button></div>}
            {!templateError && !templates.length && <div role="status">正在加载模板…</div>}
            {dialogError && <div role="alert">{dialogError}</div>}
            <div className="grid grid-cols-2 min-[400px]:grid-cols-3 sm:grid-cols-4 gap-3 max-h-[60dvh] overflow-auto">
              {(templateError ? [classic] : templates).map(t => (
                <button key={t.id} disabled={!!creating} onClick={() => void createResume(t.template_key)}
                  className="rounded-xl border p-2 text-center hover:border-current"
                  style={{ borderColor:'var(--color-outline-variant)', background:'var(--color-surface)' }}>
                  <div className="rounded-lg bg-white dark:bg-zinc-700 h-28 overflow-hidden ring-1 ring-zinc-200/50">
                    <TemplateThumb template={t.template_key} />
                  </div>
                  <div className="mt-1.5 text-sm truncate">{creating === t.template_key ? '创建中…' : templateName(t.template_key)}</div>
                </button>
              ))}
            </div>
          </div>
        </ActionDialog>
      )}

      {genOpen && (
        <GenerateResumeDialog
          templates={templates}
          templateName={templateName}
          profileOnly={sourceJob !== undefined}
          initialJob={sourceJob?.title}
          target={sourceJob === launchTarget ? launchTarget : undefined}
          onClose={() => {
            closeGenerator()
            if (sourceJob && sourceJob === launchTarget) history.back()
          }}
          onImport={() => { closeGenerator(); setImportOpen(true) }}
          onProfile={() => { closeGenerator(); void setPage('profile-home') }}
          onGenerated={(r, message, background) => {
            closeGenerator()
            if (background) {
              if (loading) void loadAll()
              setResumes(items => [cardOf(r), ...items.filter(item => item.id !== r.id)])
              showToast('已保存新简历。' + message)
            } else openResume(r, message)
          }}
        />
      )}

      {/* ── 导入旧简历弹窗 ── */}
      {importOpen && (
        <ImportResumeDialog
          onClose={closeImport}
          onImported={(r, notice, background) => {
            closeImport()
            if (background) {
              if (loading) void loadAll()
              setResumes(items => [cardOf(r), ...items.filter(item => item.id !== r.id)])
              showToast(notice)
            } else openResume(r, notice)
          }}
        />
      )}

      {/* ── 分享弹窗（有效期、访问次数、撤销都在弹窗内） ── */}
      {shareTarget && (
        <ShareResumeDialog
          resumeId={shareTarget.id}
          revision={shareTarget.revision}
          resumeTitle={displayTitle(shareTarget)}
          onClose={() => setShareTarget(null)}
        />
      )}

      {toastNode}
    </div>
  )
}

// 两种布局共享同一组操作，触屏、键盘和鼠标均可直接打开或改名。
function ResumeCard({ card, isList, opening, busy, onEdit, onShare, onMore, onAction }: {
  card: Card; isList: boolean; opening: boolean; busy: boolean
  onEdit: () => void; onShare: () => void; onMore: () => void
  onAction: (mode: CardAction['mode'] | 'duplicate') => void
}) {
  const title = displayTitle(card)
  const date = (card.updated_at || card.created_at || '').slice(0,10)
  return <article className="cv-card" aria-label={title} aria-busy={opening || busy}>
    <button className="cv-open" title={opening ? '取消打开' : '编辑'} disabled={busy}
      aria-label={opening ? '取消打开' : '编辑 ' + title} onClick={onEdit}>
      {!isList && <div className="cv-thumb" aria-hidden="true">
        <div className="w-[80px] h-[110px] overflow-hidden bg-white dark:bg-zinc-700 shadow-sm rounded">
          <TemplateThumb template={card.template_key}/>
        </div>
      </div>}
      <div className="cv-meta">
        <strong className="truncate">{title}</strong>
        <span>{opening ? <><Loader2 size={14} className="animate-spin"/>打开中 · 取消</> :
          <><span className="truncate">{tplName(card.template_key)}</span><time>{date} 编辑</time></>}</span>
      </div>
    </button>
    <div className="resume-card-actions">
      <button title="更多操作" aria-label="更多操作" aria-haspopup="dialog" disabled={busy} onClick={onMore}>
        {busy ? <Loader2 className="animate-spin" size={18}/> : <MoreHorizontal size={20}/>}
      </button>
      <button title="重命名" aria-label="重命名" disabled={busy} onClick={() => onAction('rename')}><Pencil size={15}/>改名</button>
      <button title="分享" aria-label="分享" disabled={busy} onClick={onShare}><Share2 size={16}/></button>
      <button title="复制一份" aria-label="复制一份" disabled={busy} onClick={() => onAction('duplicate')}>
        {busy ? <Loader2 className="animate-spin" size={16}/> : <Copy size={16}/>}</button>
      <button title="删除" aria-label="删除" disabled={busy} onClick={() => onAction('delete')}><Trash2 size={16}/></button>
    </div>
  </article>
}
