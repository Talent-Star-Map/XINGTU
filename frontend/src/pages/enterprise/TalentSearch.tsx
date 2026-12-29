import LiveSearchInput from '../../components/LiveSearchInput'
import { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, Mail, RefreshCw, Search, X } from 'lucide-react'
import ChatDialog from '../../components/ChatDialog'
import CompareStudio, { type CompareCandidate } from '../../components/enterprise/CompareStudio'
import { useHiringReturn } from '../../lib/useEnterpriseNavigation'
import { EPNav } from '../../lib/NavContext'
import { errorText, hiringApi, useHiringList } from '../../lib/management'
import { LoadIssue, Pager, Panel } from '../../components/Management'

type Job = {id: number; title: string; count: number; configured: boolean}
interface Candidate extends CompareCandidate {
  job_id: number
  job_title: string
  skills: string[]
  recommendation_score: number
  match_status: string
}
type Results = {jobs: Job[]; candidates: Candidate[]; total: number; verification_required: boolean}
type Run = {total_matches: number; inserted: number; unconfigured_jobs: number}
type Selection = Pick<Candidate,'id' | 'name' | 'job_id' | 'job_title'>
const fields = [
  ['skill','技能'], ['exp','经验'], ['edu','学历'], ['location','地域'], ['salary','薪资'],
] as const
const modes = {all:'全部记录',high:'高匹配记录',pending:'待沟通记录'}
const size = 12

