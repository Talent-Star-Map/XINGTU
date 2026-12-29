import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { careerApi, careerThreadKey, careerToken as token, careerTurn, initializeCareer, type CareerEvent, type CareerThread } from '../../lib/careerApi'
import { kgApi, type ChatAttachment } from '../kg/api'

export type Message = { id: string; role: string; content: string; metadata?: { run_id?: string; events?: CareerEvent[] } }
type Draft = { text: string; github: string; files: ChatAttachment[] }
type Command = { text: string; job?: string; query?: string }
type Turn = { message: string; source_job_key?: string; job_query?: string; attachment_ids: string[]; github_url?: string; request_id: string }
type Failure = { message: string; making?: boolean; job?: string; retry?: Turn; recover?: boolean; restoreText?: string }
const empty: Draft = { text: '', github: '', files: [] }
const key = () => crypto.randomUUID?.() || Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8, '0')).join('')
const waiting = ['pending', 'running', 'reviewing']
const isResume = (text: string) => /简历|继续制作/.test(text)

function failureFor(event: CareerEvent, turn?: Turn): Failure {
  const making = event.making ?? isResume(turn?.message || '')
  const message = event.reason === 'target' ? '无法读取这条招聘信息，请重新选择岗位。'
    : event.reason === 'timeout' ? '这次等待时间过长，请重试。'
    : making ? '暂时无法完成岗位定制。可以先按原资料起草，稍后再试 AI 定制。'
    : '小星暂时没能完成这次请求，请稍后再试。'
  return { message, making, job: event.job_title, retry: event.reason === 'target' ? undefined : turn }
}

