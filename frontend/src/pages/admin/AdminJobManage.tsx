import { useState } from 'react'
import { Trash2 } from 'lucide-react'
import { Remove, useDirectory } from './Directory'

interface JobItem {
  id: number
  enterprise_id: number
  enterprise_name: string
  title: string
  location: string
  salary_range: string
  experience: string
  education: string
  skills_required: string
  status: string            // active / closed / draft
  candidates: number
  created_at: string
}

const states: Record<string,string> = {active:'招聘中',draft:'草稿',closed:'已关闭'}

export default function AdminJobManage() {
  const [target,setTarget] = useState<JobItem | null>(null)
  const {view,complete} = useDirectory<JobItem>({
    title:'职位管理', route:'admin/jobs', placeholder:'搜索岗位、技能或企业',
    filter: {key:'status',label:'状态',values:Object.entries(states)},
    columns: [
      ['岗位名称', j=>j.title], ['发布企业', j=>j.enterprise_name || '未知企业'],
      ['城市',j=>j.location || '—'],['薪资',j=>j.salary_range || '—'],
      ['经验',j=>j.experience || '—'],['匹配记录',j=>j.candidates],
      ['状态',j=>states[j.status] || j.status], ['发布时间', j=>j.created_at || '—'],
      ['编号',j=>j.id],
      ['操作',j=>j.status==='active' || j.candidates>0 ?
        <span className="hire-sub">{j.status==='active'?'在招保护':'保留记录'}</span> :
        <button data-danger className="hire-btn" aria-label={'删除岗位 '+j.title}
          onClick={()=>setTarget(j)}><Trash2 size={16}/>删除</button>],
    ],
  })
  return <>{view}
    {target && <Remove path={'admin/jobs/'+target.id} label={target.title+' · '+target.enterprise_name}
      onClose={()=>setTarget(null)} success={()=>{setTarget(null);complete('岗位已删除',true)}}/>}
  </>
}
