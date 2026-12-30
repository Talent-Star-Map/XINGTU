import PageBoundary from './PageBoundary'
import JSDashboard from '../pages/jobseeker/Dashboard'
import { useHeaderMenus } from './useHeaderMenus'
import { CareerProvider } from './companion/CareerProvider'
import XiaoguiPet from './companion/XiaoguiPet'
import BrandLogo from './BrandLogo'
import { useState, useRef, useEffect, useCallback, lazy, type ComponentType } from 'react'
import TransientPanel from './TransientPanel'
import { LayoutDashboard, Share2, Upload, LineChart, BookOpen, TrendingUp, LogOut, Menu, X, Sun, Moon, User, FileText, Activity, BrainCircuit } from 'lucide-react'
import { useTheme } from './ThemeProvider'
import { JSNav, type JSPage, type JSNavParams } from '../lib/NavContext'
import { LearningProvider } from '../lib/LearningContext'
import MessageBell from './MessageBell'

const PAGE_KEYS: JSPage[] = [
  'dashboard', 'skill-graph', 'resume', 'resume-center', 'match', 'job-detail',
  'diagnosis', 'learning', 'trend', 'profile-home', 'my-skill-graph', 'quality', 'messages', 'ai-chat', 'interview',
]

const isPage = (v: string): v is JSPage => (PAGE_KEYS as string[]).includes(v)

