import { useEffect, useState } from 'react'

export interface AttachmentInfo {
  path: string; filename: string; size?: number; extension?: string; date?: string; parsed_available?: boolean
}

export interface ExtractedResume {
  name?: string; phone?: string; email?: string; education?: string; school?: string
  experience?: string; target_position?: string; bio?: string; skills?: string[]
  method?: string; extract_via?: string; raw_text_preview?: string; attachment?: AttachmentInfo
  quality?: {scored_skills?: {skill: string; confidence: number; status: string; matched_in_text?: boolean}[]
    traces?: {skill: string; evidence: string[]; found: boolean}[]
    confidence_avg?: number; verified_count?: number; unconfirmed_count?: number}
}

const limits: Record<string,number> = {
  pdf:10, doc:10, docx:10, txt:2, png:5, jpg:5, jpeg:5, webp:5, bmp:5, tif:5, tiff:5,
}
export const resumeFileTypes = Object.keys(limits).map(ext => '.' + ext).join(',')
export function checkResume(file: File) {
  const ext = file.name.includes('.') ? file.name.split('.').pop()!.toLowerCase() : ''
  const limit = limits[ext]
  if (!file.size) return '文件为空，请重新选择。'
  if (typeof limit !== 'number') return '请上传 PDF、Word、TXT 或简历图片。'
  if (file.size > limit * 1024 * 1024) return `${ext.toUpperCase()} 文件不能超过 ${limit} MB。`
  return ''
}

export async function parseAttachment(file: File | string, signal: AbortSignal, keep = false, ai = false): Promise<ExtractedResume> {
  const args = new URLSearchParams({use_ai:String(ai)})
  const upload = typeof file !== 'string'
  const form = new FormData()
  if (upload) {
    const error = checkResume(file)
    if (error) throw Error(error)
    args.set('keep',String(keep))
    form.append('file',file)
  } else args.set('filename',file)
  const r = await fetch('/api/auth/' + (upload ? 'resume-parse?' : 'resume-reparse?') + args, {
    method:'POST', body:upload ? form : undefined, signal,
  })
  if (r.status === 413) throw Error('文件过大，请压缩后重新上传。')
  if (r.status === 401) throw Error('登录已失效，请重新登录。')
  const response = await r.json().catch(() => null)
  if (!response) throw Error('识别服务暂时不可用，请稍后重试。')
  if (!r.ok || !response.success || !response.data) {
    if (response.data?.attachment && upload && keep) {
      throw Error('已保存原件，暂时无法识别。可在附件列表预览或重新识别。')
    }
    if (r.status >= 500) throw Error('识别服务暂时不可用，请稍后重试。')
    throw Error(typeof response.detail === 'string' && r.status === 400 ? response.detail
      : '没有读到可用的简历内容，请检查文件或换一份可复制文字的文档。')
  }
  return response.data
}

export const attachmentReaderUrl = (item: AttachmentInfo) => `/resume-reader?filename=${encodeURIComponent(item.path)}`
export const attachmentHeaders = () => ({ Authorization: `Bearer ${localStorage.getItem('xingtu_token') || ''}` })
const fileUrl = (path: string, preview = false) => `/api/auth/resume-file?filename=${encodeURIComponent(path)}&preview=${preview}`

async function checkedBlob(response: Response) {
  if (!response.ok) {
    const data = await response.json().catch(() => ({}))
    throw new Error(typeof data.detail === 'string' ? data.detail : '附件读取失败，请重试')
  }
  return response.blob()
}

export async function downloadAttachment(item: AttachmentInfo) {
  const blob = await checkedBlob(await fetch(fileUrl(item.path), { headers: attachmentHeaders() }))
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url; link.download = item.filename; document.body.appendChild(link); link.click(); link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 30000)
}

export function attachmentSize(size?: number) {
  if (size === undefined) return ''
  return size < 1024 * 1024 ? `${Math.max(1, Math.round(size / 1024))} KB` : `${(size / 1024 / 1024).toFixed(1)} MB`
}

export function useAttachmentPage(item: AttachmentInfo | null, page: number) {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [shown, setShown] = useState<{ url: string; path:string; page:number; type: string; text?: string } | null>(null)
  const [pageCount, setPageCount] = useState(1)
  const [attempt, setAttempt] = useState(0)
  const path = item?.path
  const preview = shown?.path === path ? shown : null
  useEffect(() => {
    const url = shown?.url
    return () => { if (url) URL.revokeObjectURL(url) }
  },[shown?.url])
  useEffect(() => { setPageCount(1); setShown(null); setError(''); setLoading(!!path) },[path])
  const paginated = ['pdf', 'doc', 'docx', 'tif', 'tiff'].includes(item?.extension || path?.split('.').pop()?.toLowerCase() || '')

  useEffect(() => {
    if (!path) return
    let disposed = false
    const controller = new AbortController()
    const timeout = window.setTimeout(() => controller.abort(), 75000)
    setLoading(true); setError('')
    void (async () => {
      try {
        const response = await fetch(fileUrl(path, true) + (paginated ? `&page=${page}` : ''), { headers: attachmentHeaders(), signal: controller.signal })
        const blob = await checkedBlob(response)
        const text = blob.type.startsWith('text/') ? await blob.text() : undefined
        if (disposed) return
        setPageCount(Number(response.headers.get('X-Page-Count')) || 1)
        setShown({ url: text == null ? URL.createObjectURL(blob) : '', path, page, type: blob.type, text })
      } catch (e) {
        if (!disposed) setError(e instanceof Error && e.name !== 'AbortError' ? e.message : '附件预览超时，请重试或下载原文件')
      } finally { window.clearTimeout(timeout); if (!disposed) setLoading(false) }
    })()
    return () => { disposed = true; controller.abort(); window.clearTimeout(timeout) }
  }, [path, attempt, page, paginated])

  return { loading, error, preview, pageCount, retry: () => setAttempt(v => v + 1) }
}
