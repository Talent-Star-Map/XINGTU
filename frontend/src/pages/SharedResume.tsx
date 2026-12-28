import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import { Printer, ZoomIn, Minimize2 } from 'lucide-react'
import { ResumePreview } from '../components/resume/ResumePreview'
import { PRINT_CSS } from '../components/resume/printCss'
import './shared-resume.css'

export default function SharedResume() {
  const { token } = useParams<{ token: string }>()
  const [data, setData] = useState<{ token: string; resume: any }>()
  const request = useRef<{ token: string; response: Promise<any> } | null>(null)
  const [error, setError] = useState('')
  const [attempt, retry] = useState(0)
  const canvas = useRef<HTMLDivElement>(null)
  const [fit, setFit] = useState(1)
  const [actual, setActual] = useState(false)
  const resume = data?.token === token ? data?.resume : null
  const fluid = !resume?.template_key || resume.template_key === 'classic'

  useEffect(() => {
    let active = true
    setActual(false)
    setError('')
    if (!token || !/^[a-f0-9]{16}$/.test(token)) {
      setError('请确认收到的是完整链接。')
      return
    }
    // A visit increments the view counter. Reuse the request on a Strict Mode remount.
    if (request.current?.token !== token) {
      request.current = {
        token, response: fetch('/api/resume-center/share/' + token, { cache: 'no-store' }).then(r => r.json()),
      }
    }
    request.current.response.then(j => {
      if (!active) return
      if (j.success && j.data) setData({ token, resume: j.data })
      else if (['NOT_FOUND', 'EXPIRED'].includes(j.error?.code)) setError('链接已失效，请联系分享人获取新链接。')
      else setError('暂时无法查看，请稍后重试。')
    }).catch(() => { if (active) setError('连接失败，请检查网络后重试。') })
    return () => { active = false }
  }, [token, attempt])

  useLayoutEffect(() => {
    if (!canvas.current || !resume) return
    const update = (w: number) => { if (w > 0) setFit(Math.min(1, (w - 2) / (210 * 96 / 25.4))) }
    update(canvas.current.clientWidth)
    const observer = new ResizeObserver(([entry]) => update(entry.contentRect.width))
    observer.observe(canvas.current)
    return () => observer.disconnect()
  }, [resume])

  if (error) return <div className="shared-message" role="alert">
    <strong>无法打开这份简历</strong>
    <p>{error}</p>
    {error.includes('重试') && <button onClick={() => { request.current = null; retry(n => n + 1) }}>重试</button>}
  </div>
  if (!resume) return <div className="shared-message" role="status">正在加载简历…</div>

  return <div className="shared-view">
    <style>{'@media print {' + PRINT_CSS + '}'}</style>
    <header>
      <strong className="truncate">{resume.title || '在线简历'}</strong>
      {!fluid && fit < 1 && <button onClick={() => setActual(x => !x)} aria-pressed={actual}>
        {actual ? <Minimize2 size={16}/> : <ZoomIn size={16}/>}{actual ? '适应屏宽' : '放大'}
      </button>}
      <button onClick={() => window.print()}><Printer size={16}/>打印 / 存为 PDF</button>
    </header>
    <div className="shared-canvas" ref={canvas}>
      <div className={'resume-export' + (fluid ? ' shared-fluid' : '')} style={{ zoom: actual || fluid ? 1 : fit }}>
        <ResumePreview resume={resume}/>
      </div>
    </div>
  </div>
}
