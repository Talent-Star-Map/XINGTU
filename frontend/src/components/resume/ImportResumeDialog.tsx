import { useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { FileText, Loader2, Upload, X } from 'lucide-react'
import type { EditorResume } from './editor/types'
import './compose.css'

type ImportedResume = EditorResume & {
  id: number
  import_meta?: { warnings: string[]; method: string; extract_via: string }
}

interface Props {
  onClose: () => void
  onImported: (resume: ImportedResume, notice: string, background: boolean) => void
}

const ACCEPT = '.pdf,.docx,.doc,.txt,.png,.jpg,.jpeg,.webp,.bmp,.tif,.tiff'

export default function ImportResumeDialog({ onClose, onImported }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const chooser = useRef<HTMLInputElement>(null)
  const pending = useRef(false)
  const collapsed = useRef(false)
  const [file, setFile] = useState<File | null>(null)
  const [dragging, drag] = useState(false)
  const [useAI, allowAI] = useState(false)
  const [busy, setBusy] = useState(false)
  const [hidden, hide] = useState(false)
  const [error, fail] = useState('')

  useLayoutEffect(() => {
    const el = dialog.current!
    if (!hidden) el.showModal()
    return () => el.close()
  }, [hidden])

  function dismiss() {
    if (!pending.current) return onClose()
    collapsed.current = true
    hide(true)
  }

  function pick(f?: File) {
    if (!f || pending.current) return
    setFile(null)
    allowAI(false)
    const ext = f.name.match(/\.[^.]+$/)?.[0].toLowerCase()
    if (!ext || !ACCEPT.split(',').includes(ext)) return fail('请选择 PDF、Word、TXT 文件或图片。')
    if (!f.size) return fail('这个文件是空的，请重新选择。')
    if (f.size > 12 * 1024 * 1024) return fail('文件超过 12 MB，请压缩后再选。')
    setFile(f)
    fail('')
  }

  async function upload(e: FormEvent) {
    e.preventDefault()
    if (!file || pending.current) return
    const actor = localStorage.getItem('xingtu_token')
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(),120000)
    pending.current = true
    setBusy(true)
    fail('')
    try {
      const body = new FormData()
      body.append('file', file)
      const res = await fetch('/api/resume-center/import?use_ai=' + useAI, { method: 'POST', body, signal: controller.signal })
      if (res.status === 413) return fail('文件过大，请压缩后重试。')
      if (res.status === 401 || res.status === 403) return fail('请登录求职者账号后重试。')
      const d = await res.json()
      if (!dialog.current || actor !== localStorage.getItem('xingtu_token')) return
      if (!res.ok || !d.success || !d.data?.id) {
        return fail(d.error?.message || (res.status === 400 && typeof d.detail === 'string' ? d.detail : '导入未完成，请检查文件后重试。'))
      }
      const meta = d.data.import_meta
      const via = meta?.method === 'deepseek' ? 'AI 辅助识别' : meta?.extract_via?.includes('ocr') ? '图片文字识别' : '基础识别'
      const note = meta?.warnings?.join('。') || '请核对姓名、联系方式和项目经历。'
      onImported(d.data, via + '完成，已另存为新简历。' + note, collapsed.current)
    } catch {
      fail('未收到导入结果。请先到简历列表查看是否已保存，再决定是否重试。')
    } finally {
      clearTimeout(timeout)
      pending.current = false
      setBusy(false)
    }
  }

  return <>
    {hidden && <button className="compose-reopen" onClick={() => { collapsed.current = false; hide(false) }}>
      {busy ? '正在导入简历' : '查看导入提示'} · 展开
    </button>}
    <dialog ref={dialog} className="resume-compose" aria-labelledby="import-title"
      onCancel={e => { e.preventDefault(); dismiss() }}>
      <form onSubmit={upload}>
        <header>
          <h2 id="import-title">导入旧简历</h2>
          <button type="button" aria-label={busy ? '收起' : '关闭'} onClick={dismiss}><X size={19}/></button>
        </header>
        <div className="compose-body">
          <fieldset disabled={busy}>
            <input type="file" ref={chooser} accept={ACCEPT} style={{ display: 'none' }} aria-label="简历文件"
              onChange={e => { pick(e.currentTarget.files?.[0]); e.currentTarget.value = '' }}/>
            <button type="button" className="resume-file-picker" data-drag={dragging}
              onClick={() => chooser.current?.click()}
              onDragOver={e => { e.preventDefault(); drag(true) }}
              onDragLeave={() => drag(false)}
              onDrop={e => { e.preventDefault(); drag(false)
                if (e.dataTransfer.files.length !== 1) { fail('请每次选择一份简历。'); return }
                pick(e.dataTransfer.files[0]) }}>
              {file ? <FileText size={25}/> : <Upload size={25}/>}
              <strong>{file?.name || '选择简历文件'}</strong>
              <small>{file ? Math.ceil(file.size / 1024) + ' KB · 重新选择' : 'PDF、Word、TXT 或图片 · 最大 12\u00a0MB'}</small>
            </button>
            <small className="block">原件保存在简历附件中，识别内容可用于匹配和智能助手。导入后会另建一份可编辑的简历。</small>
            {file && <>
              {/\.pdf$/i.test(file.name) &&
                <small className="block">扫描版 PDF 最多识别前 3 页。</small>}
              <label className="compose-polish">
                <input type="checkbox" checked={useAI} onChange={e => allowAI(e.target.checked)}/>
                <span>使用 AI 辅助识别<small>开启后会将简历文字发给模型服务，图片识别失败时还会发送图像。</small></span>
              </label>
            </>}
          </fieldset>
        </div>
        <footer>
          {error && <p role="alert">{error}</p>}
          <div>
            <p role="status">{busy ? '收起后会继续导入' : file ? useAI ? 'AI 辅助识别' : '基础识别' : '一次导入一份'}</p>
            {busy ? <button key="hide" type="button" onClick={dismiss}><Loader2 size={16} className="animate-spin"/>后台导入</button>
              : <button key="submit" type="submit" disabled={!file}>开始导入</button>}
          </div>
        </footer>
      </form>
    </dialog>
  </>
}
