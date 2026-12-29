import { ArrowUpRight, Building2, ClipboardCheck, LineChart } from 'lucide-react'
import type { AdminPage } from '../../lib/adminNavigation'

type Props = {
  onNav: (page: AdminPage, queue?:boolean) => void
  pending?: number
  reviews?: number
}

/** Keep the full analytics request on the data board. Only show the work queue here. */
export default function DashboardInsights({onNav,pending,reviews}:Props) {
  const links = [
    {page:'enterprises', icon:Building2, name:'企业核验', note:pending == null?'读取中…':pending?pending+' 家待核验':'暂无待核验企业'},
    {page:'quality', icon:ClipboardCheck, name:'图谱审核', note:reviews == null?'读取中…':reviews?reviews+' 条待审核':'暂无待审记录'},
    {page:'databoard', icon:LineChart, name:'数据大屏', note:'用户覆盖、趋势与岗位分布'},
  ] as const
  return <div className="grid gap-3 md:grid-cols-3">
    {links.map(({page,icon:Icon,name,note})=><button key={page} className="hire-list xt-interactive flex gap-3 items-center p-4 text-left" onClick={()=>onNav(page,page==='quality'||(page==='enterprises' && !!pending))}>
      <Icon size={22} style={{color:'var(--accent-green)'}}/>
      <span className="flex-1 min-w-0"><strong className="block">{name}</strong>
        <span className="hire-sub text-sm tabular-nums">{note}</span>
      </span><ArrowUpRight size={17}/>
    </button>)}
  </div>
}
