import { useEffect, useState, useRef } from 'react'
import { User, Loader2, Edit3, Mail, Phone, MapPin, GraduationCap, Target,
  Upload, Link2, Star, Building, Code2, Globe } from 'lucide-react'
import { JSNav } from '../../lib/NavContext'
import { useLearning } from '../../lib/LearningContext'
import { latestResume } from '../../lib/userSkills'
import { getProfile, projectsOf, type Profile, type Field } from '../../lib/profileDraft'
import { checkResume, parseAttachment, resumeFileTypes, type ExtractedResume } from '../../lib/resumeAttachments'
import ProfilePhoto from '../../components/ProfilePhoto'
import ProfileSidebar from '../../components/ProfileSidebar'
import ProfileEdit from './ProfileEdit'
import { WorkSection, EducationSection, ProjectsSection, SkillsSection } from '../../components/profile/ProfileResumeSections'

export default function ProfileHome() {
  const { setPage } = JSNav.use()
  const { skillCategories, skillsLoading, skillsError, refreshSkills } = useLearning()
  const [p, setP] = useState<Profile>()
  const [profileError,setProfileError] = useState(false)
  const [retry,setRetry] = useState(0)
  const [resume,setResume] = useState<{ id:number; title:string; sections:any[] } | null>(null)
  const [resumeLoading,setResumeLoading] = useState(true)
  const [resumeError,setResumeError] = useState('')
  const [focus,setFocus] = useState<Field>()
  const [modal,setModal] = useState(false)
  const [source,setSource] = useState<ExtractedResume>()
  const [notice,setNotice] = useState('')
  const [extracting,setExtracting] = useState(false)
  const resumeRef = useRef<HTMLInputElement>(null)
  const request = useRef<AbortController | null>(null)

  useEffect(() => {
    if (p || profileError) return
    let active = true
    const c = new AbortController()
    const limit = setTimeout(() => c.abort(),12000)
    getProfile(c.signal).then(data => { if (active) setP(data) })
      .catch(() => { if (active) setProfileError(true) }).finally(() => clearTimeout(limit))
    return () => { active=false; c.abort(); clearTimeout(limit) }
  },[p,profileError])

  useEffect(() => {
    const c = new AbortController()
    let active = true
    const limit = setTimeout(() => c.abort(),15000)
    const read = async (suffix:string) => {
      const response = await fetch('/api/resume-center/'+suffix,{signal:c.signal})
      const d = await response.json()
      if (!response.ok || !d.success || !d.data) throw Error()
      return d.data
    }
    setResumeLoading(true)
    setResumeError('')
    void (async () => {
      const latest = latestResume(await read('list?brief=1'))
      const data = latest && await read(String(latest.id))
      if (active) setResume(data || null)
    })().catch(() => { if (active) setResumeError('暂时无法同步简历中的经历。') })
      .finally(() => { clearTimeout(limit); if (active) setResumeLoading(false) })
    return () => { active=false; c.abort(); clearTimeout(limit) }
  },[retry])
  useEffect(() => () => { request.current?.abort(); request.current=null },[])

  function cancel() {
    request.current?.abort()
    request.current = null
    setExtracting(false)
  }
  function openModal(field?:Field) {
    setFocus(field)
    cancel()
    setNotice('')
    setSource(undefined)
    setModal(true)
  }
  async function uploadResume(e:React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file || request.current) return
    const reason = checkResume(file)
    setNotice(reason)
    if (reason) return
    const c = request.current = new AbortController()
    const limit = setTimeout(() => c.abort(),60000)
    setExtracting(true)
    try {
      const data = await parseAttachment(file,c.signal)
      if (request.current !== c) return
      setFocus(undefined)
      setSource(data)
      setModal(true)
    } catch (error) {
      if (request.current === c) setNotice(c.signal.aborted || error instanceof TypeError
        ? '暂时无法读取文件，请重试或直接编辑资料。' : (error as Error).message)
    } finally {
      clearTimeout(limit)
      if (request.current === c) { request.current = null; setExtracting(false) }
    }
  }
  function close() { setSource(undefined); setModal(false) }
  function save(data:Profile) {
    setP(data)
    setNotice('个人资料已保存')
    if (data.skills !== p?.skills) void refreshSkills()
    close()
  }

  if (!p) return <div className="p-8 flex items-center justify-center gap-3">
    {profileError ? <><p role="alert">个人资料暂时无法加载</p>
      <button onClick={() => setProfileError(false)} className="underline">重试</button></>
      : <p role="status">正在读取个人资料…</p>}
  </div>
  const projects = projectsOf(p.projects || '')
  const name = p.real_name?.trim() || p.username || '我的资料'
  const filledCount = ['real_name','phone','education','school','city','target_city','target_position','experience','bio'].filter(k => String(p[k as Field] ?? '').trim()).length
  const pct = Math.round((filledCount / 9) * 100)
  const secContent = (t: string) =>
    (resume?.sections || []).find((x: any) => (x.section_type || x.type) === t && x.visible !== 0 && x.visible !== false)?.content || {}
  const workItems = secContent('work_experience').items || []
  const eduItems = secContent('education').items || []
  const resumePersonal = secContent('personal_info') || {}
  // 项目优先用简历里的（有起止/技术栈/亮点）；没有简历时退回账号里存的项目
  const projItems = (secContent('projects').items || []).length
    ? secContent('projects').items
    : projects.map(x => ({
        name: x.name, url: x.url, description: x.desc,
        highlights: x.role ? [`职责：${x.role}`] : [],
      }))
  const gotoResume = () => {
    if (resume?.id) location.hash = '/resume-center?resumeId=' + resume.id
    else setPage('resume-center')
  }
  const fromResume = secContent('skills').categories?.some((c: any) => c?.skills?.some((s: string) => s?.trim()))
  const bioText = String(p.bio || secContent('summary').text || '').trim()

  return (
    <div className="personal-home max-w-6xl mx-auto px-6 py-8">
      <div className="personal-layout flex gap-8">
        <ProfileSidebar />

        <div className="flex-1 space-y-6">
          {/* ── 头部资料卡片（GitHub 风格） ── */}
          <section className="rounded-2xl border p-8" style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}>
            <div className="personal-card flex items-start gap-6 flex-wrap">
              <ProfilePhoto src={p.avatar} initial={(name || '?').slice(0,1)}
                onSave={url => setP((old: any) => ({...old,avatar:url}))}/>
              <div className="flex-1 min-w-0">
                <div className="flex items-start justify-between flex-wrap gap-3">
                  <div>
                    <h2 className="text-2xl font-black" style={{ color: 'var(--color-on-surface)' }}>{name}</h2>
                    <div className="flex items-center flex-wrap gap-3 mt-2 text-sm" style={{ color: 'var(--color-on-surface-variant)' }}>
                      {p.email && <span className="flex items-center gap-1.5"><Mail className="h-4 w-4" />{p.email}</span>}
                      {p.phone && <span className="flex items-center gap-1.5"><Phone className="h-4 w-4" />{p.phone}</span>}
                      {p.city && <span className="flex items-center gap-1.5"><MapPin className="h-4 w-4" />{p.city}</span>}
                      {typeof resumePersonal.github === 'string' && resumePersonal.github && (
                        <a href={resumePersonal.github.startsWith('http') ? resumePersonal.github : `https://github.com/${resumePersonal.github}`}
                          target="_blank" rel="noopener noreferrer" className="flex items-center gap-1.5 hover:underline"
                          style={{ color: 'var(--color-primary)' }}>
                          <Code2 className="h-4 w-4" />GitHub
                        </a>
                      )}
                      {typeof resumePersonal.website === 'string' && /^https?:\/\//i.test(resumePersonal.website) && (
                        <a href={resumePersonal.website} target="_blank" rel="noopener noreferrer"
                          className="flex items-center gap-1.5 hover:underline" style={{ color: 'var(--color-primary)' }}>
                          <Globe className="h-4 w-4" />个人网站
                        </a>
                      )}
                      {typeof resumePersonal.linkedin === 'string' && /^https?:\/\//i.test(resumePersonal.linkedin) && (
                        <a href={resumePersonal.linkedin} target="_blank" rel="noopener noreferrer"
                          className="flex items-center gap-1.5 hover:underline" style={{ color: 'var(--color-primary)' }}>
                          <Link2 className="h-4 w-4" />LinkedIn
                        </a>
                      )}
                    </div>
                    <p className="text-sm mt-2" style={{ color: 'var(--color-on-surface-variant)' }}>
                      {p.target_position || p.education ? [p.target_position, p.education].filter(Boolean).join(' · ') : '未设置岗位和学历'}
                    </p>
                  </div>
                  <div className="personal-actions">
                    <input ref={resumeRef} type="file" accept={resumeFileTypes} onChange={uploadResume} hidden />
                    <button onClick={() => extracting ? cancel() : resumeRef.current?.click()} className="border"
                      style={{ borderColor:'var(--color-outline-variant)' }}>
                      {extracting ? <><Loader2 size={15} className="animate-spin"/>取消读取</> : <><Upload size={15}/>从简历补全</>}
                    </button>
                    <button onClick={()=>openModal()}
                      className="flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold"
                      style={{ background: 'linear-gradient(135deg, var(--color-primary), var(--accent-purple))', color: 'var(--color-on-primary)' }}>
                      <Edit3 className="h-4 w-4" /> 编辑资料
                    </button>
                  </div>
                </div>

                <div className="pe-message" role="status">
                  {extracting ? '正在读取简历，核对后再保存。' : notice || '从简历补全时，文件仅用于本次识别。'}
                </div>
                <div className="mt-5 max-w-sm">
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-xs font-semibold" style={{ color: 'var(--color-on-surface-variant)' }}>资料完整度</span>
                    <span className="text-xs font-bold" style={{ color: pct >= 70 ? 'var(--accent-green)' : 'var(--accent-orange)' }}>{pct}%</span>
                  </div>
                  <div className="h-2 rounded-full" style={{ background: 'var(--color-surface-container)' }}>
                    <div className="pe-progress h-full rounded-full" style={{ transform: `scaleX(${pct/100})`, background: pct >= 70 ? 'var(--accent-green)' : 'var(--accent-orange)' }} />
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* ── 求职意向 ── */}
          <section className="rounded-2xl border p-8" style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}>
            <div className="flex items-center justify-between mb-5">
              <div className="flex items-center gap-2">
                <h3 className="text-lg font-black" style={{ color: 'var(--color-on-surface)' }}>求职意向</h3>
                <button onClick={()=>openModal('target_position')} className="p-1.5 rounded-lg transition-colors" title="编辑求职意向">
                  <Edit3 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
            <div className="grid grid-cols-3 gap-4">
              <FormField icon={Target} label="目标岗位" value={p.target_position} />
              <FormField icon={MapPin} label="目标城市" value={p.target_city} />
              <FormField icon={Star} label="期望薪资" value={p.expected_salary} />
            </div>
          </section>

          {/* 简历内容读的是「最近一份」，读失败或还没简历时下面各区块给空态 */}
          {resumeLoading && (
            <div className="rounded-2xl border px-6 py-4 flex items-center gap-2 text-sm"
              style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)', color: 'var(--color-on-surface-variant)' }}>
              <Loader2 className="h-4 w-4 animate-spin" /> 正在读取简历内容…
            </div>
          )}
          {!resumeLoading && resumeError && (
            <div className="rounded-2xl border px-6 py-4 flex items-center justify-between gap-3 text-sm flex-wrap"
              style={{ borderColor: 'var(--accent-red)', background: 'var(--accent-red-dim)', color: 'var(--accent-red)' }}>
              <span>{resumeError}</span>
              <button onClick={() => setRetry(v=>v+1)} className="text-xs font-semibold underline">重试</button>
            </div>
          )}

          {/* ── 工作经历：来自最近一份简历，字段与简历中心完全一致 ── */}
          {!resumeLoading && !resumeError && <>
            {resume && <div className="pe-message">经历来自最近编辑的简历《{resume.title}》</div>}
            <WorkSection items={workItems} onEdit={gotoResume} />
          </>}

          {/* ── 教育背景 ── */}
          {eduItems.length ? (
            <EducationSection items={eduItems} onEdit={gotoResume} />
          ) : (
            <section className="rounded-2xl border p-8" style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}>
              <div className="flex items-center justify-between mb-5">
                <div className="flex items-center gap-2">
                  <h3 className="text-lg font-black" style={{ color: 'var(--color-on-surface)' }}>教育背景</h3>
                  <button onClick={()=>openModal('education')} className="p-1.5 rounded-lg transition-colors" title="编辑教育背景"
                    style={{ color: 'var(--color-on-surface-variant)' }}>
                    <Edit3 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-4">
                <FormField icon={GraduationCap} label="学历" value={p.education} />
                <FormField icon={Building} label="毕业院校" value={p.school} />
                <FormField icon={User} label="年龄" value={p.age ? `${p.age}岁` : ''} />
              </div>
              <p className="text-xs mt-4" style={{ color: 'var(--color-on-surface-variant)' }}>
                简历里还没有教育经历，去简历中心补上后会显示专业、起止时间与在校经历
              </p>
            </section>
          )}

          {/* ── 个人简介 ── */}
          <section className="rounded-2xl border p-8" style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}>
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <h3 className="text-lg font-black" style={{ color: 'var(--color-on-surface)' }}>个人简介</h3>
                <button onClick={()=>openModal('bio')} className="p-1.5 rounded-lg transition-colors" title="编辑个人简介">
                  <Edit3 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
            {bioText ? (
              <p className="text-sm leading-relaxed whitespace-pre-wrap" style={{ color: 'var(--color-on-surface)' }}>{bioText}</p>
            ) : (
              <p className="text-sm italic" style={{ color: 'var(--color-on-surface-variant)' }}>
                点击 <button onClick={()=>openModal('bio')} className="underline cursor-pointer" style={{ color: 'var(--color-primary)' }}>编辑资料</button> 添加个人简介
              </p>
            )}
          </section>

          {/* ── 技能特长：按简历里的分类展示 ── */}
          {skillsLoading || skillsError ? (
            <div className="rounded-2xl border p-8 text-sm" role="status">
              {skillsLoading ? '技能加载中…' : skillsError}
              {!skillsLoading && <button onClick={() => void refreshSkills()} className="ml-3 underline">重试</button>}
            </div>
          ) : <SkillsSection categories={skillCategories} fromResume={!!fromResume} onEdit={fromResume ? gotoResume : ()=>openModal('skills')} />}

          {/* ── 项目经历：来自最近一份简历 ── */}
          {!resumeLoading && !resumeError && <ProjectsSection items={projItems}
            onEdit={secContent('projects').items?.length ? gotoResume : ()=>openModal('projects')} />}
        </div>
      </div>

      {modal && <ProfileEdit focus={focus} profile={p} source={source} onClose={close} onSaved={save}/>}
    </div>
  )
}

function FormField({ icon: Icon, label, value }: { icon: any; label: string; value?: string }) {
  return (
    <div className="rounded-xl border p-4" style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface)' }}>
      <div className="flex items-center gap-2 mb-1.5">
        <Icon className="h-4 w-4" style={{ color: 'var(--color-on-surface-variant)' }} />
        <span className="text-xs font-medium" style={{ color: 'var(--color-on-surface-variant)' }}>{label}</span>
      </div>
      <p className="text-sm font-semibold" style={{ color: value ? 'var(--color-on-surface)' : 'var(--color-on-surface-variant)', fontStyle: value ? 'normal' : 'italic' }}>
        {value || '未填写'}
      </p>
    </div>
  )
}
