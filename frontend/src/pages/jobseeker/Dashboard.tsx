import { selectedMatchSkills, useMatchSession } from '../../lib/matchSession'
import { useState, useEffect } from 'react'
import { targetFromHistory, remainingSkills, groupMissingSkills } from '../../lib/learningPhases'
import { ArrowRight, ArrowUpRight, BookOpen, BriefcaseBusiness, ChartNoAxesCombined, ChevronRight, FilePenLine, Files, MessagesSquare, Network, Upload, Video } from 'lucide-react'
import { draftUrl, importUrl, resumeUrl } from '../../lib/resumeLinks'
import { JSNav } from '../../lib/NavContext'
import { useLearning } from '../../lib/LearningContext'
import StatsCounter from '../../components/ui/StatsCounter'

import './dashboard.css'

/** 安全地将各种日期格式转为时间戳 */
function toTimestamp(v: unknown): number {
  if (typeof v === 'number') return v
  if (typeof v === 'string' && v) {
    const t = new Date(v).getTime()
    if (!isNaN(t)) return t
  }
  return 0
}

/** 格式化时间戳为友好日期 */
function fmtDate(ts: number): string {
  if (!ts) return ''
  const d = new Date(ts)
  const now = new Date()
  const diff = now.getTime() - d.getTime()
  if (diff < 60_000) return '刚刚'
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86400_000) return `${Math.floor(diff / 3600_000)} 小时前`
  if (diff < 604800_000) return `${Math.floor(diff / 86400_000)} 天前`
  return d.toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' })
}

