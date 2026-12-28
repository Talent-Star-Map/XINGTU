import { useState, useCallback, useEffect, lazy, Suspense } from 'react'
import { Routes, Route, Navigate, useNavigate } from 'react-router-dom'
import RoleSelect from './pages/RoleSelect'
import Login from './pages/Login'
import XiaoguiPet from './components/companion/XiaoguiPet'

// 三个 Shell + 简历打印按需加载：登录/角色选择页不再下载图谱(Three.js)、
// 简历编辑器等重库，首屏体积大幅下降（2.3MB → 数百 KB）
const JobseekerShell = lazy(() => import('./components/JobseekerShell'))
const EnterpriseShell = lazy(() => import('./components/EnterpriseShell'))
const AdminShell = lazy(() => import('./components/AdminShell'))
const ResumePrint = lazy(() => import('./pages/ResumePrint'))
const SharedResume = lazy(() => import('./pages/SharedResume'))
const ResumeAttachmentReader = lazy(() => import('./pages/jobseeker/ResumeAttachmentReader'))
const CompanionRoom = lazy(() => import('./pages/CompanionRoom'))

type Role = 'jobseeker' | 'enterprise' | 'admin'

function readSession(): { token: string; role: Role } | null {
  const token = localStorage.getItem('xingtu_token')
  const role = localStorage.getItem('xingtu_role')
  return token && (role === 'jobseeker' || role === 'enterprise' || role === 'admin') ? { token, role } : null
}

export default function App() {
  const [user, setUser] = useState(readSession)
  const navigate = useNavigate()

  // 同一浏览器共享登录态。切换账号时卸载前一个人的工作区，保留公开分享和打印页。
  useEffect(() => {
    const sync = () => {
      const next = readSession()
      if (user?.token === next?.token && user?.role === next?.role) return
      if (user && (location.pathname === '/resume-reader' || location.hash.startsWith('#/resume-center?'))) {
        navigate('/', { replace: true })
      }
      setUser(next)
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === 'xingtu_token' || event.key === 'xingtu_role') sync()
    }
    const onRestore = (event: PageTransitionEvent) => { if (event.persisted) sync() }
    window.addEventListener('storage', onStorage)
    window.addEventListener('pageshow', onRestore)
    return () => {
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('pageshow', onRestore)
    }
  }, [user, navigate])

  const handleLogin = useCallback((role: Role) => {
    const token = localStorage.getItem('xingtu_token') || ''
    setUser({ token, role })
  }, [])

  const handleLogout = useCallback(() => {
    localStorage.removeItem('xingtu_token')
    localStorage.removeItem('xingtu_role')
    // 掉线后不要把上一个人的资料留在浏览器里：共享电脑上登录态已失效，
    // 但 xingtu_user 里的姓名/邮箱仍可读
    localStorage.removeItem('xingtu_user')
    setUser(null)
  }, [])

  // 任一受保护接口回 401（token 过期/失效）→ authFetch 广播事件，这里统一退回登录页
  useEffect(() => {
    window.addEventListener('xingtu:unauthorized', handleLogout)
    return () => window.removeEventListener('xingtu:unauthorized', handleLogout)
  }, [handleLogout])

  return (
    <div className="relative h-full w-full" style={{ background: 'var(--color-background)', color: 'var(--color-on-surface)' }}>
      <div className="star-field" />
      <div className="relative z-10 h-full w-full">
        <Suspense fallback={<div className="flex h-full items-center justify-center text-sm" style={{ color: 'var(--color-on-surface-variant)' }}>加载中...</div>}>
          {/* /print/:token — 公开路由,供 Playwright 渲染 PDF/HTML
              鉴权在服务端通过 print_token(单次消费、5 分钟过期)完成,详见
              backend/services/print_token.py + backend/routers/resume_center.py */}
          <Routes>
            <Route path="/companion" element={<CompanionRoom />} />
            <Route path="/print/:token" element={<ResumePrint />} />
            {/* /share/:token — 简历中心生成的公开分享链接，免登录查看 */}
            <Route path="/share/:token" element={<SharedResume />} />
            {!user ? (
              <>
                <Route element={<RoleSelect />}>
                  <Route path="/" element={null} />
                  <Route path="/login/:role" element={<Login onLogin={handleLogin} />} />
                </Route>
                <Route path="*" element={<Navigate to="/" />} />
              </>
            ) : user.role === 'jobseeker' ? (
              <>
                <Route path="/resume-reader" element={<ResumeAttachmentReader />} />
                <Route path="*" element={<JobseekerShell key={user.token} onLogout={handleLogout} />} />
              </>
            ) : user.role === 'admin' ? (
              <Route path="*" element={<AdminShell key={user.token} onLogout={handleLogout} />} />
            ) : (
              <Route path="*" element={<EnterpriseShell key={user.token} onLogout={handleLogout} />} />
            )}
          </Routes>
        </Suspense>
      </div>
      {!user && <XiaoguiPet />}
    </div>
  )
}