export function useCareerSession(active: boolean) {
  const [threads, setThreads] = useState<CareerThread[]>([])
  const [tid, setTid] = useState('')
  const [messages, setMessages] = useState<Message[]>([])
  const [events, setEvents] = useState<CareerEvent[]>([])
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const [stoppable, setStoppable] = useState('')
  const [stopping, setStopping] = useState(false)
  const [stopNote, setStopNote] = useState('')
  const [loading, setLoading] = useState(true)
  const [failure, fail] = useState<Failure>()
  const [memory, setMemory] = useState<any[] | null>(null)
  const [remember, setRemember] = useState(true)
  const [setting, setSetting] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [draft, showDraft] = useState<Draft>(empty)
  const drafts = useRef(new Map<string, Draft>())
  const actor = useRef('')
  const generation = useRef(0)
  const pending = useRef<AbortController | null>(null)
  const polling = useRef<ReturnType<typeof setTimeout> | null>(null)
  const resumePoll = useRef<(() => void) | null>(null)
  const visible = useRef(false)
  const lastRead = useRef(0)
  const uploadLock = useRef(false)
  const current = (seq: number) => seq === generation.current && actor.current === token()

  function update(patch: Partial<Draft>, id = tid) {
    const next = { ...drafts.current.get(id) || empty, ...patch }
    if (next.files.length || next.text || next.github) drafts.current.set(id, next)
    else drafts.current.delete(id)
    showDraft(next)
  }

  function pausePoll() {
    if (polling.current) clearTimeout(polling.current)
    polling.current = null
  }

  function stop() {
    setStoppable('')
    setStopping(false)
    setStopNote('')
    pausePoll()
    resumePoll.current = null
    pending.current?.abort()
    pending.current = null
    return ++generation.current
  }

  async function sync(id: string, seq: number, recovery?: Turn, cached?: { runId: string; rows: Message[] }) {
    try {
      const run = await careerApi('/threads/' + id + '/run')
      if (!current(seq)) return
      const running = waiting.includes(run?.status)
      // During recovery only the progress changes. Read the transcript after
      // the result commits so a concurrent answer can never be missed.
      const rows: Message[] = running && cached && cached.runId === run.id
        ? cached.rows : await careerApi('/threads/' + id + '/messages')
      if (!current(seq)) return
      lastRead.current = Date.now()
      const live: CareerEvent[] = run?.events || []
      const done = rows.some(m => m.role === 'assistant' && m.metadata?.run_id === run?.id)
      const user = rows.find(m => m.role === 'user' && m.metadata?.run_id === run?.id)
      const error = live.find(e => e.event === 'error')
      setMessages(rows)
      setBusy(running)
      setLoading(false)
      setStoppable(run?.status === 'reviewing' ? run.id : '')
      setEvents(done ? [] : live.filter(e => !['status', 'error'].includes(e.event)))
      if (running) {
        setStatus(live.filter(e => e.event === 'status').pop()?.message || '正在恢复任务进度…')
        const resume = () => {
          pausePoll()
          resumePoll.current = null
          if (current(seq)) void sync(id, seq, recovery, { runId: run.id, rows })
        }
        resumePoll.current = resume
        if (visible.current) polling.current = setTimeout(resume, 1500)
        return
      }
      setStatus('')
      if (error || run?.status === 'failed') {
        // A refreshed page no longer owns the temporary files or the repository link.
        if (run?.requires_material && !recovery) {
          fail({
            message: '这次请求未完成。请重新添加文件或仓库链接，再发送原问题。',
            restoreText: user?.content,
          })
          return
        }
        const retry = recovery ? { ...recovery, request_id: key() } : user ? {
          message: user.content, request_id: key(), attachment_ids: [],
          source_job_key: error?.job_key || undefined, job_query: run?.job_query || undefined,
        } : undefined
        fail(failureFor(error || { event: 'error' }, retry))
      }
    } catch {
      if (!current(seq)) return
      polling.current = null
      fail({ message: '无法读取这次对话，已有内容已保留。', recover: true })
      setLoading(false)
      setBusy(false)
      setStatus('')
    }
  }

  async function cancel() {
    if (!stoppable || stopping || !busy || actor.current !== token()) return
    const seq = generation.current
    setStopping(true)
    setStopNote('')
    try {
      const data = await careerApi('/runs/' + stoppable + '/cancel', 'POST')
      if (!current(seq)) return
      if (data.status === 'cancelled') {
        const next = stop()
        await sync(tid, next)
      } else if (waiting.includes(data.status)) {
        setStopNote('正在切换步骤，请稍候。')
      }
    } catch {
      if (current(seq)) setStopNote('暂时无法确认是否停止，正在等待结果。')
    } finally {
      if (current(seq)) setStopping(false)
    }
  }

  async function select(thread: CareerThread) {
    const seq = stop()
    const id = thread.id
    setLoading(true)
    setTid(id)
    setMemory(null)
    setRemember(thread.metadata?.memory_enabled !== false)
    setSetting(false)
    fail(undefined)
    setEvents([])
    setStatus('')
    setMessages([])
    setBusy(false)
    // Text entered before the first thread loads belongs to this account's
    // initial conversation. Later thread switches use only their own drafts.
    const initialDraft = drafts.current.get('')
    if (initialDraft) {
      drafts.current.delete('')
      if (!drafts.current.has(id)) drafts.current.set(id, initialDraft)
    }
    showDraft(drafts.current.get(id) || empty)
    try { localStorage.setItem(careerThreadKey(), id) } catch { /* Selection is optional. */ }
    await sync(id, seq)
  }

  async function refresh(background = false) {
    const seq = stop()
    const nextActor = token()
    if (actor.current !== nextActor) {
      drafts.current.clear()
      setTid('')
      setThreads([])
      showDraft(empty)
      setMessages([])
      setEvents([])
      setMemory(null)
      setBusy(false)
    }
    actor.current = nextActor
    if (!background) setLoading(true)
    fail(undefined)
    try {
      const list = await initializeCareer()
      if (!current(seq)) return
      setThreads(list)
      if (background && tid) {
        // Never move a half-written message to a different thread on refocus.
        const existing = list.find(t => t.id === tid)
        if (existing) setRemember(existing.metadata?.memory_enabled !== false)
        await sync(tid, seq)
        return
      }
      let chosen = tid
      try { chosen ||= localStorage.getItem(careerThreadKey()) || '' } catch { /* Use the newest thread. */ }
      await select(list.find(t => t.id === chosen) || list[0])
    } catch {
      if (!current(seq)) return
      setLoading(false)
      fail({ message: '暂时无法连接小星。可以重新连接，或先用已有资料做简历。', making: true, recover: true })
    }
  }

  // Keep an accepted turn alive across navigation. A hidden view never polls,
  // but resumes the same run (including its retry key) when it becomes visible.
  const wake = useEffectEvent(() => {
    if (!actor.current || actor.current !== token()) void refresh()
    else if (resumePoll.current) resumePoll.current()
    else if (!loading && !busy && !setting && !uploading && !failure && tid &&
      Date.now() - lastRead.current > 15_000) void refresh(true)
  })
  useEffect(() => () => { stop(); actor.current = '' }, [])
  useEffect(() => {
    if (!active) return
    const check = () => {
      visible.current = !document.hidden
      if (visible.current) wake()
      else pausePoll()
    }
    check()
    document.addEventListener('visibilitychange', check)
    return () => {
      visible.current = false
      pausePoll()
      document.removeEventListener('visibilitychange', check)
    }
  }, [active])

  async function newThread() {
    if (loading || uploading || setting) return
    const seq = generation.current
    setLoading(true)
    try {
      const thread = await careerApi('/threads', 'POST')
      if (!current(seq)) return
      setThreads(prev => [thread, ...prev])
      await select(thread)
    } catch {
      if (current(seq)) { setLoading(false); fail({ message: '未能新建对话，请稍后重试。' }) }
    }
  }

  async function uploadFiles(files: FileList | null) {
    if (!files?.length || uploadLock.current || pending.current) return
    const batch = Array.from(files)
    if (draft.files.length + batch.length > 4 || batch.some(f => f.size > 10 * 1024 * 1024)) {
      fail({ message: '最多添加 4 个文件，每个不超过 10 MB。' })
      return
    }
    const seq = generation.current
    uploadLock.current = true
    setUploading(true)
    fail(undefined)
    try {
      for (const file of batch) {
        const saved = await kgApi.uploadAttachment(file)
        if (!current(seq)) break
        update({ files: [...(drafts.current.get(tid)?.files || []), saved] })
      }
    } catch {
      if (current(seq)) fail({ message: '部分文件未能上传，请检查文件格式和网络。' })
    } finally {
      uploadLock.current = false
      setUploading(false)
    }
  }

  function removeFile(item: ChatAttachment) {
    update({ files: draft.files.filter(f => f.id !== item.id) })
    void kgApi.removeAttachment(item.id).catch(() => {})
  }

  async function send(command?: Command, retry?: Turn) {
    if (!tid || busy || loading || setting || uploadLock.current || pending.current || actor.current !== token()) return
    const message = (retry?.message || command?.text || draft.text).trim()
    if (!message) return
    const turn: Turn = retry || {
      message, request_id: key(), attachment_ids: command ? [] : draft.files.map(item => item.id),
      ...(command?.job ? { source_job_key: command.job } : {}),
      ...(command?.query ? { job_query: command.query } : {}),
      ...(!command && draft.github.trim() ? { github_url: draft.github.trim() } : {}),
    }
    const seq = ++generation.current
    pausePoll()
    resumePoll.current = null
    const controller = new AbortController()
    pending.current = controller
    setStoppable('')
    setStopNote('')
    setStopping(false)
    setBusy(true)
    fail(undefined)
    setStatus('正在处理你的请求…')
    setEvents([])
    // A button action never consumes a half-written message or its attachments.
    if (!command && !retry) update(empty)
    setThreads(prev => prev.map(t => t.id === tid && t.title === '与小星的对话' ? { ...t, title: message.slice(0, 28) } : t))
    setMessages(old => retry && old[old.length - 1]?.role === 'user' && old[old.length - 1]?.content === message
      ? old : [...old, { id: turn.request_id, role: 'user', content: message }])
    const result: CareerEvent[] = []
    let runId = ''
    let answer = ''
    let rejected = false
    try {
      await careerTurn(tid, turn, event => {
        if (!current(seq)) return
        if (event.event === 'run') runId = event.run_id
        else if (event.event === 'status') {
          setStatus(event.message)
          setStopNote('')
          setStoppable(event.can_stop ? runId : '')
        }
        else if (event.event === 'error') {
          rejected = true
          fail(failureFor(event, { ...turn, request_id: key() }))
        } else if (event.event === 'answer') answer = event.answer
        else {
          result.push(event)
          setEvents([...result])
        }
      }, controller.signal)
      if (!current(seq)) return
      if (!rejected && (answer || result.length)) {
        lastRead.current = Date.now()
        setMessages(old => [...old, { id: runId || key(), role: 'assistant', content: answer, metadata: { run_id: runId, events: result } }])
        setEvents([])
      } else if (!rejected) {
        await sync(tid, seq, turn)
      }
    } catch {
      if (controller.signal.aborted || !current(seq)) return
      if (runId) {
        await sync(tid, seq, turn)
      } else {
        // The server may already have accepted the request. Reuse its exact key.
        fail({ message: '连接中断，消息还在。请重新发送。', retry: turn, making: isResume(message) })
      }
    } finally {
      if (current(seq)) {
        pending.current = null
        if (!resumePoll.current) { setBusy(false); setStatus('') }
      }
    }
  }

  async function loadMemory() {
    const seq = generation.current
    try {
      const facts = await careerApi('/memory')
      if (current(seq)) setMemory(facts)
    } catch {
      if (current(seq)) fail({ message: '暂时无法读取个人记忆，请稍后重试。' })
    }
  }

  async function toggleRemember(next: boolean) {
    const seq = generation.current
    setSetting(true)
    try {
      await careerApi('/threads/' + tid, 'PATCH', { memory_enabled: next })
      if (!current(seq)) return
      setRemember(next)
      setThreads(old => old.map(t => t.id === tid ? { ...t, metadata: { ...t.metadata, memory_enabled: next } } : t))
    } catch {
      if (current(seq)) fail({ message: '设置未能保存，仍保留原来的选择。' })
    } finally {
      if (current(seq)) setSetting(false)
    }
  }

  return { threads, tid, select, refresh, newThread, messages, status, events, failure, fail,
    busy, loading, draft, update, send, uploading, uploadFiles, removeFile,
    stoppable, stopping, stopNote, cancel,
    memory, setMemory, loadMemory, remember, setting, toggleRemember }
}
export type CareerSession = ReturnType<typeof useCareerSession>
