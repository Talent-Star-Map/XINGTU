import { useEffect, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import { PRINT_CSS } from '../components/resume/printCss'
import { ResumePreview } from '../components/resume/ResumePreview'

// 后端驱动的浏览器拦截这一页的数据请求，打印时不重新读取正在编辑的简历。
export default function ResumePrint() {
  const { token } = useParams<{ token: string }>()
  // Strict Mode may run the effect twice. Share just this page's single-use request.
  const request = useRef<{ token: string; response: Promise<any> } | null>(null)
  const [loaded, setLoaded] = useState<{ token: string; data: any } | null>(null)
  const resume = loaded?.token === token ? loaded?.data : null
  const [error, setError] = useState<string>('')

  useEffect(() => {
    let cancelled = false
    if (!token) {
      setError('缺少打印参数')
      return
    }
    setError('')
    if (request.current?.token !== token) {
      request.current = {
        token,
        response: fetch(`/api/resume-center/print/${token}`, { cache: 'no-store' }).then(r => r.json()),
      }
    }
    request.current.response.then(j => {
      if (cancelled) return
      if (j.success && j.data) setLoaded({ token, data: j.data })
      else setError('打印链接已失效，请从简历中心重新导出。')
    }).catch(() => {
      if (!cancelled) setError('无法加载简历，请重新导出。')
    })
    return () => { cancelled = true }
  }, [token])

  if (error) {
    return (
      <div role="alert" className="resume-load-error" style={{ padding: 40, color: '#dc2626', fontFamily: 'system-ui' }}>
        <h2 style={{ fontSize: 16, marginBottom: 8 }}>加载失败</h2>
        <p>{error}</p>
      </div>
    )
  }
  if (!resume) {
    return (
      <div style={{ padding: 40, color: '#71717a', fontFamily: 'system-ui' }}>
        正在加载简历…
      </div>
    )
  }

  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: PRINT_CSS }} />
      <div className="resume-export">
        <ResumePreview resume={resume} scale={1} />
      </div>
    </>
  )
}