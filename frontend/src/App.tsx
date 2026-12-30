import { useState, useCallback, useEffect, useMemo, lazy } from 'react'
import { keepInputInView } from './lib/inputViewport'
import { MessageDrafts, type Draft } from './lib/MessageDrafts'
import PageBoundary from './components/PageBoundary'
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
  try {
    const token = localStorage.getItem('xingtu_token')
    const role = localStorage.getItem('xingtu_role')
    if (!token || (role !== 'jobseeker' && role !== 'enterprise' && role !== 'admin')) return null
    const user = JSON.parse(localStorage.getItem('xingtu_user') || 'null')
    if (!user?.id || (user.role && user.role !== role) || (user.token && user.token !== token)) return null
    return { token, role }
  } catch {
    // Public links and sign-in help are available without persistent storage.
    return null
  }
}

export default function App() {
  const [user, setUser] = useState(readSession)
  useEffect(keepInputInView, [])
  const navigate = useNavigate()
  const drafts = useMemo(() => new Map<string, Draft>(), [user])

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
      if (event.key === null || ['xingtu_user', 'xingtu_role', 'xingtu_token'].includes(event.key)) sync()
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
    if (role === 'enterprise') navigate('/', {replace: true})
  }, [navigate])

  const handleLogout = useCallback(() => {
    try {
      localStorage.removeItem('xingtu_token')
      localStorage.removeItem('xingtu_role')
      localStorage.removeItem('xingtu_user')
    } catch { /* Storage may have been disabled since sign-in. */ }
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
        <MessageDrafts.Provider value={drafts}>
          <PageBoundary key={user?.role ?? 'guest'}>
            {/* 排版页只在浏览器本地接收已授权的导出快照。 */}
            <Routes>
              <Route path="/companion" element={<><CompanionRoom />{!user && <XiaoguiPet />}</>} />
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
                  <Route path="/resume-reader" element={<ResumeAttachmentReader key={user.token} />} />
                  <Route path="*" element={<JobseekerShell key={user.token} onLogout={handleLogout} />} />
                </>
              ) : user.role === 'admin' ? (
                <Route path="*" element={<AdminShell key={user.token} onLogout={handleLogout} />} />
              ) : (
                <Route path="*" element={<EnterpriseShell key={user.token} onLogout={handleLogout} />} />
              )}
            </Routes>
          </PageBoundary>
        </MessageDrafts.Provider>
      </div>
    </div>
  )
}
