import { useEffect, useState } from 'react'
import { ArrowLeft, RefreshCw, Loader2, Users, Building2, Briefcase, Database, FileText, Target, Eye, Activity } from 'lucide-react'
import { useList } from '../../lib/management'
import { DataGroup, TrendChart, RankBars, type Growth } from '../../components/admin/AdminCharts'
import { templateName } from '../../lib/resumeTemplateNames'
import './AdminDataBoard.css'

const STATUS_TEXT: Record<string, string> = {
  pending: '待处理',
  communicating: '沟通中',
  accepted: '已接受匹配',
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
  const growth = useList<Growth>('admin/analytics/trend?days='+days)
  const postings = useList<JobsProfile>('admin/analytics/jobs?top=10')
  const versions = useList<ResumesData>('admin/analytics/resumes')
  const journeys = useList<FunnelData>('admin/analytics/funnel')
  const overview = summary.data, jobs = postings.data, resumes = versions.data, funnel = journeys.data
  const groups = [summary, growth, postings, versions, journeys]
  const loading = groups.some(item => item.loading)
  const load = () => groups.forEach(item => item.reload())
  const trend = growth.data?.days === days ? growth.data : undefined
  useEffect(()=>{ if (summary.data) setUpdatedAt(new Date()) },[summary.data])

  const kpis = overview ? [
    { label: '求职者', value: overview.jobseekers.total, sub: `近 30 天 +${overview.jobseekers.month}`, icon: Users, color: '#3b82f6' },
    { label: '入驻企业', value: overview.enterprises.total, sub: `已认证 ${overview.enterprises.verified}`, icon: Building2, color: '#8b5cf6' },
    { label: '企业岗位', value: overview.jobs.enterprise_total, sub: `在招 ${overview.jobs.enterprise_active}`, icon: Briefcase, color: '#10b981' },
    { label: '采集岗位', value: overview.jobs.crawled, sub: `另有 ${overview.jobs.articles} 篇资讯`, icon: Database, color: '#0ea5e9' },
    { label: '在线简历', value: overview.resumes.total, sub: `近 30 天 +${overview.resumes.month}`, icon: FileText, color: '#f59e0b' },
    { label: '岗位诊断', value: overview.diagnosis.total, sub: `近 7 天 ${overview.diagnosis.week} 次`, icon: Activity, color: '#06b6d4' },
    { label: '匹配记录', value: overview.matches.total, sub: `今日 +${overview.matches.today}`, icon: Target, color: '#ef4444' },
    { label: '分享访问', value: overview.resumes.share_visits, sub: `${overview.resumes.shares} 个分享链接`, icon: Eye, color: '#64748b' },
  ] : []

  const statusData = (funnel?.status || []).map(s => ({
    name: STATUS_TEXT[s.name] || s.name,
    value: s.value,
  }))

  const breakdowns = [
    ['城市分布', jobs?.city, 10], ['技能需求', jobs?.skills, 12], ['领域分布', jobs?.field, 10],
    ['学历要求', jobs?.education, 8], ['经验要求', jobs?.experience, 8], ['数据来源', jobs?.source, 8],
  ] as const
  const listed = breakdowns.filter(([,rows]) => rows?.length)
  const missing = breakdowns.filter(([,rows]) => !rows?.length).map(([label]) => label)
  return (
    <div className="hire-page ops-board">
      <header className="hire-top">
        <div className="flex items-center gap-2">
          {onNav && <button aria-label="返回工作台" onClick={() => onNav('dashboard')} className="hire-btn"><ArrowLeft size={19}/></button>}
          <h1>平台数据大屏</h1>
        </div>
        <button onClick={load} disabled={loading} className="hire-btn link">
          {loading ? <Loader2 size={16} className="animate-spin"/> : <RefreshCw size={16}/>}
          刷新
        </button>
      </header>

      <DataGroup name="平台概览" state={summary} available={!!overview} className="ops-summary"
        note={`学习资源共 ${overview?.resources.total.toLocaleString() ?? '—'} 条。岗位诊断计入重复操作，消息包括企业岗位与外部岗位咨询。`}
        actions={updatedAt && <span className="hire-sub">北京时间 {updatedAt.toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai'})} 更新</span>}>
        <dl className="hire-list ops-numbers">
          {kpis.map(({label,icon: Icon,color,value,sub}) => <div key={label}>
            <dt>{label}<Icon size={15} color={color} aria-hidden="true"/></dt>
            <dd><strong key={value} className="xt-stat">{value.toLocaleString()}</strong><small>{sub}</small></dd>
          </div>)}
        </dl>
      </DataGroup>

      <div className="ops-grid">
        <DataGroup name="每日新增" state={growth} available={!!trend} className="hire-list ops-wide"
          detail="按北京时间统计。每行按各自峰值绘制，拖动竖线可查看同一天的数据。"
          actions={<div className="hire-tabs" role="group" aria-label="新增统计周期">
            {[30,90].map(day => <button key={day} aria-pressed={days === day} onClick={() => setDays(day)}>近 {day} 天</button>)}
          </div>}>
          {trend && <TrendChart key={days} data={trend}/>}
        </DataGroup>
        <DataGroup name="匹配与使用情况" state={journeys} available={!!funnel} className="hire-list">
          {funnel && <>
            <h3>匹配记录状态</h3>
            <RankBars data={statusData} of={statusData.reduce((count, row) => count + row.value, 0)}/>
            <h3>各项功能覆盖人数</h3>
            <p className="hire-sub">共 {funnel.base.toLocaleString()} 个求职者账号，各项独立去重。</p>
            <RankBars data={funnel.steps.map(s => ({ name: s.label, value: s.value }))} of={funnel.base} unit="人"/>
          </>}
        </DataGroup>
      </div>

      <DataGroup name="采集岗位分布" state={postings} available={!!jobs}
        detail={jobs && `共 ${jobs.total.toLocaleString()} 条岗位记录，同一岗位的多条记录分别统计。同一条记录内相同技能只计一次。标签占比以全部记录为基数。`}>
        {jobs && <>
          {!!missing.length && <p className="hire-sub">{missing.join('、')}暂无可用标签。</p>}
          <div className="ops-grid ops-distribution" data-count={listed.length + 1}>
            {listed.map(([title, rows, max]) => <article className="hire-list" key={title}>
              <h3>{title}<small>前 {max} 项</small></h3>
              <RankBars data={rows?.slice(0, max) ?? []} of={jobs.total}/>
            </article>)}
            <article className="hire-list ops-pay">
              <h3>薪资区间<small>{jobs.salary_sample.toLocaleString()} 条可比记录</small></h3>
              <RankBars data={jobs.salary} empty="暂无可比薪资"/>
              <p className="hire-sub">按薪资上下限的中点分组，边界值归入较高一档。缺少上限或下限、下限低于 1,000 元或区间倒置的记录不计入。</p>
            </article>
          </div>
        </>}
      </DataGroup>

      <DataGroup name="简历使用情况" state={versions} available={!!resumes}
        detail={resumes && `共 ${resumes.total.toLocaleString()} 份简历，近 30 天新增 ${resumes.month_new.toLocaleString()} 份。`}>
        {resumes && <div className="ops-grid">
          <article className="hire-list">
            <h3>模板使用排行<small>前 8 项</small></h3>
            <RankBars unit="份" of={resumes.total} data={resumes.templates.map(t => ({ name: templateName(t.key || t.name), value: t.value }))}/>
          </article>
          <article className="hire-list">
            <h3>区块填写率</h3>
            <RankBars unit="份" of={resumes.total} data={resumes.sections.map(s => ({name:s.label, value:s.value}))}/>
            <p className="hire-sub">同一份简历只统计一次已填写且可见的同类内容。</p>
          </article>
          <article className="hire-list">
            <h3>分享访问<small>前 5 个链接</small></h3>
            <RankBars unit="次" data={resumes.shares.top.map(s => ({name:s.title, value:s.value}))} empty="还没有人访问分享链接"/>
            <p className="hire-sub">{resumes.shares.links.toLocaleString()} 个链接共获得 {resumes.shares.visits.toLocaleString()} 次访问。</p>
          </article>
        </div>}
      </DataGroup>

      <p className="hire-sub">采集岗位分布最多延迟 30 秒，企业自行发布的岗位另行统计。</p>
    </div>
  )
}
