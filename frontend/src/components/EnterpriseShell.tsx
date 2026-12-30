import { useUnreadBadge } from './useUnreadBadge'
import EPDashboard from '../pages/enterprise/Dashboard'
import PageBoundary from './PageBoundary'
import { useHeaderMenus } from './useHeaderMenus'
import XiaoguiPet from './companion/XiaoguiPet'
import BrandLogo from './BrandLogo'
import { useEffect, lazy, type ComponentType } from 'react'
import TransientPanel from './TransientPanel'
import { LayoutDashboard, Briefcase, Users, TrendingUp, LogOut, Sun, Moon, User, Menu, X, MessageSquare, BarChart3 } from 'lucide-react'
import { useTheme } from './ThemeProvider'
import { EPNav, type EPPage } from '../lib/NavContext'
import { useEnterpriseNavigation } from '../lib/useEnterpriseNavigation'
import './enterprise/ent-theme.css'

// 企业端导航项
type Page = EPPage

const navItems: { key: Page; icon: any; label: string }[] = [
  { key: 'dashboard', icon: LayoutDashboard, label: '工作台' },
  { key: 'board', icon: BarChart3, label: '市场洞察' },
  { key: 'jobs', icon: Briefcase, label: '岗位管理' },
  { key: 'talent', icon: Users, label: '人才星' },
  { key: 'messages', icon: MessageSquare, label: '消息' },
  { key: 'market', icon: TrendingUp, label: '岗位图谱' },
]

// 页面按需加载，避免首屏一次性加载全部业务代码
const EPBoard = lazy(() => import('../pages/enterprise/MarketBoard'))
const EPJobs = lazy(() => import('../pages/enterprise/JobManage'))
const EPTalent = lazy(() => import('../pages/enterprise/TalentSearch'))
const EPMessages = lazy(() => import('../pages/enterprise/Conversations'))
const EPMarket = lazy(() => import('../pages/enterprise/MarketInsight'))
const EPCompany = lazy(() => import('../pages/enterprise/CompanyProfile'))

const pages: Record<Page, ComponentType> = {
  dashboard: EPDashboard, board: EPBoard, jobs: EPJobs, talent: EPTalent, messages: EPMessages,
  market: EPMarket, company: EPCompany,
}

interface Props { onLogout: () => void }

