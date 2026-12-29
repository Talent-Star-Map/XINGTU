import { useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import ReviewModule from '../../components/admin/ReviewModule'
import { LoadIssue, Panel } from '../../components/Management'
import LeavePrompt, { type LeaveGuard } from '../../components/LeavePrompt'
import { errorText, requestData, useList } from '../../lib/management'

type Report = {
  scope: {postings:number; sources:number; descriptions:number; sample_limit:number; max_bytes:number}
  cross_validation: {total_skills:number; verified:number; unconfirmed:number; details: Record<string,string[]>}
  data_noise:{filtered_tags:number}
  plagiarism:{total_pairs:number; pairs:{jd_a:number; jd_b:number; title_a:string; title_b:string; company_a:string; company_b:string; similarity:number}[]}
  inflation:{total_flagged:number; jobs:{jd_id:number; title:string; skill_count:number; group_mean:number}[]}
}
const tabs = {sample:'招聘样本',review:'图谱审核',bench:'标注集测评'}
const percent = (part:number) => (100*part).toFixed(1)+'%'

export default function QualityDashboard({beforeLeave,startReview}: {beforeLeave?:LeaveGuard;startReview?:boolean}) {
  const [tab,setTab] = useState<keyof typeof tabs>(startReview?'review':'sample')
  const [visited,setVisited] = useState(false)
  const publish = useRef(false)
  return <div className="hire-page">
    <header className="hire-top"><h1>数据质检</h1></header>
    <div className="hire-tabs" aria-label="质检任务">
      {(Object.keys(tabs) as (keyof typeof tabs)[]).map(key=>
        <button key={key} aria-pressed={tab===key} onClick={async()=>{
          if (key===tab || publish.current) return
          publish.current = true
          const allow = !beforeLeave?.current || await beforeLeave.current()
          publish.current = false
          if (!allow) return
          if (key==='bench') setVisited(true)
          setTab(key)
        }}>{tabs[key]}</button>)}
    </div>
    {tab==='sample' && <Sample/>}
    {tab==='review' && <ReviewModule beforeLeave={beforeLeave}/>}
    {visited && <div hidden={tab!=='bench'}><Bench active={tab==='bench'} beforeLeave={beforeLeave}/></div>}
  </div>
}

function Sample() {
  const {data,loading,error,reload} = useList<Report>('quality/report?summary=true')
  const cross = data?.cross_validation
  const pairs = data?.plagiarism
  const flags = data?.inflation
  return <section aria-busy={loading}>
    <div className="hire-top">
      <h2>有原始链接的招聘记录</h2>
      <button className="hire-btn" disabled={loading} onClick={reload}><RefreshCw size={16}/>{loading?'读取中…':'刷新'}</button>
    </div>
    {error && <LoadIssue error={error} retry={reload}/>}
    {data && cross && pairs && flags && <>
      <p className="hire-sub mt-2 mb-5">
        {error?'上次读取的数据 · ':''}共 {data.scope.postings.toLocaleString()} 条，已排除推测岗位。统计最多延迟 30 秒。
      </p>
      <div className="grid gap-4 lg:grid-cols-2 items-start">
        <section className="hire-list p-5 space-y-4">
          <h3 className="font-semibold">技能来源</h3>
          <div className="grid grid-cols-2 gap-3">
            <Summary number={cross.verified} label="至少两个来源"/>
            <Summary number={cross.unconfirmed} label="仅一个来源"/>
          </div>
          <p className="hire-sub">{data.scope.sources<2?'可比较的来源不足两个，暂无法交叉核对。':
            `${data.scope.sources} 个来源中的技能标签合并后共 ${cross.total_skills} 项。`}
            {data.data_noise.filtered_tags>0 && `另有 ${data.data_noise.filtered_tags.toLocaleString()} 个标签未被技能词典收录。`}</p>
          {!!cross.total_skills && <details>
            <summary className="cursor-pointer py-2">查看技能与来源</summary>
            <dl className="mt-3 space-y-3 text-sm">{Object.entries(cross.details).sort((a,b)=>b[1].length-a[1].length)
              .map(([skill,sources])=><div className="flex flex-wrap gap-2 justify-between" key={skill}>
                <dt className="font-medium">{skill}</dt><dd className="hire-sub">{sources.join('、')}</dd>
              </div>)}</dl>
          </details>}
        </section>
        <section className="hire-list p-5 space-y-4">
          <h3 className="font-semibold">近期岗位描述</h3>
          <div className="grid grid-cols-2 gap-3">
            <Summary number={pairs.total_pairs} label="相似文本对"/>
            <Summary number={flags.total_flagged} label="技能数偏高的岗位"/>
          </div>
          <p className="hire-sub">按采集时间抽取最近 {data.scope.descriptions} 条有正文的记录，最多 {data.scope.sample_limit} 条，单篇不超过 {data.scope.max_bytes.toLocaleString()} 字节。</p>
          <p className="hire-sub">相似度达到 90% 时提示复核，企业复用模板也会命中。技能数按职位名称前四个字分组，超过组均值两个标准差时提示复核。</p>
          {pairs.total_pairs>0 && <details><summary className="cursor-pointer py-2">相似文本示例（{pairs.pairs.length} 对）</summary>
            {pairs.pairs.map(p=><div className="pt-3 text-sm" key={p.jd_a+'-'+p.jd_b}>
              <strong>{percent(p.similarity)} 相似</strong>
              <p>{p.title_a} · {p.company_a||'未标明企业'}</p><p>{p.title_b} · {p.company_b||'未标明企业'}</p>
            </div>)}
          </details>}
          {flags.jobs.map(job=><p key={job.jd_id}>{job.title} · {job.skill_count} 项技能，组均值 {job.group_mean} 项</p>)}
        </section>
      </div>
    </>}
  </section>
}

function Summary({number,label,unit=''}:{number:number;label:string;unit?:string}) {
  return <div><strong className="block text-2xl tabular-nums">{number.toLocaleString()}{unit}</strong><span className="hire-sub">{label}</span></div>
}

const tests = {
  jd:['岗位技能提取','accuracy-test'],
  resume:['简历技能提取','resume-test'],
  match:['技能匹配基线','match-test'],
}
type Kind = keyof typeof tests
type Result = {
  total_pairs:number; correct_count:number; avg_error:number; accuracy:number
  total_samples:number; avg_precision:number; avg_f1:number; avg_recall:number; methods:Record<string,number>
  requested_ai:boolean; literal_labels:number; label_count:number
}
class TestError extends Error {}

async function runModel(kind:Kind, signal:AbortSignal, show:(n:string)=>void) {
  const r = await fetch('/api/quality/model-test/'+kind+'?confirmed=true',{method:'POST',signal})
  if (!r.ok || !r.body) {
    const body = await r.json().catch(()=>null)
    throw new TestError(typeof body?.detail==='string'?body.detail:'无法启动模型测评，请检查模型配置。')
  }
  const decoder = new TextDecoder()
  const reader = r.body.getReader()
  let buffer = '', result:Result|undefined
  try {
    while (true) {
      const {done,value} = await reader.read()
      if (done) break
      buffer += decoder.decode(value,{stream:true})
      const lines = buffer.split('\n')
      buffer = lines.pop()||''
      for (const line of lines) {
        if (!line.trim()) continue
        const current = JSON.parse(line)
        if (current.error) throw new TestError(current.error)
        if (current.data) result=current.data
        else if (!signal.aborted) show(current.done+' / '+current.total)
      }
    }
  } finally { await reader.cancel().catch(()=>{}) }
  if (!result) throw new TestError('测评中断，未生成完整结果。')
  return result
}

function Bench({active,beforeLeave}: {active:boolean;beforeLeave?:LeaveGuard}) {
  const [results,setResults] = useState<Partial<Record<Kind,Result>>>({})
  const [info,setInfo] = useState<Partial<Record<Kind,string>>>({})
  const [running,setRunning] = useState<Kind>()
  const [confirm,setConfirm] = useState<Kind>()
  const [progress,setProgress] = useState('')
  const work = useRef<AbortController|null>(null)
  const billable = useRef(false)
  function cancel() {
    work.current?.abort()
    work.current = null
    setRunning(undefined)
    if (running) setInfo(prev=>({...prev,[running]:'已停止本次测评。'+(billable.current?'已发出的模型请求可能计费。':'')}))
  }
  useEffect(()=>()=>{work.current?.abort()},[])
  useEffect(()=>{if (!active && work.current) cancel()},[active])
  async function run(kind:Kind,useAI=false) {
    if (work.current) return
    const c = new AbortController()
    work.current=c
    billable.current=useAI
    setRunning(kind); setProgress('测评中…')
    setInfo(current=>({...current,[kind]:''}))
    setConfirm(undefined)
    try {
      const result = useAI?await runModel(kind,c.signal,setProgress):
        await requestData<Result>('quality/'+tests[kind][1],{signal:c.signal})
      if (!c.signal.aborted) setResults(prev=>({...prev,[kind]:result}))
    } catch (e) {
      if (!c.signal.aborted) setInfo(prev=>({...prev,[kind]:e instanceof TestError?e.message:errorText(e)}))
    } finally {
      if (work.current===c) {work.current=null;setRunning(undefined)}
    }
  }
  return <section>
    <h2 className="text-lg font-semibold">固定标注集测评</h2>
    <p className="hire-sub mt-2 mb-5">本地测评只用规则，不调用模型。各项结果仅代表随系统提供的测试样本。</p>
    <div className="grid gap-4 lg:grid-cols-3">
      {(Object.keys(tests) as Kind[]).map(key=>{
        const r=results[key]
        const busy=running===key
        const note=info[key]
        return <section className="hire-list p-5 flex flex-col gap-3" key={key}>
          <h3 className="font-semibold">{tests[key][0]}</h3>
          <p className="hire-sub">{key==='match'?'按岗位技能覆盖率 60% 和个人技能利用率 40% 计分。此项仅测技能重合，与求职端综合推荐分开评估。':
            '每份样本的提取结果与标注技能逐项对照，再按样本取平均。每个同义词只匹配一次。'}</p>
          {r && <div className="space-y-2 text-sm leading-6">
            <p className="hire-sub">{busy || note?'上次完成 · ':''}{r.requested_ai?'模型与规则':'本地规则'}</p>
            <Summary number={r.accuracy} unit="%" label={key==='match'?'误差小于 0.1 的配对占比':'平均精确率'}/>
            {key==='match'?<p>{r.correct_count} / {r.total_pairs} 组，平均绝对误差 {r.avg_error}</p>:<>
              <p>{r.total_samples} 份 · 召回率 {percent(r.avg_recall)} · F1 {percent(r.avg_f1)}</p>
              {r.requested_ai && <p>含模型结果 {(r.methods.deepseek||0)+(r.methods['llm+rule']||0)} 份，纯规则 {(r.methods.rule||0)+(r.methods.rule_based||0)} 份。</p>}
              {!!r.methods.failed && <p>解析失败 {r.methods.failed} 份，按零分计入。</p>}
              <p className="hire-sub">共 {r.label_count} 个标注，其中 {r.literal_labels} 个能在原文中直接找到同名文字。召回率按全部标注计算。</p>
            </>}
          </div>}
          {note && <p role="status" className="text-sm">{note}</p>}
          <div className="hire-actions mt-auto">
            {busy ? <><span className="text-sm tabular-nums" role="status">{progress}</span>
              <button className="hire-btn" onClick={cancel}>停止测评</button></>:<>
              <button className="hire-btn link" disabled={!!running} onClick={()=>run(key)}>{r?'重新测评':'本地测评'}</button>
              {key!=='match' && <button disabled={!!running} className="hire-btn" onClick={()=>setConfirm(key)}>使用模型</button>}
            </>}
          </div>
        </section>
      })}
    </div>
    {confirm && <Panel title={'使用模型测评'+tests[confirm][0]} onClose={()=>setConfirm(undefined)}>
      <div className="hire-body">将逐份向已配置的快速模型发送测试集中的{confirm==='jd'?'岗位标题与描述':'简历文本'}，每份可能产生一次调用费用。请先确认这些样本可以交给服务商处理。测评过程中可以停止后续请求。</div>
      <footer className="hire-footer hire-actions end">
        <button className="hire-btn" onClick={()=>setConfirm(undefined)}>取消</button>
        <button className="hire-btn solid" onClick={()=>run(confirm,true)}>确认调用模型</button>
      </footer>
    </Panel>}
    <LeavePrompt guard={beforeLeave} active={active && !!running && billable.current}
      stay="继续测评" leave="停止并离开" title="停止模型测评？">离开后会停止后续调用，已发出的请求仍可能计费。</LeavePrompt>
  </section>
}
