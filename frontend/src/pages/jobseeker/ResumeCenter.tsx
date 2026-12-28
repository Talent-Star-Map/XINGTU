import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Search, LayoutGrid, List, Plus, Wand2, Pencil, Trash2, Share2, Loader2, Sparkles, FileText, X, Upload, Copy, Video } from 'lucide-react'
import { motion, AnimatePresence } from 'framer-motion'
import ResumeEditor from '../../components/resume/editor/ResumeEditor'
import ImportResumeDialog from '../../components/resume/ImportResumeDialog'
import ShareResumeDialog from '../../components/resume/ShareResumeDialog'
import GenerateResumeDialog from '../../components/resume/GenerateResumeDialog'
import { JSNav } from '../../lib/NavContext'
import { templateName as tplName } from '../../lib/resumeTemplateNames'
import type { EditorResume } from '../../components/resume/editor/types'

// ─── token 注入 ───

// ─── 类型 ───
interface Template { id: number; name: string; template_key: string; category: string; thumbnail: string }
/** 列表里的简历 id 来自后端自增主键，一定是数字（新建草稿在保存后才会拿到真实 id） */
type ResumeItem = Omit<EditorResume, 'id'> & {
  id: number
  updated_at?: string  // 后端 _resume_to_dict 在 2026-09-05 简历工作台重命名功能里补返
}

type SortOption = 'lastEdited' | 'created' | 'nameAsc' | 'nameDesc'
type ViewMode = 'grid' | 'list'

const VIEW_PREF_KEY = 'xingtu_resume_view'

// ── 简历工作台:默认名派生 + 手动重命名支持(2026-09-05) ──
// 后端 _DEFAULT_SECTION_CONTENT 里 personal_info.content.jobTitle 是空串,
// 拿到一份简历后从 sections 里反查。section 同时带 type 和 section_type(API 返回 snake_case,
// 本地 defaultSections 注入 camelCase,两套都查,二选一即可)。
function getJobTitle(r: ResumeItem): string {
  const s = r.sections.find(
    (x: any) => x.section_type === 'personal_info' || x.type === 'personal_info',
  )
  return ((s?.content as any)?.jobTitle ?? '').trim()
}

/** 默认名 = 求职者简历里填写的岗位名称 + 最近一次填写保存的日期 */
function deriveDefaultTitle(r: ResumeItem): string {
  const job = getJobTitle(r)
  // updated_at 优先(最近一次保存),缺失回退 created_at;slice(0,10) 取 YYYY-MM-DD
  const date = ((r.updated_at || r.created_at) ?? '').slice(0, 10)
  if (job && date) return `${job} - ${date}`
  if (job) return job
  if (date) return `简历 - ${date}`
  return '未命名简历'
}

/** 展示用 title:
 *   - 后端占位串('未命名简历' 或空)→ 派生
 *   - 用户手动改过的 → 原样返回(改了就以用户为准)
 */
function displayTitle(r: ResumeItem): string {
  const t = (r.title ?? '').trim()
  if (!t || t === '未命名简历') return deriveDefaultTitle(r)
  return t
}

