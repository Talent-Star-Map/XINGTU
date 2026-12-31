import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { careerApi, careerThreadKey, careerToken as token, careerTurn, initializeCareer, type CareerEvent, type CareerThread } from '../../lib/careerApi'
import { kgApi, MaterialUploadError } from '../kg/api'

export type Message = { id: string; role: string; content: string; metadata?: { run_id?: string; events?: CareerEvent[] } }
type Material = { key: string; name: string } & (
  | { state: 'pending'; file: File }
  | { state: 'failed'; reason: string; file?: File }
  | { state: 'ready'; id: string; expiresAt: number; truncated: boolean }
)
type Draft = { text: string; github: string; files: Material[] }
type PendingFile = Extract<Material, { state: 'pending' }>
const expired = (item: Material) => item.state === 'ready' && item.expiresAt <= Date.now()
type Command = { text: string; job?: string; query?: string }
type Turn = { message: string; source_job_key?: string; job_query?: string; attachment_ids: string[]; github_url?: string; request_id: string }
type Failure = { message: string; making?: boolean; job?: string; retry?: Turn; recover?: boolean; retryCreation?: boolean; restoreText?: string }
const empty: Draft = { text: '', github: '', files: [] }
const key = () => crypto.randomUUID?.() || Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8, '0')).join('')
const waiting = ['pending', 'running', 'reviewing']
const isResume = (text: string) => /简历|继续制作/.test(text)

