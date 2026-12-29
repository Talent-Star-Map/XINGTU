import { useRef, useState } from 'react'
import { ChevronRight, Settings2 } from 'lucide-react'
import { LoadIssue, Panel } from '../../components/Management'
import { errorText, requestData, useList } from '../../lib/management'
import { Edit } from './Directory'

const tiers = {
  strong: {label:'主模型', description:'简历生成、对话与深度分析'},
  fast: {label:'快速模型', description:'信息提取与分类'},
  vision: {label:'多模态模型', description:'图像理解配置，部分流程预留'},
}
type Tier = keyof typeof tiers
type Source = 'database' | 'environment' | 'missing'
type Config = {
  configs:Record<string,string>
  read_only?:boolean
  global_enabled:boolean
  mock_mode:boolean
  resolved:Record<Tier,{provider:string;model:string;base_url:string;key_source?:Source}>
}
type TestResult = {model:string;latency_ms:number;success:boolean}
const labels = {database:'使用单独密钥',environment:'使用环境密钥',missing:'未配置密钥'}
const route = 'admin/llm-config'
const providers = ['openai-compatible','deepseek','qwen','kimi','anthropic','custom']

export default function AdminModelConfig() {
  const {data,loading,error,reload} = useList<Config>(route)
  const [editing,setEditing] = useState<Tier|'switch'>()
  const [checking,setChecking] = useState<Tier>()
  const [results,setResults] = useState<Partial<Record<Tier,{ok:boolean;message:string}>>>({})
  const [status,setStatus] = useState('')
  const lock = useRef(false)

  function refresh() {
    setResults({})
    setStatus('')
    reload()
  }
  function saved() {
    setEditing(undefined)
    refresh()
    setStatus('配置已保存，其他服务进程最多需要约 30 秒刷新。')
  }

  async function test(tier:Tier) {
    if (lock.current) return
    lock.current = true
    setChecking(tier)
    setStatus('')
    try {
      const result = await requestData<TestResult>(route+'/test',{method:'POST',body:JSON.stringify({tier})})
      setResults(prev=>({...prev,[tier]:{ok:true,message:`${result.model} 已回复 · ${result.latency_ms} 毫秒`}}))
    } catch(reason) {
      setResults(prev=>({...prev,[tier]:{ok:false,message:errorText(reason)}}))
    } finally {
      setChecking(undefined)
      lock.current = false
    }
  }

  if (error || !data) return <div className="hire-page">
    {status && <p role="status">{status}</p>}
    {error ? <LoadIssue error={error} retry={refresh}/> : <p role="status">正在读取模型配置…</p>}
  </div>

  const on = data.global_enabled && !data.mock_mode
  const pending = !!checking || loading
  return <section className="hire-page space-y-5">
    <header className="hire-top">
      <h1>模型配置</h1>
      <button className="hire-btn" disabled={pending} onClick={refresh}>重新读取</button>
    </header>
    <div className="hire-list p-4 space-y-3">
      <div className="hire-top">
        <h2>AI 服务</h2>
        <button role="switch" aria-label="启用 AI 服务" aria-checked={on} disabled={pending || data.read_only}
          className={'hire-btn '+(on?'link':'')} onClick={()=>setEditing('switch')}>
          <span className={'w-2 h-2 rounded-full '+(on?'bg-[var(--accent-green)]':'bg-[var(--color-outline)]')}/>
          {on?'已开启':'已关闭'}
        </button>
      </div>
      <p className="hire-sub">{data.read_only ? '当前由部署环境管理，只读。' :
        '修改会影响所有用户。每次测试向已保存的模型发送一条短消息，可能产生费用。'}</p>
      {data.mock_mode && <p role="status">检测到已停用的模拟配置，重新开启后仅调用真实模型。</p>}
    </div>
    <p role="status">{loading?'正在刷新配置…':status}</p>
    {(Object.keys(tiers) as Tier[]).map(tier=>{
      const current = data.resolved[tier]
      const result = results[tier]
      const valid = on && current.model && current.key_source !== 'missing'
      return <section className="hire-list p-4 sm:p-6" key={tier} aria-label={tiers[tier].label}>
        <header className="hire-top">
          <h2>{tiers[tier].label}</h2>
          {!data.read_only && <button className="hire-btn" disabled={pending} onClick={()=>setEditing(tier)}>
            <Settings2 size={16}/>修改<ChevronRight size={14}/>
          </button>}
        </header>
        <p className="hire-sub">{tiers[tier].description}</p>
        <p className="font-medium my-3">{current.model || '未配置模型'} · {current.provider || '未指定服务商'}</p>
        <p className="hire-sub">{current.base_url || '未指定地址'}</p>
        <div className="hire-top mt-3">
          <span>{current.key_source ? labels[current.key_source] : '密钥状态待确认'}</span>
          <button className="hire-btn link" disabled={!valid || pending} onClick={()=>test(tier)}>
            {checking===tier?'正在测试…':'测试已保存配置'}
          </button>
        </div>
        <div role="status" className="min-h-5 text-sm" style={{color:result && !result.ok ? 'var(--color-error)' : undefined}}>
          {checking !== tier && result?.message}
        </div>
      </section>
    })}
    {editing==='switch' && <Switch data={data} onClose={()=>setEditing(undefined)} saved={saved}/>}
    {editing && editing!=='switch' && <Configure key={editing} tier={editing} data={data} onClose={()=>setEditing(undefined)} saved={saved}/>}
  </section>
}