function sortResumes(resumes: ResumeItem[], sort: SortOption): ResumeItem[] {
  const sorted = [...resumes]
  switch (sort) {
    case 'created': return sorted.sort((a, b) => b.id - a.id)
    case 'nameAsc': return sorted.sort((a, b) => a.title.localeCompare(b.title))
    case 'nameDesc': return sorted.sort((a, b) => b.title.localeCompare(a.title))
    default: return sorted.sort((a, b) => b.id - a.id) // lastEdited
  }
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
  const { setPage } = JSNav.use()
  const [templates, setTemplates] = useState<Template[]>([])
  const [resumes, setResumes] = useState<ResumeItem[]>([])
  const [loading, setLoading] = useState(true)
  const [toast, setToast] = useState('')
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [loadError, setLoadError] = useState(false)
  const [creating, setCreating] = useState(false)
  const [notice, setNotice] = useState('')
  const [sourceJob, setSourceJob] = useState<string | undefined>(undefined)
  const loadVersion = useRef(0)

  // 搜索/排序/视图
  const [searchQuery, setSearchQuery] = useState('')
  const [sortOption, setSortOption] = useState<SortOption>('lastEdited')
  const [viewMode, setViewMode] = useState<ViewMode>('grid')

  // 新建/AI 生成弹窗
  const [createOpen, setCreateOpen] = useState(false)
  const [genOpen, setGenOpen] = useState(false)

  // 分享（弹窗内部自己读写分享状态）
  const [shareTarget, setShareTarget] = useState<ResumeItem | null>(null)

  // 导入旧简历
  const [importOpen, setImportOpen] = useState(false)

  // 当前编辑中的简历（进编辑器）
  const [editing, setEditing] = useState<ResumeItem | null>(null)

  // 导出 loading 状态(避免双击连发)
  const [exporting, setExporting] = useState(false)

  // ── 简历工作台:重命名状态(2026-09-05) ──
  // 同时只允许一个卡片进入重命名态;renamingId 存的是后端 id(ResumeItem.id 一定 number)
  const [renamingId, setRenamingId] = useState<number | null>(null)
  const [renameDraft, setRenameDraft] = useState('')

  const startRename = (r: ResumeItem) => {
    setRenamingId(r.id)
    // 用展示名(已含派生默认名)做初值,避免出现「我刚重命名进去,默认值却突然换了」的跳变
    setRenameDraft(displayTitle(r))
  }

  const cancelRename = () => {
    setRenamingId(null)
    setRenameDraft('')
  }

  // Only send the title so that another tab's newer edits remain untouched.
  const commitRename = async (r: ResumeItem) => {
    const next = renameDraft.trim()
    // 清空 / 与原值相同 → 不发请求,只关 input
    if (!next || next === r.title) { cancelRename(); return }
    cancelRename()
    try {
      const resp = await fetch(`/api/resume-center/${r.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: next }),
      })
      const d = await resp.json()
      if (d.success) {
        showToast('已重命名')
        await loadAll()  // 刷新保证 updated_at / title 同步
      } else {
        showToast(d.error?.message || '重命名失败')
      }
    } catch {
      showToast('网络错误')
    }
  }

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
        method: 'POST',
      })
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
  }, [editing])

  const showToast = useCallback((msg: string) => {
    setToast(msg)
    clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(''), 3400)
  }, [])

  const loadAll = useCallback(async () => {
    const version = ++loadVersion.current
    setLoadError(false)
    try {
      const [tr, mr] = await Promise.all([
        fetch('/api/resume-center/templates/list'),
        fetch('/api/resume-center/list'),
      ])
      const td = await tr.json()
      const md = await mr.json()
      if (loadVersion.current !== version) return
      if (td.success) setTemplates(td.data)
      if (!mr.ok || !md.success) throw Error()
      setResumes(md.data)
    } catch {
      if (loadVersion.current === version) setLoadError(true)
    } finally {
      if (loadVersion.current === version) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadAll()
    return () => { loadVersion.current++; clearTimeout(toastTimer.current) }
  }, [loadAll])

  const clearLink = () => {
    if (location.hash.startsWith('#/resume-center?')) history.replaceState(history.state, '', '#/resume-center')
  }

  const closeGenerator = () => {
    setGenOpen(false)
    setSourceJob(undefined)
    clearLink()
  }

  const openResume = (resume: ResumeItem, message = '') => {
    setNotice(message)
    setEditing(resume)
    history.replaceState(history.state, '', '#/resume-center?resumeId=' + resume.id)
  }

  // Exact assistant-created resume, including refresh and back navigation.
  useEffect(() => {
    let alive = true
    const openLinked = async () => {
      const hash = window.location.hash
      if (!hash.startsWith('#/resume-center?')) return
      const query = new URLSearchParams(hash.split('?')[1] || '')
      if (query.get('compose') === 'profile') {
        setSourceJob((query.get('job') || '').slice(0, 120))
        setGenOpen(true)
        return
      }
      const id = query.get('resumeId')
      if (!id || !/^[1-9]\d*$/.test(id)) return
      const actor = localStorage.getItem('xingtu_token')
      try {
        const response = await fetch(`/api/resume-center/${id}`)
        const data = await response.json()
        if (!alive || hash !== location.hash || localStorage.getItem('xingtu_token') !== actor) return
        if (response.ok && data.success) setEditing(data.data)
        else showToast('这份简历不存在或无权访问')
      } catch { if (alive) showToast('读取简历失败，请重试') }
    }
    void openLinked()
    window.addEventListener('hashchange', openLinked)
    return () => { alive = false; window.removeEventListener('hashchange', openLinked) }
  }, [])

  // 视图偏好持久化
  useEffect(() => {
    const stored = localStorage.getItem(VIEW_PREF_KEY)
    if (stored === 'list' || stored === 'grid') setViewMode(stored)
  }, [])
  const handleViewChange = (mode: ViewMode) => { setViewMode(mode); localStorage.setItem(VIEW_PREF_KEY, mode) }

  // 筛选 + 排序
  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    const list = q ? resumes.filter(r => r.title.toLowerCase().includes(q) || r.template_key.toLowerCase().includes(q)) : resumes
    return sortResumes(list, sortOption)
  }, [resumes, searchQuery, sortOption])

  // ── 新建空简历 ──
  const createResume = async (templateKey: string) => {
    if (creating) return
    setCreating(true)
    try {
      const r = await fetch('/api/resume-center', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: '未命名简历', template_key: templateKey }),
      })
      const d = await r.json()
      if (!d.success) { showToast(d.error?.message || '创建失败'); return }
      // POST 已原子创建五个默认区块，无需再以空白内容覆盖编辑。
      setCreateOpen(false)
      setResumes(items => [d.data, ...items.filter(item => item.id !== d.data.id)])
      openResume(d.data)
    } catch { showToast('创建未完成，请检查网络。') }
    finally { setCreating(false) }
  }

  // ── 删除 ──
  const deleteResume = async (id: number) => {
    const item = resumes.find(r => r.id === id)
    if (!item || !confirm('永久删除「' + displayTitle(item) + '」？删除后无法恢复，已生成的分享链接也会失效。')) return
    try {
      const r = await fetch(`/api/resume-center/${id}`, { method: 'DELETE' })
      const d = await r.json()
      if (d.success) { showToast('简历已删除'); if (editing?.id === id) setEditing(null); await loadAll() }
      else showToast(d.error?.message || '删除失败')
    } catch { showToast('网络错误') }
  }

  // ── 复制简历 ──
  const duplicateResume = async (id: number) => {
    try {
      const r = await fetch(`/api/resume-center/${id}/duplicate`, { method: 'POST' })
      const d = await r.json()
      if (d.success) { showToast('已复制一份'); await loadAll() }
      else showToast(d.error?.message || '复制失败')
    } catch { showToast('网络错误') }
  }

  // 模板中文名：数据库里存的是英文 key，统一走 lib 里的显示名映射
  const templateName = (key: string) => tplName(key)

  // Toast 挂到 body：编辑器分支会早 return，放在任一分支的 JSX 里都会漏掉另一处
  const toastNode = createPortal(
    <AnimatePresence>
      {toast && (
        <motion.div role="status" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
          className="xt-toast fixed bottom-5 inset-x-0 z-[80] mx-auto w-fit max-w-[92%] pointer-events-none px-4 py-2 rounded-lg text-sm shadow-lg"
          style={{ background: 'var(--color-surface-container-high)', color: 'var(--color-on-surface)' }}>
          {toast}
        </motion.div>
      )}
    </AnimatePresence>,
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
        onShare={draft => setShareTarget({ ...editing, ...draft, id: editing.id })}
        onPlaceholder={(msg) => showToast(typeof msg === 'string' ? msg : '')}
        onExport={handleExport}
        exporting={exporting}
        onSave={async r => {
          if (!r.title.trim()) throw new Error('请填写简历标题')
          const resp = await fetch(`/api/resume-center/${r.id}`, {
            method: 'PUT', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title: r.title, language: r.language, template_key: r.template_key, sections: r.sections }),
          })
          const d = await resp.json()
          if (!resp.ok || !d.success) throw new Error('保存失败')
          setResumes(items => items.map(item => item.id === r.id ? d.data : item))
          setEditing(item => item?.id === r.id ? d.data : item)
        }}
      />
      {shareTarget && (
        <ShareResumeDialog
          resumeId={shareTarget.id}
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
              共 {resumes.length} 份
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button onClick={() => setPage('interview')}
              className="h-9 px-4 rounded-lg text-sm font-medium flex items-center gap-1.5 border"
              style={{ borderColor: 'var(--color-outline-variant)', color: 'var(--accent-blue)' }}>
              <Video className="h-4 w-4" /> AI 视频模拟面试
            </button>
            <button onClick={() => setGenOpen(true)} data-tour="dash-ai-generate"
              className="h-9 px-4 rounded-lg text-sm font-medium flex items-center gap-1.5"
              style={{ background: 'var(--accent-blue)', color: '#fff' }}>
              <Wand2 className="h-4 w-4" /> AI 生成简历
            </button>
            <button onClick={() => setImportOpen(true)}
              className="h-9 px-4 rounded-lg text-sm font-medium flex items-center gap-1.5 border"
              style={{ borderColor: 'var(--color-outline-variant)', color: 'var(--color-on-surface-variant)' }}
              title="上传已有的 PDF / Word 简历，自动整理成在线简历">
              <Upload className="h-4 w-4" /> 导入旧简历
            </button>
            <button onClick={() => setCreateOpen(true)} data-tour="dash-create"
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
            <input value={searchQuery} onChange={e => setSearchQuery(e.target.value)} placeholder="搜索简历…"
              className="w-full h-9 pl-9 pr-3 rounded-lg text-sm border outline-none"
              style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface)', color: 'var(--color-on-surface)' }} />
          </div>
          <div className="flex items-center gap-2">
            <select value={sortOption} onChange={e => setSortOption(e.target.value as SortOption)}
              className="h-9 px-3 rounded-lg text-sm border outline-none"
              style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface)', color: 'var(--color-on-surface)' }}>
              <option value="lastEdited">最近编辑</option>
              <option value="created">最新创建</option>
              <option value="nameAsc">名称 A-Z</option>
              <option value="nameDesc">名称 Z-A</option>
            </select>
            <div className="flex items-center border rounded-lg overflow-hidden" style={{ borderColor: 'var(--color-outline-variant)' }}>
              <button onClick={() => handleViewChange('grid')}
                className="h-9 w-9 flex items-center justify-center"
                style={{ background: viewMode === 'grid' ? 'var(--accent-blue-dim, #dbeafe)' : 'transparent', color: viewMode === 'grid' ? 'var(--accent-blue, #3b82f6)' : 'var(--color-on-surface-variant)' }}>
                <LayoutGrid className="h-4 w-4" />
              </button>
              <button onClick={() => handleViewChange('list')}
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
          {loading ? (
            <div className="flex items-center justify-center h-40"><Loader2 className="h-5 w-5 animate-spin" style={{ color: 'var(--accent-blue)' }} /></div>
          ) : loadError ? (
            <div role="alert" className="text-center py-8">暂时读不到简历。<button className="underline" onClick={loadAll}>重新加载</button></div>
          ) : filtered.length === 0 ? (
            <div className="text-center py-20">
              <FileText className="h-12 w-12 mx-auto mb-4 opacity-30" style={{ color: 'var(--color-on-surface-variant)' }} />
              <p className="text-sm" style={{ color: 'var(--color-on-surface-variant)' }}>{searchQuery ? '没有匹配的简历' : '还没有简历，可以「导入旧简历」「AI 生成」或从模板新建'}</p>
            </div>
          ) : viewMode === 'grid' ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
              {filtered.map(r => (
                <ResumeCard
                  key={r.id} resume={r} templateName={templateName(r.template_key)}
                  onEdit={() => openResume(r)} onDelete={() => deleteResume(r.id)} onShare={() => setShareTarget(r)}
                  onDuplicate={() => duplicateResume(r.id)}
                  renamingId={renamingId} renameDraft={renameDraft} setRenameDraft={setRenameDraft}
                  startRename={startRename} commitRename={commitRename} cancelRename={cancelRename}
                />
              ))}
            </div>
          ) : (
            <div className="space-y-2">
              {filtered.map(r => (
                <ResumeListItem
                  key={r.id} resume={r} templateName={templateName(r.template_key)}
                  onEdit={() => openResume(r)} onDelete={() => deleteResume(r.id)} onShare={() => setShareTarget(r)}
                  onDuplicate={() => duplicateResume(r.id)}
                  renamingId={renamingId} renameDraft={renameDraft} setRenameDraft={setRenameDraft}
                  startRename={startRename} commitRename={commitRename} cancelRename={cancelRename}
                />
              ))}
            </div>
          )}
        </div>
      </div>

      {/* ── 新建弹窗 ── */}
      <AnimatePresence>
        {createOpen && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: 'rgba(0,0,0,0.4)' }}
            onClick={() => setCreateOpen(false)}>
            <motion.div initial={{ scale: 0.96, y: 10 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 10 }}
              className="w-full max-w-2xl rounded-2xl p-6 shadow-2xl" style={{ background: 'var(--color-surface-container-lowest)' }}
              onClick={e => e.stopPropagation()}>
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-base font-semibold" style={{ color: 'var(--color-on-surface)' }}>选择模板新建简历</h3>
                <button onClick={() => setCreateOpen(false)} style={{ color: 'var(--color-on-surface-variant)' }}><X className="h-4 w-4" /></button>
              </div>
              <div className="grid grid-cols-3 sm:grid-cols-4 gap-3 max-h-[60vh] overflow-auto">
                {templates.map(t => (
                  <button key={t.id} disabled={creating} onClick={() => createResume(t.template_key)}
                    className="rounded-xl border p-2 text-center transition-all hover:-translate-y-0.5 hover:shadow-lg"
                    style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface)' }}>
                    <div className="rounded-lg bg-white dark:bg-zinc-700 h-28 overflow-hidden ring-1 ring-zinc-200/50">
                      <TemplateThumb template={t.template_key} />
                    </div>
                    <div className="mt-1.5 text-xs truncate" style={{ color: 'var(--color-on-surface)' }}>{templateName(t.template_key)}</div>
                  </button>
                ))}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {genOpen && (
        <GenerateResumeDialog
          templates={templates}
          templateName={templateName}
          profileOnly={sourceJob !== undefined}
          initialJob={sourceJob}
          onClose={closeGenerator}
          onImport={() => { closeGenerator(); setImportOpen(true) }}
          onProfile={() => { closeGenerator(); void setPage('profile-home') }}
          onGenerated={(r, message, background) => {
            closeGenerator()
            setResumes(items => [r, ...items.filter(item => item.id !== r.id)])
            if (background) showToast('已保存新简历。' + message)
            else openResume(r, message)
          }}
        />
      )}

      {/* ── 导入旧简历弹窗 ── */}
      {importOpen && (
        <ImportResumeDialog
          onClose={() => setImportOpen(false)}
          onImported={(r, notice, background) => {
            setImportOpen(false)
            setResumes(items => [r, ...items.filter(item => item.id !== r.id)])
            if (background) showToast(notice)
            else openResume(r, notice)
          }}
        />
      )}

      {/* ── 分享弹窗（有效期、访问次数、撤销都在弹窗内） ── */}
      {shareTarget && (
        <ShareResumeDialog
          resumeId={shareTarget.id}
          resumeTitle={displayTitle(shareTarget)}
          onClose={() => setShareTarget(null)}
        />
      )}

      {toastNode}
    </div>
  )
}

// ─── 简历卡片（网格视图） ───
function ResumeCard({ resume, templateName, onEdit, onDelete, onShare, onDuplicate,
  renamingId, renameDraft, setRenameDraft, startRename, commitRename, cancelRename }: {
  resume: ResumeItem; templateName: string
  onEdit: () => void; onDelete: () => void; onShare: () => void; onDuplicate: () => void
  renamingId: number | null; renameDraft: string
  setRenameDraft: (v: string) => void
  startRename: (r: ResumeItem) => void
  commitRename: (r: ResumeItem) => void
  cancelRename: () => void
}) {
  return (
    <div className="group relative overflow-hidden rounded-xl border transition-all duration-200 hover:shadow-lg hover:-translate-y-0.5"
      style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}>
      {/* 模板缩略图 */}
      <div className="relative border-b p-2.5" style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container)' }}>
        <div className="mx-auto h-[110px] w-[80px] bg-white dark:bg-zinc-700 rounded shadow-sm ring-1 ring-zinc-200/50 overflow-hidden">
          <TemplateThumb template={resume.template_key} />
        </div>
        {/* 悬停操作 */}
        <div className="resume-card-actions flex items-center justify-center gap-1"
          >
          <button onClick={onEdit} className="mx-1 p-2 rounded-lg bg-white text-zinc-700 hover:bg-zinc-100" title="编辑">
            <Pencil className="h-4 w-4" />
          </button>
          <button onClick={onShare} className="mx-1 p-2 rounded-lg bg-white text-zinc-700 hover:bg-zinc-100" title="分享">
            <Share2 className="h-4 w-4" />
          </button>
          <button onClick={onDuplicate} className="mx-1 p-2 rounded-lg bg-white text-zinc-700 hover:bg-zinc-100" title="复制一份">
            <Copy className="h-4 w-4" />
          </button>
          <button onClick={onDelete} title="删除" className="mx-1 p-2 rounded-lg bg-white text-red-500 hover:bg-red-50">
            <Trash2 className="h-4 w-4" />
          </button>
        </div>
      </div>
      {/* 信息 */}
      <div className="p-2.5">
        <RenameableTitle
          resume={resume}
          isRenaming={renamingId === resume.id}
          draft={renameDraft}
          setDraft={setRenameDraft}
          startRename={startRename}
          commitRename={commitRename}
          cancelRename={cancelRename}
        />
        <div className="text-xs mt-0.5 flex items-center justify-between" style={{ color: 'var(--color-on-surface-variant)' }}>
          <span className="truncate">{templateName}</span>
          <span className="shrink-0 ml-1">{resume.created_at?.slice(0, 10)}</span>
        </div>
      </div>
    </div>
  )
}

// ─── 简历列表项（列表视图） ───
function ResumeListItem({ resume, templateName, onEdit, onDelete, onShare, onDuplicate,
  renamingId, renameDraft, setRenameDraft, startRename, commitRename, cancelRename }: {
  resume: ResumeItem; templateName: string
  onEdit: () => void; onDelete: () => void; onShare: () => void; onDuplicate: () => void
  renamingId: number | null; renameDraft: string
  setRenameDraft: (v: string) => void
  startRename: (r: ResumeItem) => void
  commitRename: (r: ResumeItem) => void
  cancelRename: () => void
}) {
  return (
    <div className="flex items-center gap-3 rounded-xl border px-4 py-3 transition-colors hover:bg-black/5"
      style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}>
      <div className="w-9 h-11 bg-white dark:bg-zinc-700 rounded ring-1 ring-zinc-200/50 overflow-hidden shrink-0">
        <TemplateThumb template={resume.template_key} />
      </div>
      <div className="flex-1 min-w-0">
        <RenameableTitle
          resume={resume}
          isRenaming={renamingId === resume.id}
          draft={renameDraft}
          setDraft={setRenameDraft}
          startRename={startRename}
          commitRename={commitRename}
          cancelRename={cancelRename}
        />
        <div className="text-xs mt-0.5" style={{ color: 'var(--color-on-surface-variant)' }}>{templateName} · {resume.created_at?.slice(0, 10)}</div>
      </div>
      <div className="flex items-center gap-1 shrink-0">
        <button onClick={onEdit} className="p-1.5 rounded-lg hover:opacity-70" style={{ color: 'var(--color-on-surface-variant)' }} title="编辑"><Pencil className="h-4 w-4" /></button>
        <button onClick={onShare} className="p-1.5 rounded-lg hover:opacity-70" style={{ color: 'var(--color-on-surface-variant)' }} title="分享"><Share2 className="h-4 w-4" /></button>
        <button onClick={onDuplicate} className="p-1.5 rounded-lg hover:opacity-70" style={{ color: 'var(--color-on-surface-variant)' }} title="复制一份"><Copy className="h-4 w-4" /></button>
        <button onClick={onDelete} className="p-1.5 rounded-lg hover:opacity-70" style={{ color: 'var(--accent-red)' }}><Trash2 className="h-4 w-4" /></button>
      </div>
    </div>
  )
}

// ─── 可重命名标题(grid 卡片 / list 行共用)───
// 默认:span + 双击进入 + hover 露 ✎
// 重命名:input + autoFocus + 全选 + Enter 提交 / Esc 取消 / blur 提交
// 模式参考 components/resume/editor/SectionCard.tsx
function RenameableTitle({ resume, isRenaming, draft, setDraft, startRename, commitRename, cancelRename }: {
  resume: ResumeItem
  isRenaming: boolean
  draft: string
  setDraft: (v: string) => void
  startRename: (r: ResumeItem) => void
  commitRename: (r: ResumeItem) => void
  cancelRename: () => void
}) {
  if (isRenaming) {
    return (
      <input
        autoFocus
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={(e) => e.target.select()}
        onBlur={() => commitRename(resume)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); commitRename(resume) }
          if (e.key === 'Escape') { e.preventDefault(); cancelRename() }
        }}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        className="w-full text-sm font-medium px-1.5 py-0.5 rounded border outline-none"
        style={{
          borderColor: 'var(--accent-blue)',
          background: 'var(--color-surface)',
          color: 'var(--color-on-surface)',
        }}
      />
    )
  }
  return (
    <div
      className="group/title flex items-center gap-1 cursor-text min-w-0"
      onDoubleClick={(e) => {
        e.stopPropagation()
        startRename(resume)
      }}
      title="双击重命名"
    >
      <span
        className="text-sm font-medium truncate flex-1 min-w-0"
        style={{ color: 'var(--color-on-surface)' }}
      >
        {displayTitle(resume)}
      </span>
      <Pencil
        className="h-3 w-3 shrink-0 opacity-0 group-hover/title:opacity-60 transition-opacity"
        style={{ color: 'var(--color-on-surface-variant)' }}
      />
    </div>
  )
}

// 编辑器已迁移到 components/resume/editor/ResumeEditor.tsx
