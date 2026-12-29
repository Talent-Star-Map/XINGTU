import { useHiringList } from '../../lib/management'
import { LoadIssue } from '../../components/Management'
import { ArrowRight, Loader2, Briefcase, Users, TrendingUp, MessageSquare, BarChart3, Rocket, Search } from 'lucide-react'
import { EPNav } from '../../lib/NavContext'

interface DashboardData {
  verification_required: boolean
  metrics: {
    active_jobs: number
    total_candidates: number
    high_match: number
    pending_count: number
  }
  recent_jobs: Array<{
    id: number
    title: string
    status: string
    candidates: number
    created_at: string
  }>
  match_distribution: {
    high: number
    mid: number
    low: number
  }
}

const STATUS_MAP: Record<string, { label: string, color: string, bg: string }> = {
  'active':  { label: '招聘中', color: 'var(--accent-green)', bg: 'var(--accent-green-dim)' },
  'draft':   { label: '草稿',   color: 'var(--accent-orange)', bg: 'var(--accent-orange-dim)' },
  'closed':  { label: '已关闭', color: 'var(--color-on-surface-variant)', bg: 'var(--color-surface-container-high)' },
}

const METRIC_COLORS = ['var(--accent-cyan)', 'var(--accent-purple)', 'var(--accent-green)', 'var(--accent-orange)']