type EditorProps = {data:Config; onClose:()=>void; saved:()=>void}

function Switch({data,onClose,saved}:EditorProps) {
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const lock = useRef(false)
  const enable = data.mock_mode || !data.global_enabled
  async function apply() {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setError('')
    try {
      const {global_enabled,mock_mode} = data.configs
      await requestData(route,{method:'POST',body:JSON.stringify({
        configs:{global_enabled:enable?'1':'0',mock_mode:'0'},expected:{global_enabled,mock_mode},
      })})
      saved()
    } catch(e) {setError(errorText(e))}
    finally {setBusy(false);lock.current=false}
  }
  return <Panel title={enable?'开启 AI 服务':'关闭 AI 服务'} onClose={onClose} busy={busy}>
    <div className="hire-body">
      <p>{enable?'开启后，用户的 AI 请求会调用已配置的服务并可能产生费用。':'关闭后，所有用户的简历生成、智能问答和 AI 分析将暂停。'}</p>
      {error && <p role="alert" className="hire-issue">{error}</p>}
      <div className="hire-actions end">
        <button className="hire-btn" onClick={onClose} disabled={busy}>取消</button>
        <button className={'hire-btn '+(enable?'solid':'danger')} disabled={busy} onClick={apply}>
          {busy?'正在保存…':enable?'确认开启':'确认关闭'}
        </button>
      </div>
    </div>
  </Panel>
}

function Configure({tier,data,onClose,saved}:EditorProps & {tier:Tier}) {
  const current = data.resolved[tier]
  const source = data.configs
  const [form,setForm] = useState<Record<string,string>>({})
  const [clear,setClear] = useState(false)
  const key = tier+'_api_key'
  const read = (field:string) => form[tier+'_'+field] ?? source[tier+'_'+field] ?? ''
  const set = (field:string,value:string) => setForm(prev=>({...prev,[tier+'_'+field]:value}))
  const changes = Object.fromEntries(Object.entries(form).map(([k,v])=>[k,v.trim()])
    .filter(([k,v])=>v!==source[k] && (k!==key || !!v)))
  if (clear) changes[key] = ''
  const dirty = !!Object.keys(changes).length
  const expected = Object.fromEntries(Object.keys(changes).map(k=>[k,source[k] || '']))
  const invalid = !!form[key] && !clear && /[\s*]/.test(form[key].trim())
  return <Edit dirty={dirty} blocked={!dirty || invalid} confirmAction={clear || tier+'_base_url' in changes}
    change={{title:'修改'+tiers[tier].label,action:'保存配置',path:route,method:'POST',
      body:{configs:changes,expected,clear_keys:clear?[key]:[]}}}
    onClose={onClose} success={saved}>
    <p className="span-full hire-sub">仅保存修改项。留空的模型名和地址使用部署环境的默认值。</p>
    <label>服务商<select value={read('provider')} onChange={e=>set('provider',e.target.value)}>
      <option value="">使用默认配置</option>
      {[...new Set([...providers,read('provider')])].filter(Boolean).map(v=><option key={v}>{v}</option>)}
    </select></label>
    <label>模型名<input maxLength={500} value={read('model')} placeholder={current.model} onChange={e=>set('model',e.target.value)}/></label>
    <label className="span-full">服务地址<input type="url" maxLength={500} placeholder={current.base_url}
      value={read('base_url')} onChange={e=>set('base_url',e.target.value)}/></label>
    <p className="span-full hire-sub">服务需兼容 OpenAI 接口。切换服务地址时，需填写对应的新密钥或一并恢复环境配置。</p>
    <label className="span-full">新密钥<input type="password" maxLength={500} autoComplete="new-password" disabled={clear}
      aria-invalid={invalid} value={clear?'':form[key] || ''} onChange={e=>set('api_key',e.target.value)}
      placeholder={source[key]?'已配置，留空保留原密钥':'未填写则使用环境配置'}/></label>
    {invalid && <p className="span-full text-[var(--color-error)]" role="alert">请填写完整密钥，不要粘贴掩码。</p>}
    {source[key] && <label className="span-full admin-review-check">
      <input type="checkbox" checked={clear} onChange={e=>setClear(e.target.checked)}/>移除本档密钥，回退到环境配置
    </label>}
    {clear && <p className="span-full" role="status">环境中若未设置可用密钥，本档服务将暂停。</p>}
  </Edit>
}