export default function TalentSearch() {
  const { params, setPage, remember } = EPNav.use()
  const [jobId, setJobId] = useState(params.filterJobId || 0)
  const [mode, setMode] = useState(params.activeTab === 'high' || params.activeTab === 'pending' ? params.activeTab : 'all')
  const [query, setQuery] = useState(params.keyword || '')
  const [filter, setFilter] = useState(params.keyword || '')
  const [page, setPageNumber] = useState(params.listPage || 1)
  const [notice, setNotice] = useState('')
  const [problem, setProblem] = useState('')
  const [running, setRunning] = useState(false)
  const [detail, setDetail] = useState<number>()
  const [chat, setChat] = useState<Candidate>()
  const [selected, setSelected] = useState<Selection[]>([])
  const [comparing, setComparing] = useState(false)
  const runningRef = useRef(false)
  const auto = useRef(!!(params.autoCompare && params.filterJobId))
  useEffect(() => {
    remember?.({filterJobId:jobId,activeTab:mode,listPage:page,keyword:filter})
  }, [remember, jobId, mode, page, filter])

  useEffect(() => {
    if (query.trim() === filter) return
    const apply = () => {setNotice(''); setFilter(query.trim());setPageNumber(1);setDetail(undefined)}
    if (!query.trim()) { apply(); return }
    const timer = setTimeout(apply, 240)
    return () => clearTimeout(timer)
  }, [query, filter])

  const search = new URLSearchParams({page: String(page), size: String(size)})
  if (jobId) search.set('job_id',String(jobId))
  if (mode !== 'all') search.set('mode',mode)
  if (filter) search.set('keyword',filter)
  const {data, scope, loading, error, reload} = useHiringList<Results>('candidates?' + search)
  const top = useHiringReturn(!loading && !error && !!data?.candidates.length)
  const jobs = data?.jobs || []
  const job = jobs.find(j => j.id === jobId)
  const waiting = running || loading || query.trim() !== filter
  const blocked = data?.verification_required
  const total = data?.total ?? 0

  useEffect(() => {
    if (!data || loading || error) return
    if (page > 1 && !data.candidates.length) setPageNumber(Math.max(1, Math.ceil(data.total / size)))
    if (auto.current) {
      auto.current = false
      if (data.candidates.length > 1 && data.candidates.every(c => c.job_id === params.filterJobId)) {
        setSelected(data.candidates.slice(0,4))
        setComparing(true)
      }
    }
  }, [data, loading, error, page, params.filterJobId])

  function changeJob(id: number) {
    auto.current = false
    setJobId(id)
    setPageNumber(1)
    setDetail(undefined)
    setNotice('')
    setProblem('')
    if (id && selected.length && selected[0].job_id !== id) setSelected([])
  }

  async function run() {
    if (runningRef.current) return
    runningRef.current = true
    setRunning(true)
    setProblem('')
    setNotice('')
    try {
      const info = await hiringApi<Run>('run-match', {method:'POST'})
      setNotice(`匹配完成，共 ${info.total_matches} 条人岗记录，新增 ${info.inserted} 条。` +
        (info.unconfigured_jobs ? `另有 ${info.unconfigured_jobs} 个岗位未填写技能，已跳过。` : ''))
      setSelected([])
      setDetail(undefined)
      setPageNumber(1)
      reload()
    } catch (e) {
      setProblem(errorText(e))
    } finally {
      runningRef.current = false
      setRunning(false)
    }
  }

  function pick(c: Candidate) {
    setSelected(items => {
      if (items.some(v => v.id === c.id)) return items.filter(v => v.id !== c.id)
      if (items.length >= 10 || (items.length && c.job_id !== items[0].job_id)) return items
      return [...items,c]
    })
  }

  function reset() {
    setQuery('');setFilter('');setMode('all');changeJob(0)
  }

  const filtered = !!filter || mode !== 'all'
  const unavailable = !!jobId && !job && !!data && !loading && !error
  const canRun = !blocked && !unavailable && jobs.some(j => j.configured)
  return <section className="hire-page" ref={top}>
    <header className="hire-top">
      <h1>人才星</h1>
      {canRun && <button className="hire-btn solid" disabled={running || loading} onClick={run}>
        <RefreshCw size={16} className={running ? 'animate-spin' : ''}/>{running ? '匹配中…' : '重新匹配'}
      </button>}
    </header>
    {error && <LoadIssue error={error} retry={reload}/>}
    {error && !data && (!!jobId || filtered) && <button className="hire-btn" onClick={reset}>清空筛选</button>}
    {!data && loading && <p className="hire-empty" role="status">正在读取候选人…</p>}
    {data && (blocked ? <div className="hire-empty hire-list mt-5">
      <h2>完成企业核验后即可匹配人才</h2>
      <p className="hire-sub">可以先在岗位管理中准备岗位和技能要求。</p>
      <button className="hire-btn link" onClick={() => setPage('company',{activeTab:'verification'})}>前往企业核验</button>
    </div> : !jobs.length ? <div className="hire-empty hire-list mt-5">
      <p>还没有在招岗位，发布岗位后即可开始匹配。</p>
      <button className="hire-btn link" onClick={() => setPage('jobs')}>前往岗位管理</button>
    </div> : <>
      <div className="hire-tools">
        <select aria-label="筛选岗位" value={jobId} onChange={e=>changeJob(+e.target.value)}>
          <option value={0}>全部在招岗位</option>
          {unavailable && <option value={jobId} disabled>所选岗位已不在招聘中</option>}
          {jobs.map(j => <option key={j.id} value={j.id}>{j.title} · {j.configured ? j.count + ' 人' : '待补技能'}</option>)}
        </select>
        <select aria-label="筛选记录" value={mode} onChange={e=>{setMode(e.target.value); setPageNumber(1); setDetail(undefined)}}>
          {Object.entries(modes).map(([v,t]) => <option key={v} value={v}>{t}</option>)}
        </select>
        <label className="hire-search">
          <Search size={17}/>
          <LiveSearchInput type="search" maxLength={100} value={query} aria-label="搜索候选人代号、岗位或匹配技能" placeholder="搜索代号、岗位或匹配技能"
            onValueChange={setQuery}/>
        </label>
      </div>
      <div className="hire-result-state">
        <span className="hire-sub" role={problem ? 'alert' : 'status'}>
          {problem || (running ? '正在更新全部在招岗位…' : waiting ? '正在更新筛选结果…' : notice || `${total} 条匹配记录 · 按岗位推荐度排序`)}
        </span>
        {notice || problem ? <button className="hire-btn" aria-label="收起提示" onClick={() => {setNotice('');setProblem('')}}><X size={16}/></button> :
          (jobId !== 0 || filtered) && <button className="hire-btn" onClick={reset}>清空筛选</button>}
      </div>
      {total > 0 && <div className="hire-selected" data-active={!!selected.length} aria-label="同岗对比">
        {selected.length ? <>
          <span className="hire-sub" title={selected[0].job_title}>已选 {selected.length}/10 · {selected[0].job_title}</span>
          <div className="hire-actions">
            {!jobId && <button className="hire-btn" onClick={()=>changeJob(selected[0].job_id)}>仅看同岗</button>}
            <button className="hire-btn" onClick={() => setSelected([])}>清空选择</button>
            <button className="hire-btn solid" disabled={waiting || !!error || selected.length < 2} onClick={()=>setComparing(true)}>
              {selected.length < 2 ? '再选 1 人对比' : `对比 ${selected.length} 人`}
            </button>
          </div>
        </> : <span className="hire-sub">选择同一岗位的 2–10 人即可对比</span>}
      </div>}
      {!error && <div className="hire-list" aria-busy={waiting}>
        {!total && <div className="hire-empty">
          {unavailable ? <>
            <p>所选岗位已不在招聘中。可切换到其他在招岗位，保留当前搜索条件。</p>
            <button className="hire-btn" onClick={() => changeJob(0)}>在全部岗位中查找</button>
          </> : filtered ? <><p>没有符合筛选条件的记录</p><button className="hire-btn" onClick={reset}>查看全部</button></> :
          !canRun || (jobId && !job?.configured) ? <>
            <p>{job ? '该岗位尚未填写技能，补充后即可匹配。' : '请先为在招岗位补充技能要求。'}</p>
            <button className="hire-btn" onClick={() => setPage('jobs', {selectedJobId: job?.id})}>前往岗位管理</button>
          </> : <p>{notice ? '暂无技能匹配的候选人，可调整岗位要求后再次匹配。' : '暂时没有匹配记录。点击「重新匹配」更新在招岗位的候选人。'}</p>}
        </div>}
        <div inert={waiting} key={scope}>
          {data.candidates.map(c => {
            const open = detail === c.id
            const picked = selected.some(x=>x.id === c.id)
            const other = !!selected.length && selected[0].job_id !== c.job_id
            return <article className="hire-row hire-person" key={c.id} data-picked={picked} aria-label={c.name}>
              <div className="hire-top">
                <div className="hire-identity">
                  <button className="hire-name hire-expand" onClick={()=>setDetail(open ? undefined : c.id)}
                    aria-expanded={open} aria-controls={open ? `person-${c.id}` : undefined}>
                    {c.name} <ChevronDown size={16} className="transition-transform" style={{transform:open?'rotate(180deg)':'none'}}/>
                  </button>
                  <p className="hire-sub">{c.job_title}</p>
                </div>
                <div className="hire-fit"><strong>{c.match ?? '—'}</strong><span>匹配分</span></div>
                <button className={`hire-btn ${picked ? 'link':''}`} aria-pressed={picked}
                  disabled={other || (!picked && selected.length >= 10)} onClick={()=>pick(c)}>
                  {picked && <Check size={16} className="xt-check-icon"/>}
                  {picked ? '已选' : other ? '仅限同岗' : '加入对比'}
                </button>
              </div>
              <div className="hire-tags">{c.skills.map(s => <span key={s}>{s}</span>)}</div>
              {open && <div id={`person-${c.id}`} className="hire-details xt-pop">
                <div className="hire-dims">{fields.map(([k,t]) => <div key={k}>
                  <p className="hire-sub">{t}</p><b>{c.match_breakdown[k] ?? '—'}</b>
                  <div className="hire-meter"><i className="xt-measure" style={{transform:`scaleX(${(c.match_breakdown[k]||0)/100})`}}/></div>
                </div>)}</div>
                <div className="hire-top"><p className="hire-sub">岗位推荐度 {c.recommendation_score}，仅用于排序。初筛只展示与岗位相符的技能。</p>
                  {c.match_status === 'rejected' ? <span>已拒绝</span> :
                    <button className="hire-btn link" onClick={()=>setChat(c)}><Mail size={16}/>{c.match_status === 'communicating' ? '继续沟通':'发起沟通'}</button>}
                </div>
              </div>}
            </article>
          })}
        </div>
      </div>}
      <Pager page={page} total={total} size={size} busy={waiting} change={n => {
        setPageNumber(n);setDetail(undefined);top.current?.scrollIntoView({block:'start'})
      }}/>
    </>)}
    {chat && <ChatDialog open matchRecordId={chat.id} candidate={chat} onClose={()=>{setChat(undefined); reload()}}/>}
    {comparing && <Comparison selected={selected} onClose={() => setComparing(false)}/>}
  </section>
}

