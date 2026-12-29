import { useState } from 'react'
import { Plus, KeyRound, Trash2 } from 'lucide-react'
import { Edit, Remove, useDirectory } from './Directory'

// 企业记录类型
interface Verification {
  status: string
  submission_id?: string
  company_name?: string
  credit_code?: string
  review_note?: string
}

interface Account {
  id:number
  email:string
  phone:string
  username:string
  city:string
  created_at:string
  company_name?:string
  real_name?:string
  experience?:string
  target_position?:string
  industry?:string
  verification?:Verification
}

type Task = {kind:'create'} | {kind:'reset'|'delete'|'review'; user:Account}

// 创建表单
interface CreateForm {
  email: string
  username: string
  password: string
  company_name: string
}

const EMPTY_FORM: CreateForm = { email: '', username: '', password: '', company_name: '' }

interface Props {
  role: 'jobseeker' | 'enterprise'
  startReview?: boolean
}

// 密码强度提示文本（与后端 _validate_password 一致）
const PWD_HINT = '至少 8 位，需含大小写字母 + 数字'

export default function AdminUserManage({ role,startReview }: Props) {
  const seeker = role === 'jobseeker'
  const title = seeker ? '求职者' : '企业'
  const route = seeker ? 'admin/jobseekers' : 'admin/enterprises'
  const [task,setTask] = useState<Task>()
  const [form,setForm] = useState(EMPTY_FORM)
  const label = (row:Account) => (seeker ? row.real_name : row.company_name) || row.username || row.email || '账号 '+row.id
  function open(next?:Task) {
    setTask(next)
    setForm(EMPTY_FORM)
  }
  function verification(user:Account) {
    const status = user.verification?.status
    if (status === 'approved' || status === 'pending') {
      return <button className="hire-btn link" onClick={()=>open({kind:'review',user})}>
        {status === 'pending'?'审核申请':'已核验'}
      </button>
    }
    return status==='rejected'?'未通过':'未核验'
  }
  const {view,complete} = useDirectory<Account>({
    filter:seeker?undefined:{key:'verification',label:'核验状态',initial:startReview?'pending':'',
      values:[['pending','待核验'],['approved','已核验'],['rejected','未通过'],['unsubmitted','未核验']]},
    title:title+'管理',route,placeholder:seeker?'搜索姓名、账号、邮箱或手机':'搜索企业、账号、邮箱或手机',
    create:<button className="hire-btn solid" onClick={()=>open({kind:'create'})}><Plus size={17}/>{'创建'+title}</button>,
    columns:[
      [seeker?'姓名 / 用户名':'企业名称',label],
      ['邮箱',user=>user.email || '—'],
      [seeker?'求职意向':'行业',user=>(seeker ? user.target_position : user.industry) || '—'],
      ['城市',user=>user.city || '—'],
      [seeker?'经验':'核验',user=>seeker ? user.experience || '—' : verification(user)],
      ['注册时间',user=>user.created_at || '—'],['编号',user=>user.id],
      ['操作',user=><div className="hire-actions">
        <button className="hire-btn" onClick={()=>open({kind:'reset',user})} aria-label={'重置密码 '+label(user)}>
          <KeyRound size={16}/>重置密码
        </button>
        <button className="hire-btn" data-danger onClick={()=>open({kind:'delete',user})} aria-label={'删除 '+label(user)}>
          <Trash2 size={16}/>删除
        </button>
      </div>],
    ],
  })
  const creating = task?.kind==='create'
  const name = task && task.kind!=='create' ? label(task.user)+' · '+(task.user.email || task.user.id) : ''
  const lengthProblem = new TextEncoder().encode(form.password).length>72
  return <>{view}
    {task?.kind==='delete' && <Remove label={name} path={route+'/'+task.user.id}
      success={()=>{open();complete('账号已删除',true)}} onClose={()=>open()}/>}
    {task?.kind==='review' && <Review user={task.user} close={()=>open()} saved={()=>{open();complete('核验结果已更新')}}/>}
    {task && (task.kind==='create' || task.kind==='reset') && <Edit
      dirty={Object.values(form).some(Boolean)} danger={!creating} confirmAction={!creating} blocked={lengthProblem} onClose={()=>open()}
      success={()=>{open();complete(creating?'账号已创建':'密码已更新')}}
      change={{
        title:creating ? '创建'+title+'账号' : '重置密码',
        path:task.kind==='create'?route:route+'/'+task.user.id+'/reset-password',
        method:'POST',action:creating?'创建账号':'重置密码',
        body:creating?{email:form.email.trim(),username:form.username.trim(),password:form.password,
          ...(!seeker && {company_name:form.company_name.trim()})}:{password:form.password},
      }}>
      {creating ? <>
        <label className="span-full">邮箱<input required type="email" autoComplete="off" maxLength={200} value={form.email}
          onChange={e=>setForm({...form,email:e.target.value})}/></label>
        <label>用户名（可选）<input autoComplete="off" maxLength={100} value={form.username}
          onChange={e=>setForm({...form,username:e.target.value})}/></label>
        {!seeker && <label>企业名称（可选）<input maxLength={200} value={form.company_name}
          onChange={e=>setForm({...form,company_name:e.target.value})}/></label>}
      </> : <p className="span-full">{name}</p>}
      <label className="span-full">{creating?'初始密码':'新密码'}
        <input type="password" autoComplete="new-password" required minLength={8} aria-describedby="password-info"
          value={form.password} onChange={e=>setForm({...form,password:e.target.value})}/>
      </label>
      <p className="span-full hire-sub" id="password-info">{lengthProblem?'密码不能超过 72 字节':PWD_HINT}</p>
    </Edit>}
  </>
}