const readHash = (): JSPage => {
  const h = window.location.hash.replace(/^#\/?/, '').split('?')[0]
  return isPage(h) ? h : 'dashboard'
}

const navItems: { key: JSPage; icon: any; label: string }[] = [
  { key: 'dashboard', icon: LayoutDashboard, label: '工作台' },
  { key: 'skill-graph', icon: Share2, label: '岗位图谱' },
  { key: 'ai-chat', icon: BrainCircuit, label: '智能助手' },
  { key: 'match', icon: LineChart, label: '匹配' },
  { key: 'learning', icon: BookOpen, label: '学习' },
  { key: 'trend', icon: TrendingUp, label: '趋势' },
  { key: 'resume-center', icon: FileText, label: '简历中心' },
  // 消息已挪到导航栏右侧的铃铛(不再占一个 nav tab),质检已移至管理员端
]

// 页面按需加载：进入哪个页面才下载哪个页面的代码，
// 避免首屏一次性加载图谱(Three.js)/简历编辑器等重库
const JSJobGraphPage = lazy(() => import('../pages/jobseeker/JobGraphPage'))
const JSAIChatPage = lazy(() => import('../pages/jobseeker/AIChatPage'))
const JSInterview = lazy(() => import('../pages/jobseeker/Interview'))
const JSResume = lazy(() => import('../pages/jobseeker/Resume'))
const JSResumeCenter = lazy(() => import('../pages/jobseeker/ResumeCenter'))
const JSMatch = lazy(() => import('../pages/jobseeker/JobMatch'))
const JSDiagnosis = lazy(() => import('../pages/jobseeker/Diagnosis'))
const JSJobDetail = lazy(() => import('../pages/jobseeker/JobDetail'))
const JSLearning = lazy(() => import('../pages/jobseeker/LearningPath'))
const JSTrend = lazy(() => import('../pages/jobseeker/Trend'))
const JSProfileHome = lazy(() => import('../pages/jobseeker/ProfileHome'))
const JSMySkillGraph = lazy(() => import('../pages/jobseeker/MySkillGraph'))
const JSMessages = lazy(() => import('../pages/jobseeker/Messages'))
const QualityDashboard = lazy(() => import('../pages/enterprise/QualityDashboard'))

const pages: Record<JSPage, ComponentType> = {
  dashboard: JSDashboard,
  'skill-graph': JSJobGraphPage,
  'ai-chat': JSAIChatPage,
  interview: JSInterview,
  resume: JSResume,
  'resume-center': JSResumeCenter,
  match: JSMatch,
  'job-detail': JSJobDetail,
  diagnosis: JSDiagnosis,
  learning: JSLearning,
  trend: JSTrend,
  'profile-home': JSProfileHome,
  'my-skill-graph': JSMySkillGraph,
  quality: QualityDashboard,
  messages: JSMessages,
}

interface Props { onLogout: () => void }

const profileItems: { key: JSPage; icon: any; label: string }[] = [
  { key: 'profile-home', icon: User, label: '个人主页' },
  { key: 'resume', icon: Upload, label: '简历附件' },
  { key: 'my-skill-graph', icon: Activity, label: '我的能力图谱' },
]

const menuItemStyle = { color: 'var(--color-on-surface-variant)' }

export default function JobseekerShell({ onLogout }: Props) {
  // 页面状态与 URL hash 同步：刷新不回到首页，浏览器前进/后退可用
  const [page, setPageState] = useState<JSPage>(readHash)
  const [params, setParams] = useState<JSNavParams>({})
  // The shell remounts on sign-in, including when another tab renews the same account.
  const [workspaceId] = useState(() => crypto.getRandomValues(new Uint32Array(4)).join('-'))
  const beforeLeave = useRef<(() => Promise<boolean>) | null>(null)
  const navigation = useRef(0)
  const {mobileMenu, setMobileMenu, profileOpen, setProfileOpen} = useHeaderMenus()
  const { theme, toggle } = useTheme()

  const updateParams = useCallback((next: JSNavParams) => {
    setParams(current => ({ ...current, ...next }))
  }, [])

  const setPage = useCallback(async (p: JSPage, next?: JSNavParams) => {
    const attempt = ++navigation.current
    if (p !== readHash() && beforeLeave.current && !(await beforeLeave.current())) return
    if (attempt !== navigation.current) return
    if (p === 'interview') {
      updateParams({ interviewRole:next?.interviewRole, interviewContext:next?.interviewContext })
    } else if (next) updateParams(next)
    setPageState(p)
    setMobileMenu(false)
    const from = readHash()
    if (from !== p) {
      window.location.hash = p === 'resume-center' && next?.resumeTarget ? '#/resume-center?compose=selected' : `#/${p}`
      if (from === 'diagnosis' && p === 'job-detail') {
        history.replaceState({ ...history.state, xtReturnToDiagnosis: true }, '')
      }
    }
  }, [updateParams])

  useEffect(() => {
    setParams(prev => {
      const clearMatch = page !== 'match' && prev.matchMode
      const clearInterview = page !== 'interview' && (prev.interviewRole || prev.interviewContext)
      const clearTarget = page !== 'resume-center' && prev.resumeTarget
      if (!clearMatch && !clearInterview && !clearTarget) return prev
      return { ...prev, ...(clearMatch && {matchMode:undefined}), ...(clearTarget && {resumeTarget:undefined}),
        ...(clearInterview && {interviewRole:undefined, interviewContext:undefined}) }
    })
  }, [page])

  useEffect(() => {
    // On a cancelled Back, keep the original job entry and its opaque visit handle intact.
    const entries = (window as Window & {navigation?: {currentEntry?: {index: number; key: string}}}).navigation
    const here = () => {
      const entry = entries?.currentEntry
      return entry && { key: entry.key, index: entry.index }
    }
    let accepted = here()
    let restoring = ''
    let leaving = ''
    const onHashChange = async (event: HashChangeEvent) => {
      if (restoring && restoring === entries?.currentEntry?.key) {
        restoring = ''
        event.stopImmediatePropagation() // ResumeCenter must not reopen the link over an unsaved edit.
        return
      }
      restoring = ''
      const attempt = ++navigation.current
      leaving ||= event.oldURL
      if (beforeLeave.current && !(await beforeLeave.current())) {
        if (attempt !== navigation.current) return
        const current = entries?.currentEntry
        if (accepted && current && accepted.index >= 0 && current.index >= 0 && accepted.index !== current.index) {
          restoring = accepted.key
          history.go(accepted.index - current.index)
        } else if (history.state?.xtMatchVisit) {
          history.pushState(null, '', leaving)
        } else history.replaceState(null, '', leaving)
        leaving = ''
        return
      }
      if (attempt === navigation.current) {
        accepted = here()
        leaving = ''
        setMobileMenu(false)
        setProfileOpen(false)
        setPageState(readHash())
      }
    }
    window.addEventListener('hashchange', onHashChange, true)
    return () => window.removeEventListener('hashchange', onHashChange, true)
  }, [])

  // 兜底：未知 key 不再白屏，退回工作台
  const PageComp = pages[page] || JSDashboard
  const userStr = localStorage.getItem('xingtu_user')
  const userData = userStr ? JSON.parse(userStr) : null
  const avatarText = (() => {
    const account = userData?.email || userData?.phone || ''
    const name = userData?.username || userData?.real_name || ''
    return (name[0] || account[0] || '?').toUpperCase()
  })()

  return (
    <CareerProvider>
    <div className="xt-shell xt-jobseeker flex flex-col h-full w-full">
      <header className="shrink-0 border-b z-50" style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface)' }}>
        <div className="flex items-center justify-between pl-5 pr-6 h-16 max-w-[1440px] mx-auto">
          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2.5 pl-1">
              <BrandLogo />
              <span className="brand-role-badge text-xs px-3 py-0.5 rounded ml-1.5 font-semibold" style={{ background: 'var(--color-primary-fixed)', color: 'var(--color-primary)' }}>求职者</span>
            </div>
            <nav className="xt-tabs hidden xl:flex items-center gap-1">
              {navItems.map(item => {
                const active = page === item.key
                return (
                  <button key={item.key} aria-current={active ? 'page' : undefined} onClick={() => setPage(item.key)}
                    className="relative px-2 py-2 rounded-lg transition-all flex items-center gap-2"
                    style={{ color: active ? 'var(--color-primary)' : 'var(--color-on-surface-variant)' }}>
                    <item.icon className="h-5 w-5 relative z-10" />
                    <span className="relative z-10 text-sm font-semibold">{item.label}</span>
                  </button>
                )
              })}
            </nav>
          </div>
          <div className="flex items-center gap-4">
            {/* 消息铃铛:左侧,主题切换左边;含未读红点,点开可拖拽改尺寸的小弹窗 */}
            <XiaoguiPet workspace={`jobseeker/${page}`} />
            <MessageBell />
            <button onClick={toggle} className="p-2.5 rounded-lg" style={{ color: 'var(--color-on-surface-variant)' }} aria-label="切换主题" aria-pressed={theme === 'dark'} title={theme === 'dark' ? '切换到浅色' : '切换到深色'}>
              {theme === 'dark' ? <Sun className="xt-check-icon h-5 w-5" /> : <Moon className="xt-check-icon h-5 w-5" />}
            </button>
            <div className="relative" data-header-menu="account">
              <button data-header-menu="account" onClick={() => setProfileOpen(!profileOpen)} aria-expanded={profileOpen} aria-label="我的"
                className="flex items-center gap-2.5 px-3.5 py-2 rounded-lg transition-all"
                style={{ background: profileOpen ? 'var(--color-surface-container)' : 'transparent' }}>
                <div className="flex h-8 w-8 items-center justify-center rounded-full text-xs font-bold" style={{ background: 'var(--color-primary-fixed)', color: 'var(--color-primary)' }}>{avatarText}</div>
                <span className="text-sm font-semibold hidden md:block" style={{ color: 'var(--color-on-surface)' }}>我的</span>
              </button>
              <TransientPanel open={profileOpen}
                className="absolute right-0 top-full mt-2 w-48 rounded-xl border py-1.5 shadow-lg z-50"
                style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}
              >
                {profileItems.map(item => (
                  <button key={item.key} onClick={() => { setPage(item.key); setProfileOpen(false) }}
                    className="flex w-full items-center gap-3 px-4 py-2.5 text-sm transition-colors"
                    style={menuItemStyle}
                    onMouseEnter={e => { e.currentTarget.style.background = 'var(--color-surface-container-low)'; e.currentTarget.style.color = 'var(--color-on-surface)' }}
                    onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = 'var(--color-on-surface-variant)' }}
                  >
                    <item.icon className="h-4 w-4" /> {item.label}
                  </button>
                ))}
                <div className="my-1 border-t" style={{ borderColor: 'var(--color-outline-variant)' }} />
                <button onClick={async () => {
                  if (!beforeLeave.current || await beforeLeave.current()) onLogout()
                  else setProfileOpen(false)
                }}
                  className="flex w-full items-center gap-3 px-4 py-2.5 text-sm transition-colors"
                  style={menuItemStyle}
                  onMouseEnter={e => { e.currentTarget.style.color = 'var(--accent-red)' }}
                  onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = 'var(--color-on-surface-variant)' }}
                >
                  <LogOut className="h-4 w-4" /> 退出登录
                </button>
              </TransientPanel>
            </div>
            <button data-header-menu="navigation" className="xl:hidden p-2" onClick={() => setMobileMenu(!mobileMenu)}
              style={{ color: 'var(--color-on-surface-variant)' }} aria-label="菜单" aria-expanded={mobileMenu}>
              {mobileMenu ? <X className="xt-check-icon h-5 w-5" /> : <Menu className="xt-check-icon h-5 w-5" />}
            </button>
          </div>
        </div>

        <TransientPanel as="nav" open={mobileMenu} data-header-menu="navigation" aria-label="移动导航" className="xt-mobile-menu xl:hidden border-t px-4 py-2 flex flex-col"
          style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface)' }}>
          {navItems.map(item => {
            const active = page === item.key
            return (
              <button key={item.key} aria-current={active ? 'page' : undefined} onClick={() => setPage(item.key)}
                className="flex items-center gap-3 px-2 py-2.5 text-sm font-medium rounded-lg"
                style={{ color: active ? 'var(--color-primary)' : 'var(--color-on-surface-variant)', background: active ? 'var(--color-primary-fixed)' : 'transparent' }}>
                <item.icon className="h-4 w-4" /> {item.label}
              </button>
            )
          })}
        </TransientPanel>
      </header>
      <main className="flex-1 overflow-y-auto min-h-0">
        <div className="max-w-[1440px] mx-auto h-full">
          <LearningProvider refreshKey={page}>
            <JSNav.Provider value={{ setPage, page, params, updateParams, beforeLeave, workspaceId }}>
              <PageBoundary workspace key={page}>
                <div className="xt-screen h-full"><PageComp /></div>
              </PageBoundary>
            </JSNav.Provider>
          </LearningProvider>
        </div>
      </main>
    </div>
    </CareerProvider>
  )
}
