import { BookOpen, Briefcase, Building2, Cpu, Database, FileText, RefreshCw, Target, Users } from 'lucide-react'
import DashboardInsights from '../../components/admin/DashboardInsights'
import { LoadIssue } from '../../components/Management'
import type { AdminPage } from '../../lib/adminNavigation'
import { useList } from '../../lib/management'

const metrics = [
  ['jobseeker_count','求职者', Users,'jobseekers'],
  ['enterprise_count','企业', Building2,'enterprises'],
  ['job_count','企业岗位', Briefcase,'jobs'],
  ['crawled_job_count','采集岗位', Database,'databoard'],
  ['resume_count','在线简历', FileText,'databoard'],
  ['match_count','匹配记录', Target,'databoard'],
] as const
const recentNames = {jobseekers:'求职者注册', enterprises:'企业注册', jobs:'新增企业岗位'}
type Home = Record<(typeof metrics)[number][0], number> & {
  pending_enterprises:number; reviews:number; resources:number; admin_count:number
  recent: {page:keyof typeof recentNames; at:string; label:string}[]
}
const formatDate = new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai', month:'2-digit', day:'2-digit',
  hour:'2-digit',minute:'2-digit',hour12:false})

export default function AdminDashboard({onNav}: {onNav:(page:AdminPage,queue?:boolean)=>void}) {
  const {data,loading,error,reload} = useList<Home>('admin/stats?home=true')
  return <div className="hire-page space-y-6" aria-busy={loading}>
    <header className="hire-top">
      <h1>管理员工作台</h1>
      <button className="hire-btn min-w-28" disabled={loading} onClick={reload}><RefreshCw size={16}/>{loading?'更新中…':'刷新'}</button>
    </header>
    {error && <LoadIssue error={(data?'显示上次结果。':'')+error} retry={reload}/>}
    <DashboardInsights onNav={onNav} loading={loading} pending={data?.pending_enterprises} reviews={data?.reviews}/>
    <section>
      <h2 className="mb-3 font-semibold">平台概览</h2>
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
        {metrics.map(([key,label,Icon,page])=>
          <button key={key} className="hire-list xt-interactive p-4 text-left min-w-0" onClick={()=>onNav(page)}>
            <span className="hire-sub flex items-center justify-between gap-1">{label}<Icon size={16}/></span>
            <strong className="mt-3 block tabular-nums text-xl sm:text-2xl">{data?.[key]?.toLocaleString()??'—'}</strong>
          </button>)}
      </div>
    </section>
    <div className="grid md:grid-cols-3 gap-6 items-start">
      <section className="md:col-span-2 min-w-0">
        <div className="hire-top mb-3"><h2>最近动态</h2><small>北京时间</small></div>
        <div className="hire-list">
          {data?.recent.map(({page,at,label},i)=><button key={page+at+i} className="hire-row xt-interactive !flex-row !items-center w-full text-left text-sm" onClick={()=>onNav(page)}>
            <span className="flex-1 min-w-0"><strong className="font-medium">{recentNames[page]}</strong>
              {label && <span className="hire-sub block truncate">{label}</span>}</span>
            <time className="text-xs tabular-nums shrink-0" dateTime={at}>{formatDate.format(new Date(at))}</time>
          </button>)}
          {!data?.recent.length && <p className="hire-empty">{loading?'正在读取动态…':error?'动态暂不可用':'暂无动态'}</p>}
        </div>
      </section>
      <section>
        <div className="hire-top mb-3"><h2>常用管理</h2></div>
        <div className="hire-list">
          <button className="hire-row xt-interactive !flex-row !items-center w-full text-sm" onClick={()=>onNav('resources')}>
            <span className="hire-actions"><BookOpen size={17}/>学习资源</span>{data && <small>{data.resources} 项</small>}
          </button>
          <button className="hire-row xt-interactive !flex-row !items-center w-full text-sm" onClick={()=>onNav('models')}>
            <span className="hire-actions"><Cpu size={17}/>模型配置</span><small>查看设置</small>
          </button>
          <p className="hire-row !flex-row !items-center text-sm">管理员账号 <small>{data?.admin_count??'—'} 个</small></p>
        </div>
      </section>
    </div>
  </div>
}
