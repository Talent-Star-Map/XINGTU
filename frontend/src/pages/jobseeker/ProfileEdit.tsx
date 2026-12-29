import { useEffect, useRef, useState } from 'react'
import { ChevronDown, Loader2, Plus, X } from 'lucide-react'
import ActionDialog from '../../components/ActionDialog'
import { JSNav } from '../../lib/NavContext'
import { changes, getProfile, keys, pendingSkills, profileFields, projectsOf, suggestions, values,
  type Field, type Profile, type Project } from '../../lib/profileDraft'
import type { ExtractedResume } from '../../lib/resumeAttachments'
import './profile.css'

type Props = {
  focus?: Field
  profile?: Profile
  source?: ExtractedResume
  onClose: () => void
  onSaved: (profile: Profile) => void
}

const limits: Partial<Record<Field,number>> = {
  real_name:100, gender:10, phone:50, education:50, school:200, city:100, target_city:100,
  expected_salary:50, target_position:200, experience:100, skills:500, bio:500,
}
const choices: Partial<Record<Field,string[]>> = {
  gender:['女','男'], education:['高中','中专','大专','本科','硕士','博士'],
}
const examples: Partial<Record<Field,string>> = {
  target_position:'如 数据分析师', experience:'如 应届或 3 年', expected_salary:'如 8K–12K',
  skills:'用逗号分隔，如 Python, SQL',
}

// 资料编辑与附件提取使用同一套表单，只有明确确认过的差异会被写回。
export default function ProfileEdit(props:Props) {
  const [initial,setInitial] = useState(props.profile)
  const [error,setError] = useState(false)
  useEffect(() => {
    if (initial || error) return
    const c = new AbortController()
    const timeout = setTimeout(() => c.abort(),12000)
    let active = true
    getProfile(c.signal).then(p => { if (active) setInitial(p) })
      .catch(() => { if (active) setError(true) }).finally(() => clearTimeout(timeout))
    return () => { active = false; clearTimeout(timeout); c.abort() }
  },[initial,error])
  if (!initial) return <ActionDialog label="读取个人资料" onClose={props.onClose}>
    <div className="p-5 flex items-center gap-3">
      {error ? <><p role="alert">暂时无法读取资料</p><button onClick={() => setError(false)}>重试</button></>
        : <p role="status">正在读取个人资料…</p>}
      <button onClick={props.onClose}>取消</button>
    </div>
  </ActionDialog>
  return <EditForm {...props} profile={initial}/>
}

