import { useState, useRef, useEffect } from 'react'
import { Upload, Loader2, CheckCircle, FileText, ArrowRight, RefreshCw, Download, Trash2, Eye, X } from 'lucide-react'
import ProfileSidebar from '../../components/ProfileSidebar'
import ActionDialog from '../../components/ActionDialog'
import { JSNav } from '../../lib/NavContext'
import { useLearning } from '../../lib/LearningContext'
import ResumeAttachment, { downloadAttachment, attachmentSize, type AttachmentInfo } from '../../components/resume/ResumeAttachment'
import { checkResume, parseAttachment, resumeFileTypes, type ExtractedResume } from '../../lib/resumeAttachments'
import { pendingSkills } from '../../lib/profileDraft'
import ProfileEdit from './ProfileEdit'
import './profile.css'
import './resume-files.css'

type Reading = {item:AttachmentInfo; data?:ExtractedResume; error?:string}
const fields = {name:'姓名',target_position:'目标岗位',education:'学历',school:'学校',experience:'工作经验',phone:'手机',email:'邮箱',bio:'个人简介'}
function Recognition({data, onEdit}: {data:ExtractedResume; onEdit:() => void}) {
  const skills = pendingSkills('',data)
  const [active,setActive] = useState('')
  const trace = data.quality?.traces?.find(t => t.skill === active)
  const entries = (Object.keys(fields) as Array<keyof typeof fields>).filter(k =>
    typeof data[k] === 'string' && data[k]?.trim())
  const usable = entries.some(k=>k!=='email') || skills.length > 0
  return <div className="ra-fields">
    <div className="ra-line">
      <h3>识别结果</h3>
      {data.method && <small>{data.method === 'deepseek' ? 'AI 辅助识别' : '规则提取'}</small>}
    </div>
    {entries.length > 0 && <dl>{entries.map(k => <div key={k}><dt>{fields[k]}</dt><dd>{data[k]}</dd></div>)}</dl>}
    {skills.length > 0 && <>
      <p>点选技能查看简历中的依据</p>
      <div className="ra-line">{skills.map(s => <button className="ra-tag" key={s} aria-pressed={s===active}
        onClick={() => setActive(s===active ? '' : s)}>{s}</button>)}</div>
      {active && <div role="status" className="ra-quote">
        {trace?.found && trace.evidence?.length ? trace.evidence.map((line,i)=><p key={i}>{line}</p>)
          : '未找到明确提及该技能的原文，请核对后再添加。'}
      </div>}
    </>}
    {data.raw_text_preview && <details><summary>查看识别到的文字节选</summary>
      <div className="ra-quote">{data.raw_text_preview}</div></details>}
    {usable ? <button className="ra-main" onClick={onEdit}>核对并补全个人资料 <ArrowRight size={16}/></button>
      : <p>暂时没有可补全的资料。可先查看原文件，再选择是否重新识别。</p>}
  </div>
}

