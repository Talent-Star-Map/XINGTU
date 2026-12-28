import { useEffect, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import { PRINT_CSS } from '../components/resume/printCss'
import { ResumePreview } from '../components/resume/ResumePreview'

/**
 * 公开打印路由 — /print/:token
 *
 * Playwright 加载这个路由来渲染 PDF/HTML。
 * - 无登录壳(不渲染 RoleSelect/Login/Shell)
 * - A4 锁定 + 打印 CSS(覆盖 ResumePreview 的 shadow/scale)
 * - 调公开端点 GET /api/resume-center/print/{token} 拿简历数据
 *
 * 注意:token 是 print_token(单次消费、5 分钟过期),不是用户 JWT —
 * 这条路由无登录可用,服务端用 token 验证打印权限。
 */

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