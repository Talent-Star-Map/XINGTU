import { useEffect, useRef, useState } from 'react'
import { Sparkles, Upload, X } from 'lucide-react'
import ManualSkillInput from './ManualSkillInput'

const limits: Record<string, number> = {
  pdf: 10, doc: 10, docx: 10, txt: 2, png: 5, jpg: 5, jpeg: 5, webp: 5, bmp: 5, tif: 5, tiff: 5,
}

interface Props {
  skills: string[]
  custom: boolean
  loading: boolean
  error: string
  recommended: boolean
  analyzing: boolean
  onChoose: (skills: string[] | null, recommend: boolean) => void
  onRetry: () => void
  onGoToResume: () => void
}

export default function ResumeUploader({
  skills, custom, loading, error, recommended, analyzing, onChoose, onRetry, onGoToResume,
}: Props) {
  const input = useRef<HTMLInputElement>(null)
  const pending = useRef<AbortController | null>(null)
  const [dragging, setDragging] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const [draft, setDraft] = useState<string[] | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [source, setSource] = useState('')
  const edit = useRef<HTMLButtonElement>(null)
  const hasSkills = skills.length > 0
  const uploadVisible = !loading && (draft !== null || !hasSkills)
  const displayed = expanded ? skills : skills.slice(0, 6)

  useEffect(() => () => { pending.current?.abort(); pending.current = null }, [])

  function close() {
    pending.current?.abort()
    pending.current = null
    setBusy(false)
    setProblem('')
    setSource('')
    setDraft(null)
    setExpanded(false)
    edit.current?.focus({ preventScroll: true })
  }

  async function upload(file: File) {
    if (pending.current) return
    const ext = file.name.split('.').pop()?.toLowerCase() || ''
    const limit = limits[ext]
    if (!file.size) { setProblem('文件为空，请重新选择。'); return }
    if (typeof limit !== 'number') { setProblem('请上传 PDF、Word、TXT 或简历图片。'); return }
    if (file.size > limit * 1024 * 1024) { setProblem(`${ext.toUpperCase()} 文件不能超过 ${limit} MB。`); return }
    const op = new AbortController()
    pending.current = op
    setBusy(true)
    setProblem('')
    const timeout = window.setTimeout(() => op.abort(), 90000)
    try {
      const form = new FormData()
      form.append('file', file)
      const r = await fetch('/api/auth/resume-parse', { method: 'POST', body: form, signal: op.signal })
      const d = await r.json()
      if (op !== pending.current) return
      if (!r.ok || !d.success) throw new Error()
      const extracted: string[] = Array.isArray(d.data?.skills)
        ? d.data.skills.filter((s: unknown) => typeof s === 'string' && s.trim()) : []
      if (!extracted.length) { setProblem('没有识别出技能，可手动添加。'); return }
      const all = [...(draft ?? skills), ...extracted].map(s => s.trim())
      setDraft(Array.from(new Map(all.map(s => [s.toLowerCase(), s])).values()))
      setSource(file.name)
    } catch {
      if (op === pending.current) setProblem('暂时无法读取这份简历，可重试或手动添加技能。')
    } finally {
      window.clearTimeout(timeout)
      if (op === pending.current) { pending.current = null; setBusy(false) }
    }
  }

  return <section className="xt-card p-4 sm:px-5 space-y-3 text-sm" aria-label="匹配技能">
    {error && <p role="alert">{error} <button className="xt-link" onClick={onRetry}>重试</button></p>}
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <div className="mr-auto">
        <h2 className="font-semibold text-base">
          {draft ? '调整本次匹配的技能' : loading ? '正在读取技能…'
            : hasSkills ? `已选择 ${skills.length} 项技能` : '添加技能，查看适合你的岗位'}
        </h2>
        <p className="xt-muted text-xs mt-1">
          {draft || custom ? '仅用于本次匹配，不改动个人资料' : loading ? '可以先浏览下方岗位'
            : hasSkills ? '来自简历、个人资料和已掌握的技能' : '也可以直接浏览下方岗位'}
        </p>
      </div>
      {!loading && <button className="xt-link" ref={edit} disabled={busy}
        aria-expanded={!!draft} onClick={() => draft ? close() : setDraft(skills)}>
        {draft ? '取消' : hasSkills ? '调整技能' : '手动输入'}
      </button>}
      {!draft && custom && <button className="xt-link" onClick={() => onChoose(null, false)}>恢复个人技能</button>}
      {!draft && !loading && hasSkills && !recommended &&
        <button onClick={() => onChoose(custom ? skills : null, true)} className="xt-primary">
          <Sparkles className="size-4" /> 智能匹配
        </button>}
      {!draft && analyzing && <button onClick={() => onChoose(custom ? skills : null, false)} className="xt-secondary">
        <X className="size-4" /> 取消匹配
      </button>}
    </div>
    {!draft && !loading && hasSkills && <div className="flex items-center flex-wrap gap-1.5">
      {displayed.map(s => <span key={s} className="xt-tag">{s}</span>)}
      {skills.length > 6 && <button className="xt-link text-xs" aria-expanded={expanded}
        onClick={() => setExpanded(v => !v)}>{expanded ? '收起技能' : `另有 ${skills.length - 6} 项`}</button>}
    </div>}
    {draft && <fieldset disabled={busy}>
      <ManualSkillInput tags={draft} onTagsChange={setDraft} />
    </fieldset>}
    {uploadVisible && <div className="space-y-2">
      <input ref={input} type="file" accept={Object.keys(limits).map(ext => '.' + ext).join(',')} hidden
        onChange={e => { const f = e.target.files?.[0]; if (f) void upload(f); e.target.value = '' }} />
      <div className="flex items-center flex-wrap gap-x-3 gap-y-1 xt-drop" data-dragging={dragging}
        onDragOver={e => { e.preventDefault(); if (!busy) setDragging(true) }}
        onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false) }}
        onDrop={e => {
          e.preventDefault()
          setDragging(false)
          const files = e.dataTransfer.files
          if (files.length === 1) void upload(files[0])
          else setProblem('一次只能上传一份简历。')
        }}>
        {busy ? <>
          <span role="status">正在从简历提取技能…</span>
          <button className="xt-link" onClick={close}>停止等待</button>
        </> : <>
          <button className="xt-secondary" onClick={() => input.current?.click()}>
            <Upload className="size-4" /> 上传简历
          </button>
          <span className="xt-muted text-xs">支持 PDF、Word、TXT 和图片，上传后会保存原件</span>
          {!draft && <button onClick={onGoToResume} className="xt-link ml-auto">简历中心</button>}
        </>}
      </div>
      {problem && <p role="alert" className="text-[var(--accent-red)]">{problem}</p>}
      {source && <p role="status" className="xt-muted text-xs">已从「{source}」添加技能，请确认后再匹配。</p>}
    </div>}
    {draft && <div className="flex justify-end items-center gap-3">
      <button className="xt-link" disabled={!draft.length || busy}
        onClick={() => { onChoose(draft, false); close() }}>仅应用技能</button>
      <button className="xt-primary" disabled={!draft.length || busy}
        onClick={() => { onChoose(draft, true); close() }}><Sparkles className="size-4" /> 开始匹配</button>
    </div>}
  </section>
}