function EditForm({profile,source,focus,onClose,onSaved}: Props & {profile: Profile}) {
  const [actor] = useState(() => localStorage.getItem('xingtu_token'))
  const [latest,setLatest] = useState(profile)
  const [base,setBase] = useState(() => values(profile))
  const [start] = useState(() => suggestions(base, source))
  const [draft,setDraft] = useState(start.initial)
  const restore = useRef<Partial<Record<Field,string>>>({})
  useEffect(() => {
    if (!focus) return
    const target = document.getElementById('personal-'+focus)
    target?.focus({preventScroll:true})
    target?.scrollIntoView({block:'nearest'})
  },[focus])
  const [removed,setRemoved] = useState<{item:Project,index:number}[]>([])
  const [busy,setBusy] = useState(false)
  const [message,setMessage] = useState('')
  const [confirm,setConfirm] = useState(false)
  const [conflicts,setConflicts] = useState<Field[]>([])
  const request = useRef<AbortController | null>(null)
  const alive = useRef(true)
  const { beforeLeave } = JSNav.use()
  const {changed,payload} = changes(base,draft)
  const dirty = changed.length > 0
  const importing = !!source
  const pending = pendingSkills(draft.skills,source)
  const projects = projectsOf(draft.projects)
  const close = () => {
    if (busy) return
    if (confirm) setConfirm(false)
    else if (dirty) setConfirm(true)
    else onClose()
  }
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; request.current?.abort() }
  },[])
  useEffect(() => {
    const leave = async () => {
      if (!busy && dirty) setConfirm(true)
      return !busy && !dirty
    }
    if (beforeLeave) beforeLeave.current = leave
    const warn = (event: BeforeUnloadEvent) => {
      if (dirty || busy) { event.preventDefault(); event.returnValue = true }
    }
    window.addEventListener('beforeunload',warn)
    return () => {
      window.removeEventListener('beforeunload',warn)
      if (beforeLeave?.current === leave) beforeLeave.current = null
    }
  },[beforeLeave,dirty,busy])
  function edit(key:Field, value:string) {
    setMessage('')
    setDraft(prev => ({...prev,[key]:value}))
  }
  function updateProject(i:number, patch:Partial<Project>) {
    edit('projects',JSON.stringify(projects.map((proj,index)=> index === i ? {...proj,...patch} : proj)))
  }
  const save = async () => {
    if (request.current || busy || !dirty || conflicts.length) return
    if (!actor || actor !== localStorage.getItem('xingtu_token')) {
      setMessage('当前登录账号已变更，请在原账号下继续编辑。')
      return
    }
    if (changed.includes('age') && draft.age && (!/^\d{1,3}$/.test(draft.age) || +draft.age < 1 || +draft.age >= 150)) {
      setMessage('请检查年龄，暂时不填可以留空。')
      return
    }
    const c = request.current = new AbortController()
    const timeout = setTimeout(() => c.abort(),15000)
    setBusy(true)
    setMessage('')
    try {
      const response = await fetch('/api/auth/profile', {
        method:'PUT', signal:c.signal, headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload),
      })
      const d = await response.json()
      if (!alive.current || actor !== localStorage.getItem('xingtu_token')) return
      if (response.status === 409 && Array.isArray(d.fields)) {
        const server = await getProfile(c.signal)
        if (!alive.current || server.id !== profile.id || actor !== localStorage.getItem('xingtu_token')) return
        const current = values(server)
        const mine = {...current}
        for (const k of changed) mine[k] = draft[k]
        setLatest(server)
        setBase(current)
        setDraft(mine)
        setConflicts(changed.filter(k => current[k] !== base[k] && current[k] !== mine[k]))
        return
      }
      if (!response.ok || !d.success) {
        const field = keys.find(k => k === d.field)
        const hint = typeof d.detail === 'string' ? d.detail : '请检查填写的内容后重试。'
        setMessage(response.status < 500 ? (field ? profileFields[field] : '') + hint : '暂时无法保存，修改已保留，请重试。')
        return
      }
      const updated = {...latest}
      for (const k of changed) updated[k] = draft[k].trim()
      onSaved(updated)
    } catch {
      if (alive.current) setMessage('暂时无法确认保存结果，输入已保留。请检查网络后重试。')
    } finally {
      clearTimeout(timeout)
      request.current = null
      if (alive.current) setBusy(false)
    }
  }
  const render = (k:Field) => {
    const label = profileFields[k]
    const value = draft[k]
    const suggested = start.options[k]
    const multiline = k === 'skills' || k === 'bio'
    const select = choices[k]
    const common = {value, id:'personal-'+k,'aria-label':label,placeholder:examples[k],
      onChange:(e:React.ChangeEvent<HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement>) => edit(k,e.target.value)}
    return <div key={k} className={multiline ? 'pe-long' : undefined}>
      <label htmlFor={common.id}>{label}{k === 'phone' && <small> 可用于登录</small>}</label>
      {select ? <select {...common}>
        <option value="">未填写</option>
        {Array.from(new Set([...select,value])).filter(Boolean).map(option => <option key={option}>{option}</option>)}
      </select> : multiline ? <textarea {...common} rows={k === 'skills' ? 2 : 3} maxLength={limits[k]}/> :
        <input {...common} maxLength={limits[k]} inputMode={k==='age' ? 'numeric' : k==='phone' ? 'tel' : 'text'}/>}
      {suggested && (value === suggested
        ? <button type="button" className="pe-suggestion" onClick={() => edit(k,restore.current[k] ?? base[k])}>{(restore.current[k] ?? base[k]) ? '恢复原值' : '撤下建议'}</button>
        : <button type="button" className="pe-suggestion" onClick={() => {
            restore.current[k] = value
            edit(k,suggested)
          }}>采用简历中的「{suggested}」</button>)}
      {k === 'skills' && pending.length > 0 && <div className="pe-skills">
        <small>点选确实掌握的技能，再加入个人资料</small>
        {pending.map(name => <button type="button" key={name}
          onClick={() => edit(k,[value.trim(),name].filter(Boolean).join(', '))}><Plus size={14}/>{name}</button>)}
      </div>}
    </div>
  }
  const label = importing ? '核对简历与个人资料' : '编辑个人资料'
  return <ActionDialog className="profile-editor" label={label} onClose={close} dismissible={!busy}>
    <form onSubmit={e => {e.preventDefault(); if (!confirm) void save()}}>
      <header>
        <div><h2>{label}</h2>
          <p>{importing ? '已预填空白项。原有信息和登录方式由你决定是否更新。' : '可单独修改任意一项，保存后不改动简历原件。'}</p>
        </div>
        <button type="button" disabled={busy} aria-label="关闭编辑" onClick={close}><X size={19}/></button>
      </header>
      <div className="pe-scroll"><fieldset disabled={busy || confirm || conflicts.length > 0}>
        <div className="pe-grid">
          {(['real_name','target_position','education','school','experience','phone'] as Field[]).map(render)}
          {render('skills')}
          {render('bio')}
        </div>
        <details open={!importing}>
          <summary>求职意向与其他信息 <ChevronDown size={16}/></summary>
          <div className="pe-grid">
            {(['target_city','expected_salary','city','age','gender'] as Field[]).map(render)}
            <div><label htmlFor="personal-email">登录邮箱</label><input value={latest.email || ''} id="personal-email" disabled/></div>
          </div>
        </details>
        <details open={focus === 'projects' || (!!projectsOf(profile.projects || '').length && !importing)}>
          <summary>个人资料中的项目经历（{projects.length}）<ChevronDown size={16}/></summary>
          {projects.map((p,i) => <div key={i} className="pe-project">
            {(['name','role','url','desc'] as const).map((k,j) => <label key={k}>{['项目名称','承担职责','项目链接','项目简介'][j]}
              <input id={!i && !j ? 'personal-projects' : undefined} value={p[k] || ''} onChange={e=>updateProject(i,{[k]:e.target.value})}/>
            </label>)}
            <button type="button" onClick={() => {
              setRemoved(prev => [...prev,{item:p,index:i}])
              edit('projects',JSON.stringify(projects.filter((_,n)=>i!==n)))
            }}>移除此项目</button>
          </div>)}
          <button id={!projects.length ? 'personal-projects' : undefined} type="button" className="pe-add" onClick={() => edit('projects',JSON.stringify([...projects,{name:'',role:'',url:'',desc:''}]))}>
            <Plus size={16}/>添加项目
          </button>
          {removed.length > 0 && <button type="button" className="pe-add" onClick={() => {
            const {item,index} = removed[removed.length-1]
            const restored = projects.slice()
            restored.splice(index,0,item)
            edit('projects',JSON.stringify(restored))
            setRemoved(prev=>prev.slice(0,-1))
          }}>撤销移除</button>}
        </details>
      </fieldset></div>
      {!confirm && conflicts.length > 0 && <div role="alert" className="pe-ask">
        <strong>{profileFields[conflicts[0]]}已在其他窗口更新，选择要保留的内容</strong>
        {['最新内容','我的修改'].map((option,i) => <button type="button" key={option} onClick={() => {
          if (!i) {
            edit(conflicts[0],base[conflicts[0]])
            if (conflicts[0] === 'projects') setRemoved([])
          }
          setConflicts(q=>q.slice(1))
        }}>{option}　{conflicts[0] === 'projects'
            ? projectsOf((i ? draft : base).projects).map(p => [p.name,p.role,p.desc,p.url].filter(Boolean).join(' · ')).join('，') || '留空'
            : (i ? draft : base)[conflicts[0]] || '留空'}</button>)}
      </div>}
      {message && <div className="pe-error" role="alert">{message}</div>}
      <footer>
        {confirm ? <>
          <b>放弃未保存的修改？</b>
          <button type="button" className="pe-danger" onClick={onClose}>放弃修改</button>
          <button key="continue" type="button" className="pe-primary" onClick={() => setConfirm(false)}>继续编辑</button>
        </> : <>
          <span role="status">{dirty ? `${changed.length} 项修改` : ''}</span>
          <button type="button" disabled={busy} onClick={close}>{dirty ? '取消' : '关闭'}</button>
          <button key="save" type="submit" className="pe-primary" disabled={!dirty || busy || !!conflicts.length}>
            {busy ? <><Loader2 size={16} className="animate-spin"/>保存中</> : '保存'}
          </button>
        </>}
      </footer>
    </form>
  </ActionDialog>
}