function failureFor(event: CareerEvent, turn?: Turn): Failure {
  if (event.reason === 'attachment' || event.reason === 'image') {
    const message = event.reason === 'attachment' ? '资料已失效或无法读取，请重新添加后发送。'
      : '暂时读不到图片，请改用文字或文档后再发送。'
    return { message, restoreText: turn?.message }
  }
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
  const creation = useRef<AbortController | null>(null)
  const polling = useRef<ReturnType<typeof setTimeout> | null>(null)
  const resumePoll = useRef<(() => void) | null>(null)
  const visible = useRef(false)
  const lastRead = useRef(0)
  const uploadLock = useRef(false)
  const upload = useRef<{ key: string; controller: AbortController } | null>(null)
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
    upload.current?.controller.abort()
    upload.current = null
    uploadLock.current = false
    setUploading(false)
    pending.current?.abort()
    pending.current = null
    creation.current?.abort()
    creation.current = null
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
        if (error?.reason === 'attachment' || error?.reason === 'image') {
          fail({ ...failureFor(error), restoreText: recovery?.message || user?.content })
          return
        }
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

  function enter(thread?: CareerThread, adoptDraft = false) {
    const seq = stop()
    const id = thread?.id || ''
    setLoading(true)
    setTid(id)
    setMemory(null)
    setRemember(thread?.metadata?.memory_enabled !== false)
    setSetting(false)
    fail(undefined)
    setEvents([])
    setStatus('')
    setMessages([])
    setBusy(false)
    // Only initialization and a successful create can claim the unassigned
    // draft. Opening history after a failed create must leave it alone.
    const initialDraft = adoptDraft && drafts.current.get('')
    if (initialDraft && id) {
      drafts.current.delete('')
      if (!drafts.current.has(id)) drafts.current.set(id, initialDraft)
    }
    showDraft(drafts.current.get(id) || empty)
    if (id) {
      try { localStorage.setItem(careerThreadKey(), id) } catch { /* Selection is optional. */ }
    }
    return seq
  }

  async function select(thread: CareerThread, adoptDraft = false) {
    if (uploadLock.current) return
    const seq = enter(thread, adoptDraft)
    await sync(thread.id, seq)
  }

  async function refresh(background = false) {
    const nextActor = token()
    if (actor.current === nextActor && uploadLock.current) return
    const seq = stop()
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
      await select(list.find(t => t.id === chosen) || list[0], !tid)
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
    if (loading || uploadLock.current || setting || creation.current || actor.current !== token()) return
    const seq = enter()
    const controller = new AbortController()
    creation.current = controller
    const timeout = window.setTimeout(() => controller.abort(), 20000)
    try {
      const thread = await careerApi('/threads', 'POST', undefined, controller.signal)
      if (!current(seq)) return
      if (!thread?.id || controller.signal.aborted) throw new Error('未收到对话编号')
      creation.current = null
      setThreads(prev => [thread, ...prev])
      // A newly created conversation has no messages or active run to fetch.
      enter(thread, true)
      lastRead.current = Date.now()
      setLoading(false)
    } catch {
      if (current(seq)) {
        setLoading(false)
        fail({ message: '未能新建对话。输入的内容已保留，尚未发送。', retryCreation: true })
      }
    } finally {
      window.clearTimeout(timeout)
      if (creation.current === controller) creation.current = null
    }
  }

  // Keep a stable slot while an upload resolves. Removing a pending item
  // must never reinsert it or replace edits made to the rest of the draft.
  const filesNow = () => drafts.current.get(tid)?.files || []
  function expireFiles() {
    const files = filesNow()
    if (!files.some(expired)) return
    update({ files: files.map(item => expired(item)
      ? { key: item.key, name: item.name, state: 'failed', reason: '文件已失效，请移除后重新添加' }
      : item) })
  }
  const checkExpiry = useEffectEvent(expireFiles)
  useEffect(() => {
    if (!active) return
    const next = Math.min(...draft.files.map(item => item.state === 'ready' ? item.expiresAt : Infinity))
    if (!Number.isFinite(next)) return
    const timer = window.setTimeout(() => checkExpiry(), Math.max(0, next - Date.now()) + 5)
    const onVisible = () => { if (!document.hidden) checkExpiry() }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [draft.files, active])

  async function uploadFiles(files: FileList | null, retry?: Material) {
    if ((!files?.length && !retry) || !tid || uploadLock.current || pending.current ||
        busy || loading || actor.current !== token()) return
    const batch: PendingFile[] = retry?.state === 'failed' && retry.file
      ? [{ ...retry, state: 'pending', file: retry.file }]
      : Array.from(files || [], file => ({ key: key(), name: file.name, state: 'pending', file }))
    if (!batch.length) return
    const next = retry ? filesNow().map(item => item.key === retry.key ? batch[0] : item) : [...filesNow(), ...batch]
    if (next.length > 4) {
      fail({ message: '一次最多添加 4 份资料。这批文件尚未上传，请减少数量后重新选择。' })
      return
    }
    const seq = generation.current
    uploadLock.current = true
    setUploading(true)
    update({ files: next })
    try {
      for (const item of batch) {
        if (!current(seq)) break
        if (!filesNow().some(f => f.key === item.key)) continue
        const controller = new AbortController()
        upload.current = { key: item.key, controller }
        const timeout = window.setTimeout(() => controller.abort(), 60_000)
        let result: Material
        try {
          const saved = await kgApi.uploadAttachment(item.file, controller.signal)
          if (!current(seq)) break
          if (!filesNow().some(f => f.key === item.key)) {
            void kgApi.removeAttachment(saved.id).catch(() => {})
            continue
          }
          result = { key: item.key, name: item.name, state: 'ready', id: saved.id, truncated: saved.truncated,
            expiresAt: Date.now() + 1000 * (saved.expires_in ?? 3600) }
        } catch (error) {
          if (!current(seq)) break
          const issue = error instanceof MaterialUploadError ? error
            : new MaterialUploadError(controller.signal.aborted ? '上传超时' : '网络中断，上传失败', true)
          result = { key: item.key, name: item.name, state: 'failed', reason: issue.message,
            file: issue.retryable ? item.file : undefined }
        } finally {
          window.clearTimeout(timeout)
          if (upload.current?.controller === controller) upload.current = null
        }
        update({ files: filesNow().map(f => f.key === item.key ? result : f) })
      }
    } finally {
      if (generation.current === seq) {
        uploadLock.current = false
        setUploading(false)
      }
    }
  }

  function removeFile(item: Material) {
    if (actor.current !== token()) return
    if (upload.current?.key === item.key) upload.current.controller.abort()
    update({ files: filesNow().filter(f => f.key !== item.key) })
    if (item.state === 'ready') void kgApi.removeAttachment(item.id).catch(() => {})
  }

  async function send(command?: Command, retry?: Turn) {
    if (!tid || busy || loading || setting || uploadLock.current || pending.current || actor.current !== token()) return
    const message = (retry?.message || command?.text || draft.text).trim()
    if (!message) return
    const materials = command || retry ? [] : filesNow()
    if (materials.some(file => file.state !== 'ready' || expired(file))) {
      expireFiles()
      return
    }
    const turn: Turn = retry || {
      message, request_id: key(), attachment_ids: materials.flatMap(item => item.state === 'ready' ? [item.id] : []),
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
