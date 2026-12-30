import { useMatchVisit } from '../../lib/useMatchVisit'
import { useMatchSession } from '../../lib/matchSession'
import { useState, useEffect } from 'react'
import { ArrowLeft, MapPin, Building, Clock, Target, BookOpen, AlertCircle, Loader2, Database } from 'lucide-react'
import { JSNav } from '../../lib/NavContext'
import ApplyJobCard from '../../components/apply/ApplyJobCard'

interface JobDetailData {
  id: number
  title: string
  company: string
  salary: string
  location: string
  experience?: string
  education?: string
  skills: string[]
  description?: string
  requirements?: string[]
  responsibilities?: string[]
  benefits?: string[]
  collected_at?: string
  source?: string
  has_source_link?: boolean
}

const NOT_PROVIDED = '未标注'

export default function JobDetail() {
  const session = useMatchSession()
  const { initial } = useMatchVisit(session, 'job-detail')
  const { setPage } = JSNav.use()
  const [job, setJob] = useState<JobDetailData | null>(null)
  const [loading, setLoading] = useState(true)
  const [skills, setSkills] = useState<string[]>([])

  const [preview, setPreview] = useState('')
  const [review, setReview] = useState(false)
  const [notice, setNotice] = useState('')
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    let active = true
    const timeout = window.setTimeout(() => controller.abort(), 12000)
    setLoading(true)
    setNotice('')
    void (async () => {
      try {
        const summary = JSON.parse(initial?.jt_job_detail || 'null')
        if (!summary?.id) return
        setJob(summary)
        if (summary.reviewAt) {
          const previous = JSON.parse(session.getItem('jt_diagnosis_result') || 'null')
          setReview(!!history.state?.xtReturnToDiagnosis || (previous?.timestamp === summary.reviewAt && previous?.job?.id === summary.id))
        }
        setPreview(summary.resumePreview?.job?.id === summary.id ? JSON.stringify(summary.resumePreview) : '')
        const selected = JSON.parse(initial?.jt_diagnosis_skills || '[]')
        setSkills(Array.isArray(selected) ? selected : [])
        const r = await fetch(`/api/jobs/${summary.id}`, { signal: controller.signal })
        if (!active) return
        if (r.status === 404) { setNotice('该岗位已下线'); return }
        const d = await r.json()
        if (!r.ok || !d.success || !d.data) throw new Error()
        if (active) setJob(d.data)
      } catch {
        if (active) setNotice('暂时无法加载详情，已保留岗位摘要。')
      } finally {
        window.clearTimeout(timeout)
        if (active) setLoading(false)
      }
    })()
    return () => { active = false; controller.abort(); window.clearTimeout(timeout) }
  }, [session, refresh, initial])

  const handleDiagnose = () => {
    if (!job || skills.length === 0) return
    const saved = preview
      ? session.setItem('jt_diagnosis_result', preview)
      : session.setItem('jt_diagnosis_job', JSON.stringify(job))
        && session.setItem('jt_diagnosis_skills', JSON.stringify(skills))
    if (!saved) { setNotice('无法保留岗位，请检查浏览器存储权限。'); return }
    if (!preview) session.removeItem('jt_diagnosis_result')
    setPage('diagnosis')
  }

  if (!job && loading) return <div role="status" className="p-6 text-sm">正在读取岗位…</div>
  if (!job) return (
    <div className="max-w-[1400px] mx-auto px-6 py-12">
      <div className="rounded-2xl border p-8 text-center max-w-md mx-auto" style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}>
        <AlertCircle className="h-10 w-10 mx-auto mb-3" style={{ color: 'var(--color-outline)' }} />
        <p className="text-sm font-medium mb-4" style={{ color: 'var(--color-on-surface-variant)' }}>{initial ? '未选择岗位' : '上次查看的岗位记录已过期，请重新选择。'}</p>
        <button onClick={() => setPage('match')} className="px-4 py-2 rounded-lg text-xs font-semibold text-[var(--color-on-primary)]" style={{ background: 'var(--color-primary)' }}>返回岗位列表</button>
      </div>
    </div>
  )

  return (
    <div className="max-w-[1400px] mx-auto px-6 py-8">
      <button onClick={() => {
        if (review && history.state?.xtReturnToDiagnosis && history.length > 1) history.back()
        else setPage(review ? 'diagnosis' : 'match')
      }} className="flex items-center gap-1 text-sm font-medium mb-6" style={{ color: 'var(--color-on-surface-variant)' }}>
        <ArrowLeft className="h-4 w-4" /> {review ? '返回诊断结果' : '返回岗位列表'}
      </button>

      {notice && <p role="status" className="mb-4 text-sm">{notice}
        <button className="ml-2 underline" onClick={() => setRefresh(n => n + 1)}>重试</button>
      </p>}

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_320px] gap-6 [overflow-wrap:anywhere]">
        {/* 主内容 */}
        <div className="space-y-6">
          {/* 头部 */}
          <div className="rounded-2xl border p-6" style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}>
            <h1 className="text-xl font-bold" style={{ color: 'var(--color-on-surface)' }}>{job.title}</h1>
            <div className="flex flex-wrap items-center gap-4 mt-3 text-sm" style={{ color: 'var(--color-on-surface-variant)' }}>
              <span className="flex items-center gap-1"><Building className="h-4 w-4" /> {job.company || NOT_PROVIDED}</span>
              <span className="flex items-center gap-1"><MapPin className="h-4 w-4" /> {job.location || NOT_PROVIDED}</span>
              {/* 数据缺失时显示「未标注」，不编造「3-5年」「本科及以上」这类看起来像真的值 */}
              <span className="flex items-center gap-1"><Clock className="h-4 w-4" /> {job.experience || NOT_PROVIDED}</span>
              <span className="flex items-center gap-1"><BookOpen className="h-4 w-4" /> {job.education || NOT_PROVIDED}</span>
            </div>
            <p className="text-lg font-bold mt-3" style={{ color: 'var(--color-primary)' }}>{job.salary}</p>
          </div>

          {/* 技能要求 */}
          <div className="rounded-2xl border p-6" style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}>
            <h2 className="text-sm font-bold mb-3" style={{ color: 'var(--color-on-surface)' }}>技能要求</h2>
            {job.skills?.length ? (
              <div className="flex flex-wrap gap-2">
                {Array.from(new Set(job.skills)).map(s => (
                  <span key={s} className="rounded-full px-3 py-1.5 text-xs font-medium" style={{ background: 'var(--color-surface-container)', color: 'var(--color-on-surface-variant)' }}>{s}</span>
                ))}
              </div>
            ) : (
              <p className="text-sm" style={{ color: 'var(--color-on-surface-variant)' }}>该岗位未标注技能要求</p>
            )}
          </div>

          {/* 职位描述 */}
          <div className="rounded-2xl border p-6" style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}>
            <h2 className="text-sm font-bold mb-3" style={{ color: 'var(--color-on-surface)' }}>职位描述</h2>
            <div className="text-sm leading-relaxed whitespace-pre-wrap min-h-20" style={{ color: 'var(--color-on-surface)' }}>
              {job.description || (loading
                ? <span role="status" className="flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> 正在加载职位描述…</span>
                : notice || NOT_PROVIDED)}
            </div>
          </div>

          {/* 岗位要求 */}
          {job.requirements && job.requirements.length > 0 && (
            <div className="rounded-2xl border p-6" style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}>
              <h2 className="text-sm font-bold mb-3" style={{ color: 'var(--color-on-surface)' }}>岗位要求</h2>
              <ul className="space-y-2">
                {job.requirements.map((r, i) => (
                  <li key={i} className="text-sm flex items-start gap-2" style={{ color: 'var(--color-on-surface)' }}>
                    <span className="shrink-0 mt-1.5 w-1.5 h-1.5 rounded-full" style={{ background: 'var(--color-primary)' }} />{r}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        {/* 侧边栏 */}
        <div className="space-y-4">
          {/* 投递/联系 — 入驻企业站内沟通，未入驻跳原网站 */}
          {!notice && !loading && <>
          <button onClick={() => setPage('interview', { interviewRole: job.title, interviewContext: (job.description || '').slice(0, 6000) })} className="mb-3 w-full rounded-xl px-4 py-3 text-sm font-semibold" style={{ background: 'var(--color-primary-fixed)', color: 'var(--color-primary)' }}>开始 AI 模拟面试</button>
          <ApplyJobCard job={job} onRefresh={() => setRefresh(n => n + 1)} />

          {/* 匹配诊断卡片 */}
          {!review && <div className="rounded-2xl border p-5" style={{ borderColor: 'var(--color-primary-fixed)', background: 'var(--color-primary-fixed)' }}>
            <div className="flex items-center gap-2 mb-3">
              <Target className="h-5 w-5" style={{ color: 'var(--color-primary)' }} />
              <h3 className="text-sm font-bold" style={{ color: 'var(--color-primary)' }}>岗位诊断</h3>
            </div>
            <p className="text-xs mb-4" style={{ color: 'var(--color-on-surface-variant)' }}>
              {new Set(job.skills).size === 1
                ? '这个岗位只标注了 1 项技能。请结合职位描述，核对其他要求。'
                : '对照你的资料，看看哪些要求已有依据，哪些需要补充。'}
            </p>

            {!job.skills?.length ? (
              <p className="text-sm">岗位未标注技能，可先阅读职位描述。暂不计算匹配度。</p>
            ) : skills.length === 0 ? (
              <div className="space-y-3">
                <p className="text-xs" style={{ color: 'var(--accent-orange)' }}>
                  选择自己的技能后，即可查看与岗位要求的差距。
                </p>
                <button onClick={() => setPage('match')}
                  className="w-full h-10 rounded-lg text-sm font-semibold text-[var(--color-on-primary)] flex items-center justify-center gap-2"
                  style={{ background: 'var(--color-primary)' }}>
                  去选择技能
                </button>
              </div>
            ) : (
              <>
                <p className="text-xs mb-3" style={{ color: 'var(--color-on-surface-variant)' }}>
                  当前技能 {skills.length} 项：{skills.slice(0, 4).join('、')}{skills.length > 4 ? '…' : ''}
                </p>
                <button onClick={handleDiagnose}
                  className="w-full h-10 rounded-lg text-sm font-semibold text-[var(--color-on-primary)] flex items-center justify-center gap-2"
                  style={{ background: 'var(--color-primary)' }}>
                  <Target className="h-4 w-4" /> 开始诊断
                </button>
              </>
            )}
          </div>}

          </>}
          {/* 数据来源 — 取代原来与头部重复的「岗位概要」 */}
          <div className="rounded-2xl border p-5" style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}>
            <h3 className="text-sm font-bold mb-3 flex items-center gap-2" style={{ color: 'var(--color-on-surface)' }}>
              <Database className="h-3.5 w-3.5" /> 数据来源
            </h3>
            <div className="space-y-2 text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>
              <p>采集渠道：{job.source || NOT_PROVIDED}</p>
              <p>采集时间：{job.collected_at || NOT_PROVIDED}</p>
              <p>{job.has_source_link === false ? '未附原链接，联系前请核实企业和岗位。' : '招聘状态以企业最新发布为准。'}</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
