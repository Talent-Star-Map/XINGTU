import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Edit3, ExternalLink, ShieldCheck, ShieldOff } from 'lucide-react'
import LeavePrompt from '../../components/LeavePrompt'
import { EPNav } from '../../lib/NavContext'
import { profileRequest, website } from '../../lib/profile'
import ProfilePhoto from '../../components/ProfilePhoto'
import { Panel, LoadIssue } from '../../components/Management'
import { errorText, hiringApi, useHiringList, useUnsavedChanges } from '../../lib/management'

const industries = ['人工智能','互联网/电商','企业服务/SaaS','金融科技','教育培训','医疗健康','硬件/芯片','游戏','汽车/出行','其他']
const sizes = ['少于15人','15-50人','50-150人','150-500人','500-2000人','2000人以上']
const fields = ['company_name','industry','company_size','company_desc','company_benefits','company_website','city'] as const
type Editable = Record<typeof fields[number],string>
type Verification = {status: string; credit_code?: string; review_note?: string}
type Company = Editable & {company_logo?: string; email?: string; verification: Verification}

export default function CompanyProfile() {
  const {params,setPage,beforeLeave} = EPNav.use()
  const [profile,setProfile] = useState<Company>()
  const [error,setError] = useState('')
  const [generation,reload] = useState(0)
  const [editing,setEditing] = useState(false)
  const [saved,setSaved] = useState('')
  const [code,setCode] = useState('')
  const [issue,setIssue] = useState('')
  const [sending,setSending] = useState(false)
  const verifyBlock = useRef<HTMLElement>(null)
  const lock = useRef(false)
  const jobs = useHiringList<{stats:Record<string,number>;total:number}>('jobs?size=1')

  useEffect(() => {
    const controller = new AbortController()
    const {signal} = controller
    profileRequest<Company>('profile',{signal})
      .then(data => {if (!signal.aborted) setProfile(data)})
      .catch(e => {if (!signal.aborted) setError(e.message)})
    return () => controller.abort()
  },[generation])
  const ready = !!profile
  useEffect(() => {
    if (ready && params.activeTab === 'verification') {
      verifyBlock.current?.focus({preventScroll:true})
      verifyBlock.current?.scrollIntoView({block:'center'})
    }
  },[ready,params.activeTab])

  if (!profile) return <div className="hire-page">
    {error ? <LoadIssue error={error} retry={() => {setError(''); reload(n=>n+1)}}/> : <p role="status">正在读取企业信息…</p>}
  </div>

  const {verification,company_name:name} = profile
  const approved = verification.status === 'approved'
  const pending = verification.status === 'pending'
  const rejected = verification.status === 'rejected'
  const label = approved ? '已通过核验' : pending ? '等待审核' : rejected ? '审核未通过' : '待核验'
  const homepage = website(profile.company_website)
  const required = fields.slice(0,4).filter(k => !profile[k]?.trim())
  const benefits = [...new Set(profile.company_benefits?.split(/[,，、]/).map(s => s.trim()).filter(Boolean))]
  function open() {
    setEditing(true)
    setSaved('')
  }
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (lock.current) return
    lock.current = true
    setSending(true)
    setIssue('')
    try {
      const next = await hiringApi<Verification>('verification',{method:'POST',body:JSON.stringify({credit_code:code})})
      setProfile(prev => prev && {...prev,verification:next})
      setCode('')
    } catch (e) {
      setIssue(errorText(e))
    } finally {
      lock.current = false
      setSending(false)
    }
  }
  return <div className="hire-page space-y-6">
    <LeavePrompt guard={beforeLeave} active={!!code && !sending} title="核验信息尚未提交" stay="继续填写" leave="放弃填写">
      离开后需重新填写统一社会信用代码。
    </LeavePrompt>
    <header className="hire-top">
      <h1>企业信息</h1>
      <button className="hire-btn solid" onClick={open} disabled={sending}><Edit3 size={17}/>编辑信息</button>
    </header>
    <section className="flex gap-4 items-start">
      <ProfilePhoto src={profile.company_logo} onSave={url => setProfile(prev => prev && {...prev,company_logo:url})}/>
      <div className="min-w-0 space-y-2">
        <h2 className="text-xl font-semibold">{name || '待填写企业全称'}</h2>
        <div className="hire-tags">
          {[profile.industry,profile.company_size,profile.city].map((v,i) => v && <span key={i}>{v}</span>)}
        </div>
        {homepage ? <a className="text-[var(--color-primary)]" target="_blank" rel="noopener noreferrer" href={homepage}>
          {profile.company_website} <ExternalLink className="inline" size={14}/></a> : profile.company_website}
        <p className="hire-sub">{profile.email}</p>
        <p className="hire-sub" role="status">{saved || (required.length ? `已填写 ${4-required.length} / 4 项必填信息` : '必填信息已填写')}</p>
      </div>
    </section>
    <section aria-label="岗位统计">
      {jobs.error ? <LoadIssue error={jobs.error} retry={jobs.reload}/> :
        <div className="hire-list grid grid-cols-2 sm:grid-cols-4 py-2" aria-busy={jobs.loading}>
          {[['active','招聘中'],['closed','已关闭'],['draft','草稿'],['','全部岗位']].map(([key,text]) =>
            <button key={key} onClick={() => setPage('jobs',{activeTab:key})}
              className="rounded-xl p-3 hover:bg-[var(--color-surface-container-low)]">
              <strong className="block text-2xl text-[var(--color-primary)] tabular-nums">
                {jobs.data ? key ? jobs.data.stats[key] || 0 : jobs.data.total : '—'}
              </strong>{text}
            </button>)}
        </div>}
    </section>
    <div className="grid items-start gap-6 md:grid-cols-2">
      <section ref={verifyBlock} tabIndex={-1} aria-label="企业核验" className="hire-list p-5 space-y-3">
        <div className="hire-top">
          <h2>企业核验</h2>
          <span className="hire-actions" role="status">{approved ? <ShieldCheck size={17}/> : <ShieldOff size={17}/>}{label}</span>
        </div>
        {approved ? <p>管理员已核对工商登记和企业授权。</p> : pending ?
          <p>已提交 {verification.credit_code}，管理员将通过企业账号联系方式核对授权。</p> :
          <form onSubmit={submit} className="space-y-3">
            {rejected && <p>审核意见　{verification.review_note}</p>}
            <p className="hire-sub">核验后可匹配候选人。请确认企业全称与营业执照一致，管理员将核对工商登记和企业授权。</p>
            {!name?.trim() ? <button className="hire-btn link" type="button" onClick={open}>先填写企业全称</button> :
              <>
                <label className="block">统一社会信用代码
                  <input required minLength={18} pattern="[A-Z0-9]{18}" maxLength={32} autoComplete="off" disabled={sending}
                    className="w-full mt-2 border rounded-lg px-3 py-2 border-[var(--color-outline-variant)]"
                    value={code} onChange={e=>{setCode(e.target.value.replace(/\s/g,'').toUpperCase());setIssue('')}}/>
                </label>
                {issue && <p role="alert" className="text-[var(--color-error)]">{issue}</p>}
                <button disabled={sending} className="hire-btn link">{sending ? '正在提交…' : '提交核验'}</button>
              </>}
          </form>}
        {name && <div className="hire-actions">
          {[['企查查','https://www.qcc.com/web/search?key='],['天眼查','https://www.tianyancha.com/search?key=']].map(([site,prefix]) =>
            <a key={site} className="hire-btn" target="_blank" rel="noopener noreferrer" href={prefix+encodeURIComponent(name)}>
              {site}查询 <ExternalLink size={14}/>
            </a>)}
        </div>}
      </section>
      <section className="space-y-3 py-2">
        <h2 className="hire-name">公司简介</h2>
        {profile.company_desc ? <p className="whitespace-pre-line leading-relaxed">{profile.company_desc}</p> :
          <button className="hire-btn link" onClick={open} disabled={sending}>添加公司简介</button>}
        <h2 className="hire-name pt-3">公司福利</h2>
        {benefits.length ? <div className="hire-tags">{benefits.map(tag => <span key={tag}>{tag}</span>)}</div> :
          <button className="hire-btn link" onClick={open} disabled={sending}>添加福利</button>}
      </section>
    </div>
    {editing && <CompanyEditor profile={profile} onClose={()=>setEditing(false)} onSave={(changes) => {
      const renamed = changes.company_name !== undefined && changes.company_name !== name
      setProfile(prev => prev && {...prev, ...changes, ...(renamed ? {verification:{status:'unsubmitted'}} : {})})
      if (renamed) {setCode(''); setIssue('')}
      setSaved(renamed && (approved || pending) ? '名称已更新，请重新提交企业核验' : '企业信息已保存')
      setEditing(false)
    }}/>}
  </div>
}

