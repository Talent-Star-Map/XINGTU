/** 管理端「数据大屏」
 *
 * 答辩演示用：一屏看完平台规模、岗位画像、简历中心与用户行为。
 * 数据全部取自真实库（/api/admin/analytics/*），没有数据时显示空态，不造假。
 */
import { useEffect, useState } from 'react'
import { useList } from '../../lib/management'
import {
  ArrowLeft, RefreshCw, Loader2, Users, Building2, Briefcase, Database,
  FileText, Target, Eye, Activity,
} from 'lucide-react'
import {
  ChartCard, TrendChart, RankBars, ColumnChart, DonutChart, FunnelBars,
} from '../../components/admin/AdminCharts'
import { templateName } from '../../lib/resumeTemplateNames'


const SERIES = [
  { key: 'jobseeker', name: '求职者', color: '#3b82f6' },
  { key: 'enterprise', name: '企业', color: '#8b5cf6' },
  { key: 'job', name: '企业岗位', color: '#10b981' },
  { key: 'resume', name: '简历', color: '#f59e0b' },
]

const STATUS_TEXT: Record<string, string> = {
  pending: '待处理',
  communicating: '沟通中',
  accepted: '已录用',
  rejected: '不合适',
}

interface Overview {
  jobseekers: { total: number; today: number; week: number; month: number }
  enterprises: { total: number; verified: number; today: number; month: number }
  jobs: { enterprise_total: number; enterprise_active: number; crawled: number; articles: number; today: number; month: number }
  resumes: { total: number; today: number; month: number; shares: number; share_visits: number }
  matches: { total: number; by_status: Record<string, number>; today: number }
  diagnosis: { total: number; week: number }
  resources: { total: number }
}

interface JobsProfile {
  total: number
  salary_sample: number
  city: { name: string; value: number }[]
  field: { name: string; value: number }[]
  education: { name: string; value: number }[]
  experience: { name: string; value: number }[]
  source: { name: string; value: number }[]
  salary: { name: string; value: number }[]
  skills: { name: string; value: number }[]
}

interface ResumesData {
  total: number
  month_new: number
  ai_generated: number
  ai_ratio: number
  templates: { key: string; name: string; value: number; ratio: number }[]
  sections: { key: string; label: string; value: number; rate: number }[]
  shares: { links: number; visits: number; top: { title: string; value: number }[] }
}

interface FunnelData {
  base: number
  steps: { key: string; label: string; value: number; ratio: number; hint?: string }[]
  status: { name: string; value: number }[]
}

interface Props { onNav?: (p: 'dashboard') => void }