export default function Dashboard() {
  const session = useMatchSession()
  const { setPage } = JSNav.use()
  const { recentResumeId, masteredSkills, skillsLoading, skillsError, refreshSkills,
    diagnosisHistory, historyCount, historyError, refreshHistory } = useLearning()
  const history = diagnosisHistory.slice(0, 3)
  const [selectionError, setSelectionError] = useState('')
  const [totalJobs, setTotalJobs] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [reload, setReload] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    let disposed = false
    const timeout = window.setTimeout(() => controller.abort(), 15000)
    setLoading(true)
    setLoadError('')
    void (async () => {
      try {
        const response = await fetch('/api/jobs/stats', { signal: controller.signal })
        const result = await response.json()
        const count = result.data?.total
        if (!response.ok || !result.success || typeof count !== 'number' || !Number.isFinite(count) || count < 0) {
          throw new Error('岗位统计暂时不可用')
        }
        if (!disposed) setTotalJobs(count)
      } catch {
        if (!disposed) setLoadError('岗位统计加载失败，请重试')
      } finally {
        window.clearTimeout(timeout)
        if (!disposed) setLoading(false)
      }
    })()
    return () => { disposed = true; controller.abort(); window.clearTimeout(timeout) }
  }, [reload])

  const latest = history[0]
  const gaps = latest?.skills?.miss || []
  const targets = Object.values(groupMissingSkills(gaps)).flat()
  const remaining = remainingSkills(gaps, masteredSkills)
  const loadingTools = (historyCount === null || skillsLoading) && !skillsError && !historyError
  const pending = loadingTools || !!skillsError || !!historyError
  const completed = targets.length - remaining.length
  const learningPercent = targets.length ? Math.round(completed / targets.length * 100) : 0
  const target = targetFromHistory(latest)
  const title = latest?.job_title?.trim()
  const [custom] = useState(() => selectedMatchSkills(session))
  const known = custom ?? [...masteredSkills]
  const focus = remaining.slice(0, 3).map(item => item.skill).join('、')
  const canLearn = !!target && (!!targets.length || !latest.miss_count)
  const needsSkills = !pending && !latest && !known.length
  const showResume = skillsError || skillsLoading ? undefined : recentResumeId
  const browse = () => setPage('match', {matchMode:'browse'})
  const readyToPractice = !!(latest && !pending && canLearn && !remaining.length)
  const interview = () => setPage('interview', title ? {
    interviewRole: title,
    interviewPosting: latest.job_id > 0 ? { id: latest.job_id, company: latest.job_company } : undefined,
  } : undefined)

  function handleClickDiagnosis(item: typeof latest) {
    const target = targetFromHistory(item)
    if (!target) { browse(); return }
    if (!session.setItem('jt_learning_target', JSON.stringify(target))) {
      setSelectionError('无法记录学习目标，请检查浏览器存储权限。')
      return
    }
    setPage('learning')
  }

  return (
    <div className="seeker-desk">
      <header>
        <h1>个人工作台</h1>
        <button onClick={() => setPage('resume-center')}><Files size={17}/>简历中心<ChevronRight size={15}/></button>
      </header>

      <div className="desk-hero">
        <section className="desk-focus">
          {skillsError || historyError ? <>
            <h2>部分求职资料暂未同步</h2>
            {skillsError && <p role="alert">{skillsError} <button onClick={() => void refreshSkills()}>重试技能</button></p>}
            {historyError && <p role="alert">{historyError} <button onClick={() => void refreshHistory()}>重试诊断记录</button></p>}
            <p>仍可浏览岗位或打开简历中心。</p>
          </> : pending ? <p role="status" className="desk-pending">正在读取你的技能和诊断记录…</p>
          : latest ? <>
            <div className="desk-kicker">最近诊断 <span>{fmtDate(toTimestamp(latest.created_at))}</span></div>
            <h2>{title || '最近一次岗位诊断'}</h2>
            <p>{latest.job_company && latest.job_company + ' · '}当时匹配得分 {latest.overall} 分</p>
            {targets.length ? <>
              <div className="desk-progress">
                <p>已补齐 {completed} / {targets.length} 项技能</p>
                <div className="desk-track" role="progressbar" aria-label="最近诊断待补技能的学习进度"
                  aria-valuemin={0} aria-valuemax={100} aria-valuenow={learningPercent}>
                  <div className="xt-measure" style={{transform:'scaleX(' + learningPercent / 100 + ')'}}/>
                </div>
                <span>{learningPercent}%</span>
              </div>
              {focus && <p>优先练习 <b>{focus}</b></p>}
            </> : <p>{canLearn ? '没有待补技能，可以用项目经历练习面试。' : '这条记录缺少技能明细，可以重新诊断。'}</p>}
            <div className="desk-actions">
              {canLearn ? <button className={remaining.length ? 'desk-main' : ''} onClick={() => handleClickDiagnosis(latest)}>
                <BookOpen size={17}/>进入学习
              </button> : <button className="desk-main" onClick={browse}>重新诊断</button>}
              {readyToPractice && <button className="desk-main" onClick={interview}><Video size={17}/>练习面试</button>}
              {title && <a href={draftUrl(title)}><FilePenLine size={17}/>为该岗位起草简历</a>}
            </div>
          </> : needsSkills ? <>
            <h2>{showResume ? '给简历补上你的技能' : '从一份简历开始'}</h2>
            <p>{showResume ? '写下在课程、实习或项目中用过的技能，再去对照岗位要求。'
              : '导入后会保留原件，另建一份可编辑的简历。也可以只填目标岗位和技能，先写一份草稿。'}</p>
            <div className="desk-actions">
              {showResume ? <a href={resumeUrl(showResume)} className="desk-main"><FilePenLine size={17}/>继续编辑</a>
                : <a href={importUrl} className="desk-main"><Upload size={17}/>导入简历</a>}
              <a href={draftUrl()}>从头起草 <ArrowRight size={16}/></a>
            </div>
          </> : <>
            <h2>用{custom ? '上次选择的' : '已有的'} {known.length} 项技能找岗位</h2>
            <p>{custom ? '临时选择' : '已记录'} <b>{known.slice(0, 4).join('、')}{known.length > 4 ? ' 等' : ''}</b>。选一个目标岗位，查看匹配项和待补技能。</p>
            <div className="desk-actions">
              <button className="desk-main" onClick={() => setPage('match',{matchMode:'recommend'})}>匹配岗位 <ArrowRight size={17}/></button>
              <button onClick={() => setPage('my-skill-graph')}>查看能力图谱</button>
            </div>
          </>}
          {selectionError && <p role="alert">{selectionError}</p>}
        </section>
        <section aria-label="岗位探索" className="desk-explore">
          <button onClick={browse}>
            <BriefcaseBusiness/><span>浏览全部岗位</span><ChevronRight size={17}/>
          </button>
          <div className="desk-catalog">
            {loadError ? <p role="status">岗位统计暂不可用 <button onClick={() => setReload(n => n + 1)} disabled={loading}>重试</button></p>
              : totalJobs === null ? <p role="status">正在读取岗位数量…</p>
              : <>已收录 <strong><StatsCounter value={totalJobs}/></strong> 个岗位</>}
          </div>
          <div>
            <button onClick={() => setPage('skill-graph')}><Network size={17}/>岗位图谱</button>
            <button onClick={() => setPage('trend')}><ChartNoAxesCombined size={17}/>趋势洞察</button>
          </div>
        </section>
      </div>

      <h2>求职工具</h2>
      <div className="desk-tools">
        {loadingTools ? <div className="desk-await" aria-hidden="true"/> : showResume && !needsSkills
          ? <a href={resumeUrl(showResume)} className="xt-interactive">
              <FilePenLine/><span>继续编辑<small>打开最近修改的简历</small></span><ChevronRight/>
            </a>
          : <button onClick={() => setPage('learning')} className="xt-interactive">
              <BookOpen/><span>学习路径<small>按阶段练习岗位技能</small></span><ChevronRight/>
            </button>}
        <button onClick={() => setPage('ai-chat')} className="xt-interactive">
          <MessagesSquare/><span>智能助手<small>分析经历、准备投递</small></span><ChevronRight/>
        </button>
        {loadingTools ? <div className="desk-await" aria-hidden="true"/> : readyToPractice
          ? <button onClick={() => setPage('my-skill-graph')} className="xt-interactive">
              <Network/><span>能力图谱<small>回看掌握的技能和经历</small></span><ChevronRight/>
            </button>
          : <button onClick={interview} className="xt-interactive">
              <Video/><span>模拟面试<small>{title ? '带入最近诊断的岗位' : '选择岗位，练习回答'}</small></span><ChevronRight/>
            </button>}
      </div>

      {latest && !pending && <>
        <h2>诊断记录 <small>共 {historyCount} 次，显示最近 {history.length} 次</small></h2>
        <div className="desk-recent">
          {history.map(item => <button key={item.id} onClick={() => handleClickDiagnosis(item)}>
            <span><b>{item.job_title || '岗位诊断'}</b><small>{[item.job_company,fmtDate(toTimestamp(item.created_at))].filter(Boolean).join(' · ')}</small></span>
            <span>{item.overall} 分</span><span>{targetFromHistory(item) ? '学习路径' : '重新诊断'} <ArrowUpRight size={16}/></span>
          </button>)}
        </div>
        {!readyToPractice && <button className="desk-skills" onClick={() => setPage('my-skill-graph')}>我的技能 · {masteredSkills.size} 项 <ChevronRight size={16}/></button>}
      </>}
    </div>
  )
}