type CompareData = {
  candidates: Candidate[]
  skill_analysis: {common:string[]; unique:Record<number,string[]>}
}

type Analysis = {
  overall_summary: string
  ranking: Array<{
    candidate_name: string; candidate_id: number; strengths: string[]; weaknesses: string[];
    risks: string[]; recommendation: string
  }>
  key_insights: string[]
}

function Comparison({selected, onClose}: {selected:Selection[]; onClose:()=>void}) {
  const [data, setData] = useState<CompareData>()
  const [issue, setIssue] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [tab, setTab] = useState('overview')
  const [report, setReport] = useState<Analysis>()
  const [generating, setGenerating] = useState(false)
  const [warning, setWarning] = useState('')
  const active = useRef<AbortController | null>(null)
  const body = JSON.stringify({ids:selected.map(c => c.id)})
  useEffect(() => {
    const abort = new AbortController()
    const {signal} = abort
    setIssue('')
    hiringApi<CompareData>('candidates/compare',{method:'POST',body,signal})
      .then(d=>{if(!signal.aborted)setData(d)})
      .catch(e=>{if(!signal.aborted)setIssue(errorText(e))})
    return () => {abort.abort(); active.current?.abort()}
  },[body, attempt])
  async function analyze() {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    const {signal} = controller
    setGenerating(true)
    setWarning('')
    try {
      const result = await hiringApi<Analysis>('candidates/deep-compare',{method:'POST', body, signal})
      if (!signal.aborted) setReport(result)
    } catch (e) {
      if (!signal.aborted) setWarning(errorText(e))
    } finally {
      if (active.current === controller) {
        active.current = null
        if (!signal.aborted) setGenerating(false)
      }
    }
  }
  return <Panel title={`候选人对比 · ${selected.length} 人`} onClose={onClose} wide>
    {issue ? <LoadIssue error={issue} retry={()=>setAttempt(n=>n+1)}/> :
      !data ? <p className="hire-empty" role="status">正在对比同一岗位的要求…</p> :
      <div className="hire-body">
        <div className="hire-top">
          <p className="hire-sub">{selected[0].job_title}</p>
          <div role="group" aria-label="对比视图" className="hire-actions">
            {[['overview','匹配维度'],['skills','技能差异'],['ai','AI 分析']].map(([key,label]) =>
              <button className={`hire-btn ${tab===key?'link':''}`} key={key} aria-pressed={tab===key} onClick={()=>setTab(key)}>{label}</button>)}
          </div>
        </div>
        <div className="min-w-0 xt-stat" key={tab}>
          {tab === 'overview' && <CompareStudio candidates={data.candidates}/>}
          {tab === 'skills' && <>
            <p className="mb-4">共同匹配的技能 · {data.skill_analysis.common.join('、') || '暂无'}</p>
            <div className="hire-list">{data.candidates.map(c => <div className="hire-row" key={c.id}>
              <div className="hire-identity"><b>{c.name}</b>
                <div className="hire-tags">{c.skills.map(s => <span key={s}>{s}</span>)}</div></div>
              <p className="hire-sub">仅该候选人匹配 · {data.skill_analysis.unique[c.id]?.join('、') || '无'}</p>
            </div>)}</div>
          </>}
          {tab === 'ai' && (report ? <div className="space-y-3">
            <p>{report.overall_summary}</p>
            {report.ranking.map(item => <details key={item.candidate_id} className="hire-list p-4">
              <summary className="cursor-pointer font-semibold">{item.candidate_name}</summary>
              <div className="mt-3 space-y-2">
                {!!item.strengths?.length && <p>匹配优势 · {item.strengths.join('、')}</p>}
                {!!item.weaknesses?.length && <p>差异 · {item.weaknesses.join('、')}</p>}
                {!!item.risks?.length && <p>待核实 · {item.risks.join('、')}</p>}
                <p>建议提问 · {item.recommendation}</p>
              </div>
            </details>)}
            {report.key_insights?.map((t,i)=><p key={i}>{t}</p>)}
            <p className="hire-sub">仅展示当前岗位匹配到的技能，未提及的经历可在面试时核实。</p>
          </div> : <div className="hire-empty">
            <p className="mb-3">仅向模型提供岗位要求、候选人临时代号、匹配技能和分数。</p>
            {warning && <p className="hire-issue" role="alert">{warning}</p>}
            <button className="hire-btn solid" disabled={generating} onClick={analyze}>
              {generating ? '正在分析，可先查看其他维度…' : warning ? '重试':'开始分析'}
            </button>
          </div>)}
        </div>
      </div>}
  </Panel>
}