export default function Dashboard() {
  const { setPage } = EPNav.use()
  const {data, loading, error, reload} = useHiringList<DashboardData>('dashboard')
  if (error) return <LoadIssue error={error} retry={reload}/>
  if (loading || !data) return <div role="status" className="max-w-6xl mx-auto px-6 py-8 h-full">
    <div className="flex items-center gap-2 text-sm text-[var(--color-on-surface-variant)]">
      <Loader2 size={16} className="animate-spin"/>正在读取工作台…
    </div>
  </div>

  const metrics = [
    { label: '在招职位', value: data.metrics.active_jobs, icon: Briefcase, action: () => setPage('jobs', {activeTab:'active'}) },
    { label: '匹配候选人', value: data.metrics.total_candidates, icon: Users, action: () => setPage('talent') },
    { label: '高匹配记录', value: data.metrics.high_match, icon: TrendingUp, action: () => setPage('talent', {activeTab:'high'}) },
    { label: '待沟通人数', value: data.metrics.pending_count, icon: MessageSquare, action: () => setPage('talent', {activeTab:'pending'}) },
  ]

  const distributions = [
    { label: '高匹配 (≥85)', val: data.match_distribution.high, color: 'var(--accent-green)' },
    { label: '中匹配 (60-84)', val: data.match_distribution.mid, color: 'var(--color-primary)' },
    { label: '低匹配 (<60)', val: data.match_distribution.low, color: 'var(--color-on-surface-variant)' },
  ]
  const totalDist = distributions.reduce((s, d) => s + d.val, 0)

  const shortcuts = [
    { label: '人才星', desc: '查看匹配的候选人', page: 'talent' as const, icon: Search, color: '#3b82f6' },
    { label: '岗位管理', desc: '发布与编辑岗位', page: 'jobs' as const, icon: Briefcase, color: '#8b5cf6' },
    { label: '岗位图谱', desc: '本企业岗位—技能关系', page: 'market' as const, icon: TrendingUp, color: '#10b981' },
    { label: '市场洞察', desc: '城市、薪资与技能结构', page: 'board' as const, icon: BarChart3, color: '#f97316' },
  ]

  return (
    <div className="max-w-6xl mx-auto px-6 py-8 space-y-6">
      {/* 头部渐变横幅 */}
      <section
        className="relative overflow-hidden rounded-2xl p-6" style={{ background: 'linear-gradient(135deg, var(--color-primary-fixed) 0%, var(--color-surface-container-lowest) 100%)' }}>
        <div className="absolute top-0 right-0 w-48 h-48 rounded-full blur-3xl opacity-20" style={{ background: 'var(--color-primary)' }} />
        <div className="absolute bottom-0 left-0 w-32 h-32 rounded-full blur-3xl opacity-10" style={{ background: 'var(--accent-purple)' }} />
        <div className="relative z-10">
          <div className="flex items-center gap-2 mb-2">
            <Rocket className="h-4 w-4" style={{ color: 'var(--color-primary)' }} />
            <span className="text-xs font-medium" style={{ color: 'var(--color-primary)' }}>企业工作台</span>
          </div>
          <h1 className="text-2xl font-extrabold" style={{ color: 'var(--color-on-surface)' }}>欢迎回来，<span className="gradient-text">HR</span></h1>
          {data.verification_required ? <button className="hire-btn link mt-2" onClick={() => setPage('company')}>
            完成企业核验，开启人才匹配 <ArrowRight size={15}/>
          </button> : <p className="text-sm mt-1" style={{color:'var(--color-on-surface-variant)'}}>
            {data.metrics.active_jobs ? '匹配基于在招岗位的技能要求，候选人数按人去重。' : '新建岗位并填写技能要求，即可开始匹配。'}
          </p>}
        </div>
      </section>

      {/* 核心指标卡片 */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {metrics.map((m, i) => {
          const Icon = m.icon
          const color = METRIC_COLORS[i]
          return (
            <button key={m.label}
              onClick={data.verification_required && i > 0 ? () => setPage('company') : m.action}
              className="xt-interactive text-left rounded-2xl border p-3 sm:p-5 shadow-sm"
              style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}>
              <div className="flex items-center justify-between mb-3">
                <span className="text-xs font-medium" style={{ color: 'var(--color-on-surface-variant)' }}>{m.label}</span>
                <div className="h-8 w-8 rounded-xl flex items-center justify-center" style={{ background: `color-mix(in srgb, ${color} 10%, transparent)` }}>
                  <Icon className="h-4 w-4" style={{ color }} />
                </div>
              </div>
              <p className={data.verification_required && i > 0 ? 'text-base' : 'text-2xl font-bold tabular-nums'} style={{ color }}>{data.verification_required && i > 0 ? '待核验' : m.value}</p>
            </button>
          )
        })}
      </div>

      {/* 快捷功能卡片 */}
      <div>
        <h2 className="text-sm font-bold mb-3" style={{ color: 'var(--color-on-surface)' }}>快捷功能</h2>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {shortcuts.map((item, i) => {
            const Icon = item.icon
            return (
              <button key={item.label}
                onClick={() => setPage(item.page)}
                className="xt-interactive rounded-2xl border p-3 sm:p-5 text-left shadow-sm"
                style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}>
                <div className="h-10 w-10 rounded-xl flex items-center justify-center mb-3" style={{ background: `${item.color}15` }}>
                  <Icon className="h-5 w-5" style={{ color: item.color }} />
                </div>
                <p className="text-sm font-bold" style={{ color: 'var(--color-on-surface)' }}>{item.label}</p>
                <p className="text-xs mt-1" style={{ color: 'var(--color-on-surface-variant)' }}>{item.desc}</p>
              </button>
            )
          })}
        </div>
      </div>

      {/* 双栏：近期岗位 + 匹配分布 */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-5">
        {/* 近期岗位 */}
        <div className="lg:col-span-3 min-w-0 rounded-2xl border p-3 sm:p-5 shadow-sm" style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}>
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-sm font-bold" style={{ color: 'var(--color-on-surface)' }}>近期岗位</h2>
            <button onClick={() => setPage('jobs')}
              className="flex min-h-8 items-center gap-1 text-xs font-medium hover:underline"
              style={{ color: 'var(--color-primary)' }}>
              全部岗位 <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
          {data.recent_jobs.length > 0 ? (
            <div className="space-y-2">
              {data.recent_jobs.map((job, i) => {
                const st = STATUS_MAP[job.status] || STATUS_MAP['active']
                return (
                  <button key={job.id}
                    onClick={() => setPage('jobs', { selectedJobId: job.id })}
                    className="xt-interactive w-full text-left flex items-center gap-2 justify-between p-3 rounded-xl"
                    style={{ background: 'var(--color-surface)' }}>
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="hidden sm:block text-xs tabular-nums w-8 text-center" style={{ color: 'var(--color-on-surface-variant)' }}>{String(i + 1).padStart(2, '0')}</span>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-medium truncate" style={{ color: 'var(--color-on-surface)' }}>{job.title}</span>
                          <span className="shrink-0 text-xs px-2 py-0.5 rounded-lg font-medium" style={{ background: st.bg, color: st.color }}>{st.label}</span>
                        </div>
                        <p className="text-[10px] mt-1" style={{ color: 'var(--color-on-surface-variant)' }}>{job.created_at}</p>
                      </div>
                    </div>
                    {job.status === 'active' && !data.verification_required && <div className="text-right shrink-0">
                      <p className="text-lg font-bold tabular-nums" style={{ color:'var(--color-primary)' }}>{job.candidates}</p>
                      <p className="text-xs" style={{color:'var(--color-on-surface-variant)'}}>候选人</p>
                    </div>}
                  </button>
                )
              })}
            </div>
          ) : (
            <p className="text-sm py-8 text-center" style={{ color: 'var(--color-on-surface-variant)' }}>暂无岗位</p>
          )}
        </div>

        {/* 匹配度分布 */}
        <div className="lg:col-span-2 min-w-0 rounded-2xl border p-3 sm:p-5 shadow-sm" style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}>
          <h2 className="text-sm font-bold mb-4" style={{ color: 'var(--color-on-surface)' }}>匹配度分布</h2>
          <div className="space-y-5">
            {!totalDist ? <p className="hire-sub">{data.verification_required ? '核验通过后可查看分布' : '暂时没有匹配记录'}</p> : distributions.map(item => (
              <div key={item.label}>
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>{item.label}</span>
                  <span className="text-xs font-bold tabular-nums" style={{ color: item.color }}>
                    {item.val}
                    <span className="font-normal ml-1" style={{ color: 'var(--color-on-surface-variant)' }}>
                      ({Math.round(item.val / totalDist * 100)}%)
                    </span>
                  </span>
                </div>
                <div className="h-2 rounded-full overflow-hidden" style={{ background: 'var(--color-surface-container-high)' }}>
                  <div className="xt-measure h-full rounded-full" style={{transform:`scaleX(${item.val / totalDist})`,background:item.color}}/>
                </div>
              </div>
            ))}
            {totalDist > 0 && <p className="text-sm pt-4 border-t" style={{borderColor:'var(--color-outline-variant)'}}>
              总计 {totalDist} 条人岗匹配记录
            </p>}
          </div>
        </div>
      </div>
    </div>
  )
}