export default function EnterpriseShell({ onLogout }: Props) {
  const {main, ...navigation} = useEnterpriseNavigation()
  const {page, setPage, beforeLeave} = navigation
  const {mobileMenu, setMobileMenu, profileOpen, setProfileOpen} = useHeaderMenus()
  // 未读消息数
  const unreadCount = useUnreadBadge('enterprise')
  const { theme, toggle } = useTheme()

  useEffect(() => {
    setMobileMenu(false)
    setProfileOpen(false)
  }, [page])

  const PageComp = pages[page]

  return (
    <div className="xt-shell xt-enterprise ent-theme flex flex-col h-full w-full" style={{ background: 'var(--color-background)' }}>
      {/* ── 顶部导航 ── */}
      <header className="shrink-0 border-b z-50" style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface)' }}>
        <div className="flex items-center justify-between h-20 px-6 xl:px-14 mx-auto">
          <div className="flex items-center gap-5 xl:gap-10">
            <div className="flex items-center gap-2.5 pl-1">
              <BrandLogo />
              <span className="brand-role-badge text-xs px-3 py-0.5 rounded ml-1.5 font-semibold" style={{ background: 'var(--color-primary-fixed)', color: 'var(--color-primary)' }}>企业版</span>
            </div>
            <nav className="xt-tabs hidden xl:flex items-center gap-0.5 xl:gap-1.5">
              {navItems.map(item => {
                const active = page === item.key
                return (
                  <button key={item.key} aria-current={active ? 'page' : undefined} onClick={() => setPage(item.key)}
                    className="relative px-2.5 xl:px-4 py-2.5 rounded-md transition-colors flex items-center gap-2 whitespace-nowrap"
                    style={{ color: active ? 'var(--color-on-surface)' : 'var(--color-on-surface-variant)' }}
                  >
                    <item.icon className="h-5 w-5 relative z-10 shrink-0" />
                    <span className="relative z-10 text-[13px] xl:text-[15px] font-medium whitespace-nowrap">{item.label}</span>
                    {/* 消息未读徽标 */}
                    {item.key === 'messages' && unreadCount > 0 && (
                      <span className="relative z-10 inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full text-xs font-bold"
                        style={{ background: 'var(--accent-red-strong)', color: 'var(--color-on-error)' }}>
                        {unreadCount > 99 ? '99+' : unreadCount}
                      </span>
                    )}
                  </button>
                )
              })}
            </nav>
          </div>

          <div className="flex items-center gap-2">
            <XiaoguiPet workspace={`enterprise/${page}`} />
            <button onClick={toggle} aria-label="切换主题" aria-pressed={theme === 'dark'} title={theme === 'dark' ? '切换到浅色' : '切换到深色'} className="p-3 rounded-md transition-colors hover:bg-[var(--color-surface-container-high)]" style={{ color: 'var(--color-on-surface-variant)' }}>
              {theme === 'dark' ? <Sun className="xt-check-icon h-6 w-6" /> : <Moon className="xt-check-icon h-6 w-6" />}
            </button>
            <div className="relative" data-header-menu="account">
              <button data-header-menu="account"
                aria-expanded={profileOpen} aria-label="企业账号菜单" onClick={() => setProfileOpen(!profileOpen)}
                className="flex items-center gap-2 px-2 py-1 rounded-md transition-colors"
                style={{ background: profileOpen ? 'var(--color-surface-container-high)' : 'transparent' }}
              >
                <div className="w-10 h-10 rounded-full flex items-center justify-center text-base font-semibold"
                  style={{ background: 'var(--color-primary-fixed)', color: 'var(--color-primary)' }}>
                  企
                </div>
              </button>
              <TransientPanel open={profileOpen}
                className="absolute right-0 top-full mt-1.5 w-56 rounded-lg border py-2 z-50"
                style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}
              >
                <button
                  onClick={() => { setPage('company'); setProfileOpen(false) }}
                  className="flex w-full items-center gap-3 px-5 py-3 text-base transition-colors hover:bg-[var(--color-surface-container-high)]"
                  style={{ color: 'var(--color-on-surface)' }}
                >
                  <User className="h-5 w-5" /> 企业信息
                </button>
                <div className="my-1 border-t" style={{ borderColor: 'var(--color-outline-variant)' }} />
                <button
                  onClick={async () => { if (!beforeLeave.current || await beforeLeave.current()) onLogout() }}
                  className="flex w-full items-center gap-3 px-5 py-3 text-base transition-colors hover:bg-[var(--color-surface-container-high)]"
                  style={{ color: 'var(--color-on-surface)' }}
                >
                  <LogOut className="h-5 w-5" /> 退出登录
                </button>
              </TransientPanel>
            </div>
            <button data-header-menu="navigation" aria-label="菜单" aria-expanded={mobileMenu} className="xl:hidden p-2" onClick={() => setMobileMenu(!mobileMenu)} style={{ color: 'var(--color-on-surface-variant)' }}>
              {mobileMenu ? <X className="xt-check-icon h-6 w-6" /> : <Menu className="xt-check-icon h-6 w-6" />}
            </button>
          </div>
        </div>

        <TransientPanel as="nav" open={mobileMenu} data-header-menu="navigation" aria-label="企业移动导航" className="xt-mobile-menu xl:hidden border-t" style={{ borderColor: 'var(--color-outline-variant)' }}>
          <div className="px-4 py-2 flex flex-col gap-1">
            {navItems.map(item => {
              const active = page === item.key
              return (
                <button key={item.key} aria-current={active ? 'page' : undefined} onClick={() => { setPage(item.key); setMobileMenu(false) }}
                  className="flex items-center gap-2 px-4 py-2.5 rounded-md text-base font-medium"
                  style={{
                    background: active ? 'var(--color-surface-container-high)' : 'transparent',
                    color: active ? 'var(--color-on-surface)' : 'var(--color-on-surface-variant)'
                  }}
                >
                  <item.icon className="h-5 w-5" /> {item.label}
                  {item.key === 'messages' && unreadCount > 0 && (
                    <span className="inline-flex items-center justify-center min-w-[18px] h-4.5 px-1 rounded-full text-xs font-bold"
                      style={{ background: 'var(--accent-red-strong)', color: 'var(--color-on-error)' }}>
                      {unreadCount > 99 ? '99+' : unreadCount}
                    </span>
                  )}
                </button>
              )
            })}
          </div>
        </TransientPanel>
      </header>

      {/* ── 主内容区 ── */}
      <main key={page} ref={main} className="flex-1 overflow-y-auto">
        <EPNav.Provider value={navigation}>
          <PageBoundary workspace key={page}>
            <div className="xt-screen h-full"><PageComp /></div>
          </PageBoundary>
        </EPNav.Provider>
      </main>
    </div>
  )
}