function Review({user,close,saved}:{user:Account;close:()=>void;saved:()=>void}) {
  const [registration,setRegistration] = useState(false)
  const [authorization,setAuthorization] = useState(false)
  const [note,setNote] = useState('')
  const [decision,choose] = useState('')
  const review = user.verification!
  const pending = review.status==='pending'
  const approve = pending && decision==='approve'
  const action = pending ? approve ? '通过核验' : decision==='reject' ? '驳回申请' : '提交审核' : '撤销认证'
  return <Edit danger={!approve} confirmAction dirty={registration || authorization || !!note || !!decision} onClose={close} success={saved}
    blocked={!note.trim() || (pending && !decision) || (approve && (!registration || !authorization))}
    change={{title:'企业人工核验 · '+review.company_name,action,method:'POST',path:'admin/enterprises/'+user.id+'/verification',
      body:{submission_id:review.submission_id,approved:approve,note:note.trim(),registration_checked:registration,
        authorization_checked:authorization}}}>
    <div className="span-full space-y-2">
      <p>统一社会信用代码　{review.credit_code}</p>
      <p>申请账号　{[user.email,user.phone].filter(Boolean).join(' · ') || '未填写'}</p>
      <a href="https://www.gsxt.gov.cn/" target="_blank" rel="noopener noreferrer" className="text-[var(--color-primary)] underline">
        国家企业信用信息公示系统
      </a>
    </div>
    {pending ? <>
      <label className="span-full admin-review-check"><input type="checkbox" checked={registration}
        onChange={e=>setRegistration(e.target.checked)}/>已核对登记名称、信用代码和登记状态</label>
      <label className="span-full admin-review-check"><input type="checkbox" checked={authorization}
        onChange={e=>setAuthorization(e.target.checked)}/>已通过企业公开渠道或授权材料确认申请人有权代表该企业</label>
      <label className="span-full">审核结果
        <select value={decision} required onChange={e=>choose(e.target.value)}>
          <option value="">请选择</option><option value="approve">通过核验</option><option value="reject">驳回申请</option>
        </select>
      </label>
      {approve && (!registration || !authorization) && <p role="status" className="span-full">通过前需完成两项核验。</p>}
    </> : <div className="span-full"><p>原核验依据　{review.review_note}</p><p>撤销后，企业需重新通过核验才能继续匹配。</p></div>}
    <label className="span-full">{pending?'核验依据或驳回原因':'撤销原因'}
      <textarea required rows={3} maxLength={500} value={note} onChange={e=>setNote(e.target.value)}
        placeholder="记录依据和授权核对方式，请勿填写证件号码"/>
    </label>
  </Edit>
}
