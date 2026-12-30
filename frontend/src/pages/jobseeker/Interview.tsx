import { useEffect, useRef, useState } from 'react'
import { Video, Mic, MicOff, Volume2, VolumeX, Download, Loader2, CheckCircle2, Camera, CameraOff, Settings2, Check, Maximize2, Minimize2 } from 'lucide-react'
import ActionDialog from '../../components/ActionDialog'
import LeavePrompt from '../../components/LeavePrompt'
import './interview.css'
import GraphRolePicker from '../../components/interview/GraphRolePicker'
import { InterviewVoice } from '../../lib/interviewVoice'
import { useInterviewMedia } from '../../components/interview/useInterviewMedia'
import { JSNav } from '../../lib/NavContext'

type Turn = { question: string; answer: string; main_index?: number }
type Report = { summary: string; notice: string; items: { index: number; quote: string; strength: string; improvement: string; outline: string }[] }
const asset = `${import.meta.env.BASE_URL}media/interview/interviewer-720p.mp4`
const surface = { background: 'var(--color-surface)', borderColor: 'var(--color-outline-variant)' }
const primary = { background: 'var(--color-primary)', color: 'var(--color-on-primary)' }

async function request(path: string, body: unknown, signal: AbortSignal) {
  const response = await fetch(`/api/interview/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('xingtu_token') || ''}` }, body: JSON.stringify(body), signal })
  const result = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(typeof result.detail === 'string' ? result.detail : '请求失败，请稍后重试')
  return result
}

interface Prepared {
  evidence_scope?:'selected'|'recent'
  context_id:string; target_questions:number; resume_title:string; job_evidence_count:number; question_bank_count:number
}
interface Profile { profile_available:boolean; resume_title?:string; target_role?:string }

function closeContext(id:string) {
  if (id) void fetch('/api/interview/context', {
    method:'DELETE', keepalive:true, headers:{'Content-Type':'application/json'}, body:JSON.stringify({context_id:id}),
  }).catch(() => {})
}
function explain(e:unknown, fallback:string) {
  return e instanceof Error && /[\u4e00-\u9fff]/.test(e.message) && e.message.length <= 160 ? e.message : fallback
}

type Prompt = { title:string; hint:string }

function Warmup({ role, close }:{ role:string; close:()=>void }) {
  const [cards, setCards] = useState<Prompt[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!role) return
    const ctrl = new AbortController()
    let current = true
    const timeout = window.setTimeout(() => ctrl.abort(), 8000)
    request('warmup', {role}, ctrl.signal).then(({ questions }) => {
      if (!Array.isArray(questions)) throw new Error()
      if (current) setCards(questions)
    }).catch(() => { if (current) setFailed(true) }).finally(() => clearTimeout(timeout))
    return () => { current = false; clearTimeout(timeout); ctrl.abort() }
  }, [role, attempt])

  return <ActionDialog label="面试练习题" onClose={close}>
    <div className="iv-dialog iv-warmup">
      <div className="iv-row"><h2>面试练习题</h2><button className="iv-btn" onClick={close}>返回</button></div>
      <p>自己练习即可，无需开麦或开摄像头，不记录回答，也不评分。</p>
      <section><strong>热身</strong>
        <h3>讲一件你亲手解决过的难题。你做了什么，结果怎样？</h3>
        <details><summary>答题提示</summary><p>用一句话交代难点，讲清你自己的选择，再用前后变化说明效果。</p></details>
      </section>
      {!role ? <p>填写目标岗位后，可以在这里查看对应的专项题。</p>
        : failed ? <div className="iv-error" role="alert">专项题暂时没加载出来，仍可练习热身题。
          <button className="iv-link" onClick={() => {setFailed(false); setAttempt(n => n + 1)}}>重新加载专项题</button></div>
        : !cards ? <p role="status">正在查找岗位练习题…</p>
        : !cards.length ? <p role="status">暂时没有“{role}”的专项题。练习时可以结合该岗位的一项要求来回答。</p>
        : <section><strong>星图自编题 · {role}</strong>
          {cards.map(({title,hint}, index) => <div key={index}>
            <h3>{index + 1}. {title}</h3>
            {hint && <details><summary>答题提示</summary><p>{hint}</p></details>}
          </div>)}
        </section>}
    </div>
  </ActionDialog>
}