function CompanyEditor({profile,onClose,onSave}: {
  profile: Company; onClose: () => void; onSave: (changes: Partial<Editable>) => void
}) {
  const [form,setForm] = useState(() => Object.fromEntries(fields.map(k=>[k,profile[k] || ''])) as Editable)
  const [saving,setSaving] = useState(false)
  const [discard,setDiscard] = useState(false)
  const [error,setError] = useState('')
  const lock = useRef(false)
  const dirty = fields.filter(k => form[k] !== (profile[k] || ''))
  useUnsavedChanges(!!dirty.length)
  const rename = dirty.includes('company_name') && form.company_name.trim() !== profile.company_name &&
    ['approved','pending'].includes(profile.verification.status)
  const close = () => dirty.length ? setDiscard(true) : onClose()
  function bind(k: keyof Editable) {
    return {value:form[k], onChange:(event:React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
      setForm({...form,[k]:event.target.value})
      setError('')
    }}
  }
  async function save(event: FormEvent) {
    event.preventDefault()
    if (lock.current) return
    if (fields.slice(0,4).some(k=>!form[k].trim())) return setError('请补全必填信息，内容不能全为空格')
    if (dirty.includes('company_website') && form.company_website.trim() && !website(form.company_website)) {
      return setError('请输入有效的官网地址，例如 https://example.com')
    }
    const changes = Object.fromEntries(dirty.map(k=>[k,form[k].trim()]))
    setSaving(true)
    setError('')
    lock.current = true
    try {
      await profileRequest('profile',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(changes)})
      onSave(changes)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '未能保存，请重试')
    } finally {
      setSaving(false)
      lock.current = false
    }
  }
  return <Panel title="编辑企业信息" busy={saving} onClose={close}>
    <form onSubmit={save}>
      <fieldset className="hire-fields" disabled={saving}>
        <label className="span-full">企业全称（必填）<input required {...bind('company_name')} maxLength={200}/></label>
        {rename && <p role="status" className="span-full text-[var(--color-error)]">更改名称会使现有核验失效，暂停沟通和人才匹配。重新通过核验后，请重新发布需要展示的岗位。</p>}
        {([['industry','所属行业',industries],['company_size','公司规模',sizes]] as const).map(([key,label,opts]) =>
          <label key={key}>{label}（必填）
            <select required {...bind(key)}><option value="">请选择</option>
              {[...new Set([...opts,form[key]])].filter(Boolean).map(opt=><option key={opt}>{opt}</option>)}
            </select>
          </label>)}
        <label className="span-full">公司简介（必填）<textarea required rows={4} {...bind('company_desc')} maxLength={1000}/></label>
        <label>所在城市<input {...bind('city')} maxLength={50}/></label>
        <label>公司官网<input {...bind('company_website')} inputMode="url" maxLength={500}/></label>
        <label className="span-full">公司福利<input {...bind('company_benefits')} maxLength={500} placeholder="用逗号或顿号分隔"/></label>
      </fieldset>
      <footer className="hire-footer">
        {error && <p role="alert" className="hire-issue">{error}</p>}
        <div className="hire-actions end">
          <button className="hire-btn" type="button" onClick={close} disabled={saving}>取消</button>
          <button className="hire-btn solid" disabled={saving || !dirty.length}>{saving ? '正在保存…' : rename ? '确认更名' : '保存修改'}</button>
        </div>
      </footer>
    </form>
    {discard && <Panel title="修改尚未保存" onClose={()=>setDiscard(false)}>
      <div className="hire-body"><p>离开会丢失刚才的修改。</p><div className="hire-actions end">
        <button className="hire-btn" onClick={onClose}>放弃修改</button>
        <button className="hire-btn solid" onClick={()=>setDiscard(false)}>继续编辑</button>
      </div></div>
    </Panel>}
  </Panel>
}
