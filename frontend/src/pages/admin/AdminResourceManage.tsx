import { useState } from 'react'
import { Plus, Trash2, Edit3 } from 'lucide-react'
import { useList } from '../../lib/management'
import { LoadIssue } from '../../components/Management'
import { website } from '../../lib/profile'
import { Edit, Remove, useDirectory } from './Directory'

interface ResourceItem {
  id: number
  skill_name: string
  resource_type: string
  title: string
  url: string
  sort_order: number
  created_at: string
}

const TYPE_OPTIONS = ['文档', '教程', '视频', '课程', '搜索']

const EMPTY_FORM = { skill_name: '', resource_type: '文档', title: '', url: '', sort_order: 0 }

export default function AdminResourceManage() {
  const [target,setTarget] = useState<ResourceItem>()
  const [editing,setEditing] = useState<ResourceItem | null>()
  const [form,setForm] = useState(EMPTY_FORM)
  const skills = useList<string[]>('admin/resources/skills')
  function show(item:ResourceItem | null) {
    setForm(item ? {skill_name:item.skill_name,title:item.title,url:item.url,sort_order:item.sort_order,
      resource_type:item.resource_type} : EMPTY_FORM)
    setEditing(item)
  }
  const {view,complete} = useDirectory<ResourceItem>({
    title:'学习资源管理',route:'admin/resources',size:20,placeholder:'搜索标题或链接',
    updated:skills.reload,
    filter:{key:'skill',label:'技能',values:(skills.data || []).map(s=>[s,s])},
    create:<button className="hire-btn solid" onClick={()=>show(null)}><Plus size={17}/>新增资源</button>,
    columns:[
      ['标题',item=>website(item.url) && /^https?:\/\//i.test(item.url) ?
        <a href={website(item.url)} target="_blank" rel="noopener noreferrer">{item.title} ↗</a> : <>{item.title} · 链接待修正</>],
      ['技能',item=>item.skill_name],['类型',item=>item.resource_type],['排序',item=>item.sort_order],
      ['创建时间',item=>item.created_at || '—'],['编号',item=>item.id],
      ['操作',item=><div className="hire-actions">
        <button className="hire-btn" aria-label={'编辑 '+item.title} onClick={()=>show(item)}><Edit3 size={16}/>编辑</button>
        <button className="hire-btn" data-danger aria-label={'删除 '+item.title} onClick={()=>setTarget(item)}><Trash2 size={16}/>删除</button>
      </div>],
    ],
  })
  const dirty = Object.keys(form).some(k=>form[k as keyof typeof form] !== (editing || EMPTY_FORM)[k as keyof typeof form])
  return <>
    {skills.error && <LoadIssue error="技能筛选暂不可用" retry={skills.reload}/>}
    {view}
    {target && <Remove label={target.title} path={'admin/resources/'+target.id}
      success={()=>{setTarget(undefined);complete('资源已删除',true)}} onClose={()=>setTarget(undefined)}/>}
    {editing !== undefined && <Edit change={{
      path:'admin/resources'+(editing?'/'+editing.id:''), method:editing?'PUT':'POST',body:form,
      title:editing?'编辑资源':'新增资源',action:editing?'保存修改':'添加资源',
    }} dirty={dirty} blocked={!dirty} onClose={()=>setEditing(undefined)}
      success={()=>{setEditing(undefined);complete(editing?'资源已更新':'资源已添加')}}>
      <label>技能名称<input required list="known-skills" maxLength={100} value={form.skill_name}
        onChange={e=>setForm({...form,skill_name:e.target.value})}/></label>
      <datalist id="known-skills">{skills.data?.map(t=><option key={t} value={t}/>)}</datalist>
      <label>资源类型<select value={form.resource_type} onChange={e=>setForm({...form,resource_type:e.target.value})}>
        {[...new Set([...TYPE_OPTIONS,form.resource_type])].map(t=><option key={t}>{t}</option>)}
      </select></label>
      <label className="span-full">资源标题<input required maxLength={300} value={form.title}
        onChange={e=>setForm({...form,title:e.target.value})}/></label>
      <label className="span-full">链接<input required maxLength={500} type="url" placeholder="https://" value={form.url}
        onChange={e=>setForm({...form,url:e.target.value})}/></label>
      <label>排序（越小越靠前）<input type="number" step={1} required min={-2147483648} max={2147483647}
        value={Number.isNaN(form.sort_order)?'':form.sort_order} onChange={e=>setForm({...form,sort_order:e.target.valueAsNumber})}/></label>
    </Edit>}
  </>
}