export default function Interview() {
  const { params, setPage, beforeLeave } = JSNav.use()
  const [stage, setStage] = useState<'setup' | 'session' | 'report'>('setup')
  const [role, setRole] = useState((params.interviewRole || '').trim().slice(0,120))
  const [posting, setPosting] = useState(params.interviewPosting)
  const roleEdited = useRef(false)
  const selectRole = (value:string) => {
    roleEdited.current = true
    setPosting(undefined)
    setRole(value.slice(0,120))
  }
  const difficulty = '基础'
  const contextId = useRef('')
  const [prepared, setPrepared] = useState<Prepared | null>(null)
  const [profileInfo, setProfileInfo] = useState<Profile | null>(null)
  const [retryTurn, setRetryTurn] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [finishOpen, setFinishOpen] = useState(false)
  const [warmupRole, setWarmupRole] = useState<string | null>(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [profileError, setProfileError] = useState('')
  const [profileLoading, setProfileLoading] = useState(true)
  const [profileRevision, setProfileRevision] = useState(0)
  const [mainIndex, setMainIndex] = useState(1)
  const [targetCount, setTargetCount] = useState(7)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [autoMic, setAutoMic] = useState(true)
  const [audioPending, setAudioPending] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const panel = useRef<HTMLElement>(null)
  const answerRef = useRef('')
  const silenceTimer = useRef<number | undefined>(undefined)
  const nextTurn = useRef<() => void>(() => {})
  const autoAllowed = useRef(true)
  const speechGeneration = useRef(0)
  const live = useRef({ busy: false, playing: false, question: '', stage: 'setup' })
  const [question, setQuestion] = useState('')
  const [focus, setFocus] = useState('')
  const [history, setHistory] = useState<Turn[]>([])
  const [answer, setAnswer] = useState('')
  const [report, setReport] = useState<Report | null>(null)
  const [exported, setExported] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [mediaError, setMediaError] = useState(false)
  const [speaking, setSpeaking] = useState(false)
  const [engineChoice, setEngineChoice] = useState('auto')
  const [systemVoices, setSystemVoices] = useState<SpeechSynthesisVoice[]>([])
  const [selectedVoiceURI, setSelectedVoiceURI] = useState('')
  const [voiceConfigured, setVoiceConfigured] = useState<boolean | null>(null)
  const [firstAudio, setFirstAudio] = useState<number | null>(null)
  const [firstToken, setFirstToken] = useState<number | null>(null)
  const voice = useRef<InterviewVoice | null>(null)
  const voiceEngine = engineChoice !== 'auto' ? engineChoice
    : voiceConfigured ? 'edge-tts' : selectedVoiceURI ? 'browser' : 'text'
  const [largePreview, setLargePreview] = useState(true)
  const [elapsed, setElapsed] = useState(0)
  const avatar = useRef<HTMLVideoElement>(null)
  const preview = useRef<HTMLVideoElement>(null)
  const controller = useRef<AbortController | null>(null)
  const alive = useRef(true)
  const locked = useRef(false)
  const speechAvailable = typeof window !== 'undefined' && !!window.speechSynthesis && !!window.SpeechSynthesisUtterance

  useEffect(() => {
    if (!speechAvailable) return
    const refresh = () => {
      const voices = window.speechSynthesis.getVoices().filter(v => /^(zh|cmn)/i.test(v.lang))
      setSystemVoices(voices)
      const preferred = voices.find(v => /xiaoxiao|xiaoyi|huihui|yaoyao|ting.?ting|meijia|sinji|晓晓|晓伊|慧慧|瑶瑶|婷婷|美嘉/i.test(v.name))
      setSelectedVoiceURI(current => voices.some(v => v.voiceURI === current) ? current : preferred?.voiceURI || voices[0]?.voiceURI || '')
    }
    refresh()
    window.speechSynthesis.addEventListener('voiceschanged', refresh)
    return () => window.speechSynthesis.removeEventListener('voiceschanged', refresh)
  }, [speechAvailable])

  const stopVoice = () => {
    speechGeneration.current++
    if (speechAvailable) window.speechSynthesis.cancel()
    voice.current?.stop()
    if (avatar.current) { avatar.current.muted = true; avatar.current.pause() }
    setSpeaking(false); setAudioPending(false)
  }
  const stopListening = () => clearTimeout(silenceTimer.current)
  const guardPaused = useRef(false)
  const media = useInterviewMedia(preview, stage === 'session' && !!question && !busy, autoMic && !retryTurn && !finishOpen && !settingsOpen && !leaving,
    text => {
      if (live.current.stage !== 'session' || !autoAllowed.current) return
      const heard = text.trim()
      if (!heard) return
      const canonical = (value: string) => value.replace(/[\s，。！？、；：,.!?]/g, '')
      if (live.current.playing && canonical(live.current.question).includes(canonical(heard))) return
      // Only verified, substantial transcriptions can interrupt; no interim noise triggers.
      if (live.current.playing || live.current.busy) {
        if (canonical(heard).length < 4) return
        stopVoice()
      }
      answerRef.current = (answerRef.current + heard).slice(0, 6000)
      setAnswer(answerRef.current)
    },
    () => clearTimeout(silenceTimer.current),
    () => {
      guardPaused.current = live.current.stage === 'session'
      stopListening(); stopVoice()
    })
  const camera = media.camera
  useEffect(() => { if (leaving) { stopListening(); stopVoice() } }, [leaving])
  useEffect(() => {
    if (!media.allowed || !guardPaused.current || busy || stage !== 'session' || !autoMic || retryTurn || finishOpen) return
    const timer = window.setTimeout(() => {
      guardPaused.current = false
      if (!answerRef.current.trim() && question) speak(question)
    }, 300)
    return () => clearTimeout(timer)
  }, [media.allowed, busy, stage, autoMic, question, retryTurn, finishOpen])
  useEffect(() => {
    alive.current = true
    voice.current = new InterviewVoice(v => { if (alive.current) setSpeaking(v) }, () => { if (alive.current) { setError('朗读中断，可以看字幕继续，或在声音设置切换朗读方式。'); setAudioPending(false) } }, ms => { if (alive.current) setFirstAudio(ms) })
    const statusController = new AbortController()

    void fetch('/api/interview/voice/status', { signal: statusController.signal, headers: { Authorization: `Bearer ${localStorage.getItem('xingtu_token') || ''}` } }).then(r => { if (!r.ok) throw new Error(); return r.json() }).then(r => setVoiceConfigured(r.configured)).catch(() => {})
    return () => {
      alive.current = false
      clearTimeout(silenceTimer.current)
      statusController.abort()
      closeContext(contextId.current); contextId.current = ''
      voice.current?.dispose()
      controller.current?.abort()
      if ('speechSynthesis' in window) window.speechSynthesis.cancel()
    }
  }, [])
  useEffect(() => {
    const abort = new AbortController()
    setProfileLoading(true); setProfileError('')
    fetch('/api/interview/bootstrap', { signal: abort.signal, headers: { Authorization: `Bearer ${localStorage.getItem('xingtu_token') || ''}` } })
      .then(async response => { const info = await response.json(); if (!response.ok) throw new Error(typeof info.detail === 'string' ? info.detail : `资料读取失败（${response.status}）`); return info })
      .then(info => { if (abort.signal.aborted) return; setProfileInfo(info); if (!roleEdited.current && !params.interviewRole) setRole((info.target_role || '').slice(0,120)) })
      .catch(reason => { if (!abort.signal.aborted) setProfileError(explain(reason,'个人资料读取失败，请重试')) })
      .finally(() => { if (!abort.signal.aborted) setProfileLoading(false) })
    return () => abort.abort()
  }, [profileRevision, params.interviewRole])

  useEffect(() => {
    const video = avatar.current
    if (!video) return
    const preference = matchMedia('(prefers-reduced-motion: reduce)')
    const sync = () => {
      video.muted = true
      if (speaking && !preference.matches && !document.hidden) {
        void video.play().catch(() => { if (alive.current) setMediaError(true) })
      } else video.pause()
    }
    sync()
    preference.addEventListener('change', sync)
    return () => preference.removeEventListener('change', sync)
  }, [speaking,stage])
  useEffect(() => {
    if (stage !== 'session') return
    const timer = window.setInterval(() => setElapsed(v => v + 1), 1000)
    return () => clearInterval(timer)
  }, [stage])
  useEffect(() => {
    panel.current?.scrollTo({top:0})
    heading.current?.focus({preventScroll:true})
  }, [stage])
  useEffect(() => {
    if (stage !== 'session' || busy || retryTurn || !autoMic || !media.allowed || media.processing || finishOpen || settingsOpen || leaving || !answerRef.current.trim()) return
    stopListening()
    silenceTimer.current = window.setTimeout(() => {
      if (alive.current && autoAllowed.current && !document.hidden) nextTurn.current()
    }, 900)
    return stopListening
  }, [stage, busy, retryTurn, autoMic, media.allowed, media.processing, finishOpen, settingsOpen, leaving, answer])

  function speak(text: string) {
    if (!text || document.hidden || (stage === 'session' && !media.allowed)) return
    if (voiceEngine === 'text') return
    stopVoice()
    if (voiceEngine === 'edge-tts') {
      if (!voice.current?.begin()) return
      setAudioPending(true)
      const chunks = text.match(/[^。！？!?；;\n]{1,100}[。！？!?；;\n]?/g) || [text]
      chunks.forEach(chunk => voice.current?.enqueue(chunk))
      void voice.current?.finish().then(active => { if (active && alive.current) setAudioPending(false) })
      return
    }
    if (!speechAvailable) { setError('此浏览器不支持语音朗读，可直接阅读题目。'); return }
    const currentSpeech = speechGeneration.current
    const utterance = new SpeechSynthesisUtterance(text)
    utterance.lang = 'zh-CN'; utterance.rate = 0.95
    const selectedVoice = systemVoices.find(v => v.voiceURI === selectedVoiceURI)
    if (!selectedVoice) { setError('尚未找到可用中文女声，请在声音列表选择并试听，或使用已配置的 Edge 晓晓在线语音 女声。'); return }
    utterance.voice = selectedVoice
    setAudioPending(true)
    utterance.onstart = () => {
      if (!alive.current || currentSpeech !== speechGeneration.current) return
      setSpeaking(true)
    }
    utterance.onend = () => { if (alive.current && currentSpeech === speechGeneration.current) { setSpeaking(false); setAudioPending(false) } }
    utterance.onerror = () => { if (alive.current && currentSpeech === speechGeneration.current) { setSpeaking(false); setAudioPending(false); setError('语音播放未完成，可以点击朗读题目重试。') } }
    try { window.speechSynthesis.speak(utterance) } catch {
      setSpeaking(false); setAudioPending(false); setError('朗读不可用，可切换声音或直接阅读题目。')
    }
  }
  function turnOff() {
    guardPaused.current = stage === 'session'
    stopListening(); stopVoice(); media.stop()
  }
  async function advance() {
    if (locked.current || !media.allowed || media.processing || finishOpen || settingsOpen || leaving || document.hidden) return
    const starting = stage === 'setup'
    if (starting ? !role.trim() : !answerRef.current.trim()) return
    if (!starting && history.length >= 29) { setError('已达本次交流上限，请结束并生成报告。'); setRetryTurn(true); return }
    locked.current = true; setBusy(true); setError(''); setRetryTurn(false); stopVoice()
    const submitted = answerRef.current.trim()
    const nextHistory = starting ? [] : [...history, {question, answer:submitted, main_index:mainIndex}]
    const ctrl = new AbortController(); controller.current = ctrl
    const timer = window.setTimeout(() => ctrl.abort(), 90000)
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
    setStage('session'); setQuestion(''); setFocus(''); setFirstAudio(null); setFirstToken(null)
    setAnswer(''); answerRef.current = ''
    panel.current?.scrollTo({top:0})
    const onlineVoice = voiceEngine === 'edge-tts' && voice.current?.begin()
    const generation = speechGeneration.current
    const audible = () => generation === speechGeneration.current && !document.hidden
    let full = '', completed = false, interviewDone = false
    try {
      if (starting) {
        const ready = await request('prepare', { role: role.trim(), target_questions: targetCount, job_id: posting?.id, company: posting?.company }, ctrl.signal)
        if (!alive.current || ctrl.signal.aborted) { closeContext(ready.context_id); return }
        setPrepared(ready); contextId.current = ready.context_id
      }
      const response = await fetch('/api/interview/conversation', { method: 'POST', signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('xingtu_token') || ''}` },
        body: JSON.stringify({ role: role.trim(), difficulty, history: nextHistory, context_id: contextId.current }) })
      if (!response.ok || !response.body) {
        const data = await response.json().catch(() => ({}))
        throw new Error(typeof data.detail === 'string' ? data.detail : '面试服务不可用，请重试。')
      }
      reader = response.body.getReader()
      const decoder = new TextDecoder(); let pending = ''
      const handle = (line: string) => {
        if (!line.trim()) return
        const event = JSON.parse(line)
        if (event.type === 'context') { setMainIndex(event.main_index); setTargetCount(event.target_questions); setFocus(event.focus); interviewDone = event.complete }
        if (event.type === 'error') throw new Error(event.message)
        if (event.type === 'delta') { full += event.text; setQuestion(full) }
        if (event.type === 'sentence' && onlineVoice && !interviewDone && audible()) {
          setAudioPending(true)
          voice.current?.enqueue(event.text)
        }
        if (event.type === 'latency') setFirstToken(event.first_token_ms)
        if (event.type === 'done') completed = true
      }
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        pending += decoder.decode(value, { stream: true })
        let end: number
        while ((end = pending.indexOf('\n')) >= 0) { handle(pending.slice(0, end)); pending = pending.slice(end + 1) }
      }
      pending += decoder.decode(); if (pending.trim()) handle(pending)
      if (!completed || !full.trim()) throw new Error('回复未完整生成，请重试。')
      if (!alive.current || ctrl.signal.aborted) return
      setHistory(nextHistory)
      if (!interviewDone && audible()) {
        if (onlineVoice) void voice.current?.finish().then(active => { if (active && alive.current) setAudioPending(false) })
        else if (voiceEngine === 'browser') speak(full)
      }
    } catch (e) {
      stopVoice()
      if (!alive.current) return
      answerRef.current = submitted; setAnswer(submitted)
      setStage(stage); setQuestion(question); setMainIndex(mainIndex); setFocus(focus)
      if (starting) {
        closeContext(contextId.current); contextId.current = ''; setPrepared(null); setElapsed(0)
      } else {
        setRetryTurn(true)
      }
      setError(explain(e, starting ? '未能准备面试，请重试。' : '连接中断，刚才的回答已保留。'))
      return
    } finally {
      void reader?.cancel().catch(() => {}); clearTimeout(timer); locked.current = false
      if (alive.current) setBusy(false)
    }
    if (interviewDone) void generateReport(nextHistory)
  }

  async function generateReport(turns: Turn[]) {
    if (locked.current || !turns.length) return
    locked.current = true
    setFinishOpen(false); setHistory(turns); setStage('report'); setReport(null)
    setBusy(true); setError(''); setRetryTurn(false)
    autoAllowed.current = false; setAutoMic(false); turnOff()
    closeContext(contextId.current); contextId.current = ''
    const ctrl = new AbortController(); controller.current = ctrl
    const timer = window.setTimeout(() => ctrl.abort(), 90000)
    try {
      const result: Report = await request('report', { role:role.trim(), difficulty, history:turns }, ctrl.signal)
      if (!result?.items?.length || result.items.length !== turns.length) throw new Error('反馈不完整，请重新生成。')
      if (alive.current) setReport(result)
    } catch (e) {
      if (alive.current) setError(explain(e, '未能生成报告，请重新生成。'))
    } finally {
      clearTimeout(timer); locked.current = false
      if (alive.current) setBusy(false)
    }
  }
  function finishInterview() {
    const turns = answerRef.current.trim() ? [...history, {question, answer:answerRef.current.trim(), main_index:mainIndex}] : history
    void generateReport(turns)
  }
  async function reset() {
    if (!exported && !(await beforeLeave?.current?.())) return
    if (!alive.current || locked.current) return
    setExported(false)
    turnOff(); setRetryTurn(false); setFinishOpen(false); setFocus('')
    autoAllowed.current = true; setAutoMic(true); setPrepared(null); setMainIndex(1); answerRef.current = ''
    setStage('setup'); setHistory([]); setReport(null); setAnswer(''); setElapsed(0); setError('')
    setLargePreview(true); setFirstToken(null); setFirstAudio(null)
  }
  async function download() {
    if (!report || locked.current) return
    locked.current = true
    setDownloading(true)
    setError('')
    const ctrl = new AbortController()
    controller.current = ctrl
    const timer = window.setTimeout(() => ctrl.abort(), 60000)
    try {
      const response = await fetch('/api/interview/report/pdf', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: role.trim(), history, summary: report.summary, items: report.items }),
        signal: ctrl.signal,
      })
      if (!response.ok || !response.headers.get('Content-Type')?.startsWith('application/pdf')) {
        const data = await response.json().catch(() => ({}))
        throw new Error(typeof data.detail === 'string' ? data.detail : 'PDF 导出失败，请重试。')
      }
      const blob = await response.blob()
      if (!alive.current) return
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = '星图模拟面试报告.pdf'
      document.body.appendChild(link)
      link.click()
      link.remove()
      setExported(true)
      window.setTimeout(() => URL.revokeObjectURL(url), 5000)
    } catch (error) {
      if (alive.current) setError(explain(error, 'PDF 导出失败，请重新下载。'))
    } finally {
      clearTimeout(timer)
      locked.current = false
      if (alive.current) setDownloading(false)
    }
  }

  live.current = { busy, playing: speaking || audioPending, question, stage }
  nextTurn.current = () => { void advance() }
  function toggleAuto() {
    autoAllowed.current = !autoMic
    setAutoMic(!autoMic)
    if (autoMic) stopListening()
  }
  function startRoom() {
    if (busy || media.loading || media.processing || !role.trim()) return
    setError('')
    if (!media.camera) { void media.prepare(); return }
    if (!media.allowed) return
    autoAllowed.current = true; guardPaused.current = false
    setAutoMic(true)
    void advance()
  }
  const inRoom = stage === 'session'
  const checking = stage === 'setup'
  const activeVoice = speaking || audioPending
  const status = media.loading ? '正在检查设备' : media.processing ? '正在核验声音'
    : media.challenge ? '请读出口令' : inRoom && !media.allowed ? '练习已暂停'
    : speaking ? '面试官正在说话' : busy ? '正在准备题目' : retryTurn ? '等待重新提交'
    : inRoom && !autoMic ? '麦克风已暂停' : media.listening ? '正在聆听' : media.allowed ? '设备已就绪' : '尚未开启设备'
  const support = media.support
  const voiceUnavailable = support === 'offline' || support === 'unsupported'
  const atDeviceCheck = checking && !camera
  const previewPractice = <button className="iv-link" aria-haspopup="dialog" onClick={() => setWarmupRole(role.trim())}>先看练习题，无需开麦</button>
  const enabled = !busy && !media.loading && !media.processing && !!role.trim() &&
    support === 'available' && (!camera || media.allowed)
  const label = media.loading ? '正在检查设备…' : media.processing ? '正在核验声音…'
    : media.allowed ? '开始面试 · 自动准备资料' : camera ? '请完成画面与声音核验'
    : !role.trim() ? '请先填写目标岗位' : '同意本次声音核验并检查设备'
  const audioMode = voiceEngine === 'edge-tts' ? '在线朗读' : voiceEngine === 'browser' ? '系统朗读' : '只看字幕'
  return <section className="xt-practice" data-stage={stage}>
    <LeavePrompt guard={beforeLeave} onOpen={setLeaving} active={inRoom || (stage === 'report' && !exported)}
      title="要离开本次面试吗？" stay={inRoom ? '继续面试' : '留在这里'} leave="离开并清除">
      离开会清除本页的回答，未导出的反馈无法恢复。
    </LeavePrompt>
    <header className="iv-heading">
      <div>
        <p>{checking && !camera ? '模拟面试' : role}</p>
        <h1 tabIndex={-1} ref={heading}>{checking ? '把下一场面试，提前练好' : inRoom ? '模拟面试' : '面试反馈'}</h1>
      </div>
      {inRoom && <span className="iv-time">{Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2,'0')}</span>}
      {stage !== 'report' && support === 'available' && <button aria-label="声音设置" className="iv-btn" aria-haspopup="dialog"
        disabled={busy || media.processing || media.loading || !!media.challenge}
        onClick={() => { stopVoice(); setSettingsOpen(true) }}><Settings2 size={17}/><span>{audioMode}</span></button>}
    </header>
    {warmupRole !== null && <Warmup role={warmupRole} close={() => setWarmupRole(null)}/>}
    {settingsOpen && <ActionDialog label="声音设置" onClose={() => {stopVoice(); setSettingsOpen(false)}}>
      <div className="iv-dialog">
        <h2>声音设置</h2>
        <label>面试官朗读方式
          <select value={engineChoice} onChange={e => {stopVoice(); setEngineChoice(e.target.value)}}>
            <option value="auto">自动选择</option>
            <option value="browser" disabled={!systemVoices.length}>系统中文语音</option>
            <option value="edge-tts" disabled={!voiceConfigured}>在线朗读 · 晓晓</option>
            <option value="text">只看字幕</option>
          </select>
        </label>
        {voiceEngine === 'browser' && <label>中文声音
          <select aria-label="中文声音" value={selectedVoiceURI} onChange={e => {stopVoice(); setSelectedVoiceURI(e.target.value)}}>
            {systemVoices.map(v => <option key={v.voiceURI} value={v.voiceURI}>{v.name}</option>)}
          </select>
        </label>}
        <p>当前{audioMode}。面试官的提问也会显示为字幕。回答仍需使用麦克风。</p>
        {(firstToken !== null || firstAudio !== null) && <details><summary>本轮响应时间</summary>
          {firstToken !== null && <p>首字 {firstToken} 毫秒</p>}{firstAudio !== null && <p>首段声音 {firstAudio} 毫秒</p>}
        </details>}
        <div className="iv-row">{voiceEngine !== 'text' && <button className="iv-btn" onClick={() => activeVoice ? stopVoice() : speak('你好，我们开始今天的模拟面试。')}>{activeVoice ? '停止试听' : '试听'}</button>}
          <button className="iv-btn" style={primary} onClick={() => {stopVoice(); setSettingsOpen(false)}}>完成</button></div>
      </div>
    </ActionDialog>}
    {finishOpen && <ActionDialog label="提前结束面试" onClose={() => setFinishOpen(false)}>
      <div className="iv-dialog">
        <h2>提前结束面试？</h2>
        <p>将关闭摄像头和麦克风，根据已核验的 {history.length + (answer ? 1 : 0)} 次回答生成报告。本次练习无法继续。</p>
        <div className="iv-row"><button className="iv-btn" style={primary} onClick={() => setFinishOpen(false)}>继续面试</button>
          <button className="iv-btn" onClick={finishInterview}>结束并生成报告</button></div>
      </div>
    </ActionDialog>}
    <div className="iv-split">
      {stage !== 'report' && <aside className="iv-side" style={surface}>
        <div className="iv-presence">
          <img src={`${import.meta.env.BASE_URL}media/interview/interviewer-idle.jpg`} alt="AI 面试官"/>
          {!mediaError && <video ref={avatar} src={asset} preload="none" loop playsInline muted
            onError={() => setMediaError(true)} data-active={speaking} aria-label="面试官"/>}
        </div>
        <div className="iv-side-text">
          <h2>星图面试官</h2>
          <p role="status"><span className="iv-dot" data-live={media.listening || speaking}/>{status}</p>
          <p className="iv-small">AI 合成形象</p>
        </div>
      </aside>}
      <section aria-label="模拟面试练习区" className="iv-main" style={surface} ref={panel}>
        {checking && <div className="iv-setup">
          <label className="iv-role"><span>目标岗位</span>
            <div><input aria-label="目标岗位" value={role} onChange={e => selectRole(e.target.value)} maxLength={120}
              placeholder={profileLoading ? '正在读取求职意向…' : '输入岗位，如前端开发工程师'} />
              {!!role.trim() && <Check aria-hidden size={16} className="xt-check-icon"/>}
            </div>
          </label>
          <div className="iv-row iv-options">
            <button className="iv-link" aria-expanded={pickerOpen} onClick={() => setPickerOpen(open => !open)}>
              {pickerOpen ? '收起岗位图谱' : '从岗位图谱选择'}</button>
            {support === 'available' && !camera && !media.loading && !media.error && previewPractice}
          </div>
          {pickerOpen && <GraphRolePicker value={role} onChange={value => { selectRole(value); setPickerOpen(false) }}/>}
          {!voiceUnavailable && <>
            {profileError ? <div role="alert" className="iv-error">{profileError}
              <button className="iv-link" onClick={() => setProfileRevision(v => v + 1)}>重新读取资料</button></div>
              : <div className="iv-sources">
                {posting && <div><span>所选岗位</span><span>{posting.company || '按原招聘信息准备'}</span></div>}
                <div><span>个人资料</span><span>{profileLoading ? '正在读取…' : profileInfo?.profile_available ? '已关联' : '暂无，可直接练习'}</span></div>
                <div><span>最近简历</span><span>{profileLoading ? '正在读取…' : profileInfo?.resume_title || '暂无，按岗位要求练习'}</span></div>
              </div>}
            <div className="iv-row iv-count"><span>主问题数量</span>
              <div role="group" aria-label="主问题数量">{[6,7,8].map(n => <button key={n} className="iv-btn" aria-pressed={targetCount === n}
                onClick={() => setTargetCount(n)} style={targetCount === n ? primary : surface}>{n} 道</button>)}</div>
            </div>
            {!media.challenge && !media.enrolled && <p className="iv-hint">开始后将结合你的经历、岗位要求和题库提问。请在安静的环境佩戴耳机，听完问题后直接回答。</p>}
          </>}
          {support === 'loading' ? <p role="status" className="iv-hint">正在检查语音服务…</p> :
            support === 'unsupported' ? <div className="iv-error" role="alert">当前浏览器不支持声音核验，可以先看练习题。语音面试请用支持中文语音识别的 Chrome 或 Edge 打开星图的安全网址。</div>
            : support === 'offline' ? <div className="iv-error" role="alert"><span>声音核验暂不可用，可以先按岗位练习，无需开麦或开摄像头。</span>
              <button className="iv-link" onClick={media.recheck}>重新检查服务</button></div>
            : !camera && <p className="iv-small">检查设备需使用摄像头和麦克风。画面仅在本机检测。语音转写可能使用浏览器厂商的在线服务，星图接收分段录音做声音比对，不保存录音。结束时释放本次声音样本，异常退出后按会话时限清理。核验仅用于练习。</p>}
        </div>}
        {inRoom && <section aria-label="面试官字幕" className="iv-question">
          <div className="iv-row iv-index"><strong>第 {mainIndex} / {targetCount} 题</strong><span>{focus}</span></div>
          <div className="iv-progress" aria-hidden="true"><span style={{transform:`scaleX(${mainIndex / targetCount})`}}/></div>
          <p aria-live="polite" aria-busy={busy}>{question || '面试官正在准备问题…'}</p>
          {retryTurn && <div className="iv-error" role="alert">
            <span>{error} 回答仍在，暂停自动提交。</span>
            {history.length < 29 && <button disabled={busy || !media.allowed} onClick={() => void advance()} className="iv-link">重新提交回答</button>}
          </div>}
        </section>}
        {error && !retryTurn && <div role="alert" className="iv-error">
          <span>{error}</span>
          {stage === 'report' && !report ? <button className="iv-link" disabled={busy} onClick={() => void generateReport(history)}>重新生成报告</button>
            : <button className="iv-link" onClick={() => setError('')}>关闭提示</button>}
        </div>}
        {stage !== 'report' && <>
          <div className="iv-preview" hidden={!camera} data-large={largePreview}>
            <video ref={preview} aria-label="我的画面" muted playsInline/>
            <span>仅本地预览</span>
            <div className="iv-row">
              <button onClick={() => setLargePreview(v => !v)} aria-label={largePreview ? '缩小我的画面' : '放大我的画面'} aria-pressed={largePreview}>
                {largePreview ? <Minimize2 size={17}/> : <Maximize2 size={17}/>}</button>
              <button onClick={turnOff} aria-label="关闭摄像头" title="同时关闭麦克风"><CameraOff size={17}/></button>
            </div>
          </div>
          {media.loading && !atDeviceCheck && <div role="status" className="iv-row iv-notice"><Loader2 size={16} className="animate-spin"/>正在检查设备…
            <button className="iv-link" onClick={turnOff}>取消</button></div>}
          {camera && !media.loading && <div className="iv-notice">
            <p role="status">{media.vision.allowed
              ? media.processing ? '正在识别与核验声音…' : media.enrolled && !media.challenge ? '画面正常，声音已核验' : '画面正常'
              : media.vision.message}</p>
            {media.challenge && <div className="iv-challenge">
              <strong>{media.enrolled ? '朗读口令，复核后继续' : '请读出口令，至少持续 4 秒'}</strong>
              <p>{media.challenge.phrase}</p>
              <div className="iv-row"><span>读完停顿后自动提交</span>
                <button disabled={media.processing || media.loading} onClick={media.newChallenge} className="iv-link">更换口令</button></div>
            </div>}
          </div>}
          {media.error && !atDeviceCheck && <div role="alert" className="iv-error">{media.error}</div>}
          {inRoom && !camera && !media.loading && <button className="iv-btn" onClick={media.prepare}>
            <Camera size={17}/>重新检查设备</button>}
        </>}
        {inRoom && answer && <div className="iv-answer"><strong>你的回答</strong><p>{answer}</p></div>}
        {inRoom && !answer && prepared && <p className="iv-small">
          {prepared.resume_title && '已关联简历 · '}
          {prepared.evidence_scope === 'selected'
            ? prepared.job_evidence_count ? '参考所选招聘信息' : '原招聘信息暂时无法核对，按岗位方向练习'
            : prepared.job_evidence_count ? `参考近期 ${prepared.job_evidence_count} 条招聘信息` : '按岗位方向练习'}
          {prepared.question_bank_count > 0 && ` · ${prepared.question_bank_count} 道专项题`}
        </p>}
        {stage === 'report' && <section aria-label="本次练习反馈" className="iv-results">
          <p role="status" className="iv-hint">{exported ? '已发起下载，可在浏览器的下载列表中查看报告。' : '摄像头与麦克风已关闭。离开页面前可下载报告。'}</p>
          {busy && <div role="status" className="iv-row"><Loader2 size={18} className="animate-spin"/>正在根据 {history.length} 次回答生成报告…</div>}
          {report && <>
            <h2 className="iv-row"><CheckCircle2 size={20} className="xt-check-icon"/>面试完成，看看你的练习反馈</h2>
            <p>{report.summary}</p>
            <p className="iv-small">{report.notice}</p>
          </>}
          {history.map((item,i) => {
            const detail = report?.items[i]
            return <article key={i} style={surface}>
              <h3>第 {i+1} 轮{detail ? '反馈' : '回答'}</h3>
              <p>{item.question}</p>
              {detail && <>
                <blockquote>“{detail.quote}”</blockquote>
                <p><b>亮点　</b>{detail.strength}</p><p><b>建议　</b>{detail.improvement}</p>
                <details><summary>参考回答思路</summary><p>{detail.outline}</p></details>
              </>}
              <details><summary>我的回答</summary><p>{item.answer}</p></details>
            </article>
          })}
        </section>}
        <footer className="iv-actions" style={surface}>
          {atDeviceCheck && !media.loading && media.error && <div role="alert" className="iv-error">{media.error}{previewPractice}</div>}
          {atDeviceCheck && media.loading ? <>
            <span role="status" className="iv-notice">正在检查设备…</span>
            <button className="iv-btn" onClick={turnOff}>取消</button>
          </> : checking ? (voiceUnavailable
            ? <button className="iv-btn" aria-haspopup="dialog" onClick={() => setWarmupRole(role.trim())} style={primary}>先看练习题</button>
            : <button className="iv-btn" disabled={!enabled} onClick={startRoom} style={primary}>
              {media.loading || media.processing ? <Loader2 size={16} className="animate-spin"/> : <Video size={16}/>}{label}</button>)
          : inRoom ? <>
            <button className="iv-btn" disabled={!media.allowed || busy || retryTurn} onClick={toggleAuto}
              aria-label={autoMic ? '暂停麦克风' : '恢复麦克风'} style={media.listening ? primary : surface}>
              {autoMic ? <Mic size={17}/> : <MicOff size={17}/>}{autoMic ? '暂停' : '恢复'}</button>
            {voiceEngine !== 'text' && <button className="iv-btn" disabled={!activeVoice && (busy || !question || !media.allowed)}
              onClick={() => activeVoice ? stopVoice() : speak(question)}>
              {activeVoice ? <VolumeX size={17}/> : <Volume2 size={17}/>}{activeVoice ? '打断' : '再听一遍'}</button>}
            <button className="iv-btn" disabled={busy || media.processing || (!history.length && !answer.trim())} onClick={() => {stopVoice(); stopListening(); setFinishOpen(true)}}>结束面试</button>
          </> : report ? <>
            <button className="iv-btn" disabled={downloading} style={primary} onClick={download}>
              {downloading ? <Loader2 size={16} className="animate-spin"/> : <Download size={16}/>}{downloading ? '正在导出…' : '下载 PDF 报告'}</button>
            <button className="iv-btn" disabled={downloading} onClick={reset}>再练一次</button>
            <button className="iv-btn" disabled={downloading} onClick={() => setPage('learning')}>去学习中心</button>
          </> : null}
        </footer>
      </section>
    </div>
  </section>
}