export default function AdminDataBoard({ onNav }: Props) {
  const [days, setDays] = useState(30)
  const [updatedAt,setUpdatedAt] = useState<Date>()
  const summary = useList<Overview>('admin/analytics/overview')
  const growth = useList<{items:Record<string,number|string>[];days:number}>('admin/analytics/trend?days='+days)
  const postings = useList<JobsProfile>('admin/analytics/jobs?top=10')
  const versions = useList<ResumesData>('admin/analytics/resumes')
  const journeys = useList<FunnelData>('admin/analytics/funnel')
  const overview = summary.data, jobs = postings.data, resumes = versions.data, funnel = journeys.data
  const loading = [summary,growth,postings,versions,journeys].some(item=>item.loading)
  const load = () => [summary,growth,postings,versions,journeys].forEach(item=>item.reload())
  const error = summary.error
  useEffect(()=>{ if (summary.data) setUpdatedAt(new Date()) },[summary.data])

  const kpis = overview ? [
    { label: '求职者', value: overview.jobseekers.total, sub: `近 30 天 +${overview.jobseekers.month}`, icon: Users, color: '#3b82f6' },
    { label: '入驻企业', value: overview.enterprises.total, sub: `已认证 ${overview.enterprises.verified}`, icon: Building2, color: '#8b5cf6' },
    { label: '企业岗位', value: overview.jobs.enterprise_total, sub: `在招 ${overview.jobs.enterprise_active}`, icon: Briefcase, color: '#10b981' },
    { label: '采集岗位', value: overview.jobs.crawled, sub: `${overview.jobs.articles} 篇资讯`, icon: Database, color: '#0ea5e9' },
    { label: '在线简历', value: overview.resumes.total, sub: `分享 ${overview.resumes.shares} 次`, icon: FileText, color: '#f59e0b' },
    { label: '岗位诊断', value: overview.diagnosis.total, sub: `近 7 天 ${overview.diagnosis.week} 次`, icon: Activity, color: '#06b6d4' },
    { label: '匹配记录', value: overview.matches.total, sub: `今日 +${overview.matches.today}`, icon: Target, color: '#ef4444' },
    { label: '分享访问', value: overview.resumes.share_visits, sub: `${overview.resources.total} 条学习资源`, icon: Eye, color: '#64748b' },
  ] : []

  const statusData = (funnel?.status || []).map(s => ({
    name: STATUS_TEXT[s.name] || s.name,
    value: s.value,
  }))

  return (
    <div className="h-full overflow-auto"
      style={{
        background: 'radial-gradient(1100px 420px at 12% -12%, rgba(16,185,129,0.10), transparent), var(--color-background)',
      }}>
      <div className="max-w-[1500px] mx-auto px-3 sm:px-6 py-6 space-y-4">
        {/* 头部 */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            {onNav && (
              <button aria-label="返回工作台" onClick={() => onNav('dashboard')}
                className="h-9 w-9 inline-flex items-center justify-center rounded-xl border"
                style={{ borderColor: 'var(--color-outline-variant)', color: 'var(--color-on-surface-variant)' }}
                title="返回工作台">
                <ArrowLeft className="h-4 w-4" />
              </button>
            )}
            <div>
              <h1 className="text-xl font-extrabold tracking-tight" style={{ color: 'var(--color-on-surface)' }}>
                平台数据大屏
              </h1>
              <p className="text-[11px] mt-0.5" style={{ color: 'var(--color-on-surface-variant)' }}>
                {updatedAt?`概览更新于 ${updatedAt.toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai'})}`:error?'概览未加载':'正在读取概览'} · 北京时间
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="flex items-center rounded-lg border overflow-hidden"
              style={{ borderColor: 'var(--color-outline-variant)' }}>
              {[30, 90].map(d => (
                <button key={d} aria-pressed={days===d} onClick={() => setDays(d)}
                  className="h-9 px-3 text-xs"
                  style={{
                    background: days === d ? 'var(--accent-green-dim)' : 'transparent',
                    color: days === d ? 'var(--accent-green)' : 'var(--color-on-surface-variant)',
                  }}>
                  近 {d} 天
                </button>
              ))}
            </div>
            <button onClick={load} disabled={loading}
              className="h-9 px-3 rounded-lg text-xs inline-flex items-center gap-1.5 border disabled:opacity-50"
              style={{ borderColor: 'var(--color-outline-variant)', color: 'var(--color-on-surface)' }}>
              {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
              刷新
            </button>
          </div>
        </div>

        {error && (
          <div className="rounded-xl border px-3 py-2 text-xs"
            style={{ borderColor: 'var(--accent-red)', background: 'var(--accent-red-dim)', color: 'var(--accent-red)' }}>
            {error}　<button onClick={load} className="underline">重试</button>
          </div>
        )}

        {/* KPI 条 */}
        <div aria-busy={summary.loading} className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-2.5">
          {!overview && Array.from({length:8},(_,i)=><div key={i} aria-hidden="true" className="h-[94px] rounded-xl" style={{background:'var(--color-surface-container)'}}/>)}
          {kpis.map(k => {
            const Icon = k.icon
            return (
              <div key={k.label} className="min-h-[94px] rounded-xl border p-3"
                style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}>
                <div className="flex items-center justify-between">
                  <span className="text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>{k.label}</span>
                  <Icon className="h-3.5 w-3.5" style={{ color: k.color }} />
                </div>
                <p className="text-xl font-bold tabular-nums mt-1" style={{ color: 'var(--color-on-surface)' }}>
                  {k.value.toLocaleString()}
                </p>
                <p className="text-[11px] truncate" style={{ color: 'var(--color-on-surface-variant)' }}>{k.sub}</p>
              </div>
            )
          })}
        </div>

        {/* 主图区 */}
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-3">
          <div className="xl:col-span-2">
            <ChartCard state={growth} title={`近 ${days} 天新增`} subtitle="求职者 / 企业 / 企业岗位 / 简历" height={230}>
              <TrendChart data={growth.data?.days===days?growth.data.items:[]} series={SERIES} />
            </ChartCard>
          </div>
          <ChartCard state={journeys} title="匹配记录状态" subtitle="企业端处理的进展" height={230}>
            {statusData.length ? <DonutChart data={statusData} /> : <FunnelBars steps={[]} />}
          </ChartCard>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          <ChartCard state={postings} title="城市分布 Top 10" subtitle={`采集岗位共 ${jobs?.total ?? '—'} 条`} height={230}>
            <RankBars data={(jobs?.city || []).slice(0, 10)} unit=" 个" />
          </ChartCard>
          <ChartCard state={postings} title="薪资区间" subtitle={jobs?`按薪资区间中点，${jobs.salary_sample} 条可比样本`:'按薪资区间中点'} height={230}>
            <ColumnChart data={jobs?.salary || []} />
          </ChartCard>
          <ChartCard state={postings} title="技能热度 Top 12" subtitle="岗位技能标签出现次数" height={230}>
            <RankBars data={(jobs?.skills || []).slice(0, 12)} color="#8b5cf6" unit=" 次" />
          </ChartCard>

          <ChartCard state={postings} title="学历要求" subtitle="采集岗位口径" height={200}>
            <DonutChart data={jobs?.education || []} />
          </ChartCard>
          <ChartCard state={postings} title="数据来源" subtitle="爬虫采集渠道" height={200}>
            <DonutChart data={jobs?.source || []} />
          </ChartCard>
          <ChartCard state={postings} title="经验要求" subtitle="采集岗位口径" height={200}>
            <DonutChart data={jobs?.experience || []} />
          </ChartCard>
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-3 gap-3">
          <ChartCard state={journeys} title="各项功能覆盖人数" subtitle={`共 ${funnel?.base??'—'} 个求职者账号，各项独立去重`} height={230}>
            <FunnelBars steps={funnel?.steps || []} />
          </ChartCard>
          <ChartCard state={versions} title="模板使用排行" subtitle={`共 ${resumes?.total ?? '—'} 份简历`} height={230}>
            <RankBars
              data={(resumes?.templates || []).map(t => ({ name: templateName(t.key || t.name), value: t.value }))}
              color="#10b981" unit=" 份" />
          </ChartCard>
          <ChartCard state={versions} title="区块填写率" subtitle="简历各模块的填充比例" height={230}>
            <div className="h-full flex flex-col justify-center gap-2">
              {(resumes?.sections || []).map(s => (
                <div key={s.key} className="flex items-center gap-2">
                  <span className="w-16 shrink-0 text-[11px]" style={{ color: 'var(--color-on-surface)' }}>{s.label}</span>
                  <div className="flex-1 h-2 rounded-full overflow-hidden" style={{ background: 'var(--color-surface-container-high)' }}>
                    <div className="h-full rounded-full" style={{ width: `${s.rate}%`, background: '#0ea5e9' }} />
                  </div>
                  <span className="w-9 text-right text-[10px] tabular-nums" style={{ color: 'var(--color-on-surface-variant)' }}>{s.rate}%</span>
                </div>
              ))}
            </div>
          </ChartCard>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <ChartCard state={postings} title="领域分布" subtitle="技术领域 Top 10" height={230}>
            <RankBars data={(jobs?.field || []).slice(0, 10)} color="#f59e0b" unit=" 个" />
          </ChartCard>
          <ChartCard state={versions} title="分享访问 Top 5" subtitle={`累计 ${resumes?.shares.visits ?? '—'} 次访问`} height={230}>
            {(resumes?.shares.top.length ?? 0) ? (
              <div className="h-full overflow-auto space-y-2">
                {resumes!.shares.top.map((s, i) => (
                  <div key={`${s.title}-${i}`} className="flex items-center gap-2">
                    <span className="w-4 text-[10px] tabular-nums" style={{ color: 'var(--color-on-surface-variant)' }}>{i + 1}</span>
                    <span className="flex-1 truncate text-[11px]" style={{ color: 'var(--color-on-surface)' }}>{s.title}</span>
                    <span className="text-[10px] tabular-nums" style={{ color: 'var(--color-on-surface-variant)' }}>{s.value} 次</span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="h-full flex items-center justify-center text-[11px]" style={{ color: 'var(--color-on-surface-variant)' }}>
                还没有人访问分享链接
              </p>
            )}
          </ChartCard>
        </div>

        <p className="text-[10px] leading-relaxed pt-1" style={{ color: 'var(--color-on-surface-variant)' }}>
          采集岗位与企业自行发布的岗位分别统计。岗位分布最多延迟 30 秒，薪资只计入上下限完整、单位可比较的记录。
          岗位诊断允许重复操作，覆盖人数按当前求职者账号去重。消息统计包含企业岗位和外部岗位咨询。
        </p>
      </div>
    </div>
  )
}