export default function Resume() {
  const {setPage} = JSNav.use()
  const {refreshSkills} = useLearning()
  const fileRef = useRef<HTMLInputElement>(null)
  const [items,setItems] = useState<AttachmentInfo[]>([])
  const [loading,setLoading] = useState(true)
  const [loadError,setLoadError] = useState(false)
  const [revision,setRevision] = useState(0)
  const [drag,setDrag] = useState(false)
  const [assist,setAssist] = useState(false)
  const [busy,setBusy] = useState('')
  const [status,setStatus] = useState('')
  const [error,setError] = useState('')
  const [preview,setPreview] = useState<Reading>()
  const [draft,setDraft] = useState<ExtractedResume>()
  const [remove,setRemove] = useState<AttachmentInfo>()
  const [result,setResult] = useState<ExtractedResume>()
  const [downloading,setDownloading] = useState('')
  const [deleting,setDeleting] = useState(false)
  const [deleteError,setDeleteError] = useState('')
  const operation = useRef<AbortController | null>(null)
  const reading = useRef<AbortController | null>(null)
  const reload = () => setRevision(v => v+1)
  useEffect(() => {
    return () => {
      operation.current?.abort(); operation.current = null
      reading.current?.abort(); reading.current = null
    }
  },[])
  useEffect(() => {
    let active = true
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(),12000)
    setLoading(true)
    setLoadError(false)
    void (async () => {
      const r = await fetch('/api/auth/resume-history?brief=1',{signal:controller.signal,cache:'no-store'})
      const d = await r.json()
      if (!r.ok || !d.success || !Array.isArray(d.data)) throw Error()
      if (active) setItems(d.data)
    })().catch(() => { if (active) setLoadError(true) })
      .finally(() => { clearTimeout(timeout); if (active) setLoading(false) })
    return () => { active = false; controller.abort(); clearTimeout(timeout) }
  },[revision])

  async function read(item:AttachmentInfo) {
    reading.current?.abort()
    const c = reading.current = new AbortController()
    const timeout = setTimeout(() => c.abort(),12000)
    setPreview({item})
    try {
      const r = await fetch('/api/auth/resume-detail?filename='+encodeURIComponent(item.path),{signal:c.signal,cache:'no-store'})
      const d = await r.json()
      if (!r.ok || !d.success || d.data?.attachment?.path !== item.path) throw Error()
      if (reading.current === c) setPreview({item,data:d.data})
    } catch {
      if (reading.current === c) setPreview({item,error:'暂时无法读取识别记录，请重试。'})
    } finally { clearTimeout(timeout) }
  }
  function closePreview() {
    reading.current?.abort()
    reading.current = null
    setPreview(undefined)
  }

  async function parse(input:File|string) {
    if (operation.current) return
    const upload = typeof input !== 'string'
    const invalid = upload ? checkResume(input) : ''
    setError(invalid); setStatus('')
    if (invalid) return
    const c = operation.current = new AbortController()
    const timeout = setTimeout(() => c.abort(),90000)
    setResult(undefined)
    setBusy(upload ? '正在上传并识别' : '正在重新识别')
    setAssist(false)
    try {
      const data = await parseAttachment(input,c.signal,true,assist)
      if (operation.current !== c) return
      setResult(data)
      setStatus(upload ? '原件已保存，个人资料尚未改动。' : '识别结果已更新，个人资料尚未改动。')
    } catch (e) {
      if (operation.current !== c) return
      setError(c.signal.aborted || e instanceof TypeError ? '未能确认结果。请先查看附件列表，避免重复上传。' : (e as Error).message)
    } finally {
      clearTimeout(timeout)
      if (operation.current === c) { operation.current = null; setBusy(''); reload() }
    }
  }
  async function download(item:AttachmentInfo) {
    if (downloading) return
    setDownloading(item.path); setError('')
    try { await downloadAttachment(item) }
    catch { setError('暂时无法下载原文件，请重试。') }
    finally { setDownloading('') }
  }
  async function confirmDelete() {
    if (!remove || operation.current) return
    setDeleting(true)
    setDeleteError('')
    const c = operation.current = new AbortController()
    const timeout = setTimeout(() => c.abort(),15000)
    try {
      const res = await fetch('/api/auth/resume-delete?filename='+encodeURIComponent(remove.path),{method:'DELETE',signal:c.signal})
      if (res.status !== 404 && (!res.ok || !(await res.json()).success)) throw Error()
      if (operation.current !== c) return
      setItems(prev=>prev.filter(row=>row.path !== remove.path))
      if (result?.attachment?.path === remove.path) setResult(undefined)
      setError(''); setRemove(undefined); setStatus('已移除附件及识别记录。')
      reload()
    } catch { if (operation.current === c) setDeleteError('未能确认删除结果，请重试。') }
    finally {
      clearTimeout(timeout)
      if (operation.current === c) { setDeleting(false); operation.current=null }
    }
  }
  return <div className="resume-files max-w-6xl mx-auto p-4 lg:px-6 lg:py-8">
    <div className="personal-layout flex gap-8">
      <ProfileSidebar/>
      <div className="flex-1 space-y-5 min-w-0">
        <div className="ra-line">
          <div className="flex-1"><h1>简历附件</h1><p>保存原文件，提取经历和技能。需要排版或导出简历时，前往简历中心。</p></div>
          <button className="ra-link" onClick={() => setPage('resume-center')}>简历中心 <ArrowRight size={16}/></button>
        </div>
        <section className="ra-block">
          <input ref={fileRef} type="file" hidden accept={resumeFileTypes}
            onChange={e => { const f=e.target.files?.[0]; e.target.value=''; if (f) void parse(f) }}/>
          <button className="ra-drop" data-over={drag} disabled={!!busy}
            onClick={() => fileRef.current?.click()}
            onDragOver={e=>{e.preventDefault();if (!busy) setDrag(true)}} onDragLeave={()=>setDrag(false)}
            onDrop={e => {e.preventDefault();setDrag(false);if (busy) return
              if (e.dataTransfer.files.length===1) void parse(e.dataTransfer.files[0])
              else setError('请每次选择一份简历。')
            }}>
            {busy ? <Loader2 size={23} className="animate-spin"/> : <Upload size={23}/>}
            <strong>{busy || '选择或拖入一份简历'}</strong>
            <small>PDF、Word 10 MB 以内，图片 5 MB 以内，TXT 2 MB 以内</small>
          </button>
          <label className="ra-option"><input type="checkbox" checked={assist} disabled={!!busy}
            onChange={e => setAssist(e.target.checked)}/>
            <span>下次使用 AI 辅助识别
              <small>扫描件或图片可开启。识别时会将文字或图片发给模型服务商。</small>
            </span>
          </label>
          <p className="ra-note">附件内容可用于后续岗位匹配和智能助手。写入个人资料前会请你确认。</p>
          {error && <p className="ra-error" role="alert">{error}</p>}
          {status && <p className="ra-status" role="status"><CheckCircle size={16}/>{status}</p>}
          {result && <div className="ra-result">
            <div className="ra-line"><strong className="flex-1">{result.attachment?.filename}</strong>
              <button aria-label="收起识别结果" onClick={()=>{setResult(undefined);setStatus('')}}><X size={17}/></button>
            </div>
            <Recognition data={result} onEdit={()=>setDraft(result)}/>
          </div>}
        </section>
        <section className="ra-block ra-list">
          <div className="ra-line"><h2 className="flex-1">{loading && !items.length ? '简历附件' : `简历附件 (${items.length})`}</h2>
            <button className="ra-link" disabled={loading || !!busy} onClick={reload}>
              <RefreshCw size={15} className={loading?'animate-spin':''}/>{loadError?'重试':'刷新'}
            </button>
          </div>
          {loadError && <p role="alert" className="ra-error">附件列表未能更新，请重试。</p>}
          {!items.length && !loadError && <p role="status">{loading ? '正在读取附件…' : '暂无附件，上传后可在这里预览、下载和重新识别。'}</p>}
          {items.map(item => <article key={item.path}>
            <FileText size={20}/>
            <div className="ra-title"><strong>{item.filename}</strong>
              <small>{[item.date,item.extension?.toUpperCase(),attachmentSize(item.size),
                item.parsed_available === false ? '仅原件' : null].filter(Boolean).join(' · ')}</small>
            </div>
            <div className="ra-actions">
              <button title="预览" onClick={()=>void read(item)}><Eye size={16}/>预览</button>
              <button title="下载原附件" disabled={!!downloading} onClick={()=>void download(item)}>
                {downloading===item.path?<Loader2 size={16} className="animate-spin"/>:<Download size={16}/>}下载
              </button>
              <button disabled={!!busy} onClick={()=>void parse(item.path)}><RefreshCw size={15}/>重新识别</button>
              <button className="ra-delete" disabled={!!busy} aria-label={`删除 ${item.filename}`} title="删除"
                onClick={()=>{setRemove(item);setDeleteError('')}}><Trash2 size={16}/></button>
            </div>
          </article>)}
        </section>
      </div>
    </div>
    {preview && <ActionDialog label="简历预览" onClose={closePreview} className="ra-dialog">
      <div>
        <div className="ra-line"><h2 className="flex-1">简历预览</h2>
          <button aria-label="关闭预览" onClick={closePreview}><X size={19}/></button></div>
        <ResumeAttachment item={preview.item}/>
        {preview.data ? <Recognition data={preview.data} onEdit={()=>setDraft(preview.data)}/>
          : preview.error ? <p role="alert">{preview.error}<button className="ra-link" onClick={()=>void read(preview.item)}>重试</button></p>
          : <p role="status">正在读取记录…</p>}
      </div>
    </ActionDialog>}
    {remove && <ActionDialog label="删除附件" className="ra-dialog ra-confirm" onClose={()=>setRemove(undefined)} dismissible={!deleting}>
      <div><h2>删除这份附件？</h2>
        <p>将永久删除「{remove.filename}」及其识别记录。已保存的个人资料、可编辑简历和独立记忆会保留。</p>
        {deleteError && <p role="alert" className="ra-error">{deleteError}</p>}
        <div className="ra-line justify-end">
          <button disabled={deleting} onClick={()=>setRemove(undefined)}>取消</button>
          <button disabled={deleting} className="ra-danger" onClick={confirmDelete}>{deleting?'删除中…':'确认删除'}</button>
        </div>
      </div>
    </ActionDialog>}
    {draft && <ProfileEdit source={draft} onClose={()=>setDraft(undefined)} onSaved={()=>{
      setDraft(undefined);closePreview();setStatus('个人资料已保存。');setError('');void refreshSkills()
    }}/>}
  </div>
}
