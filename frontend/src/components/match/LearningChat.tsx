import { isCompositionKey } from '../../lib/textInput'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useMatchSession } from '../../lib/matchSession'

interface Props {
  jobId: number
  title: string
  phases: string[]
  remaining: string[]
}
interface Turn { role: 'user' | 'assistant'; content: string }

export default function LearningChat({ jobId, title, phases, remaining }: Props) {
  const session = useMatchSession()
  const [chat, setChat] = useState<Turn[]>([])
  const [draft, setDraft] = useState<string>(() => {
    try {
      const saved = JSON.parse(session.getItem('jt_learning_draft') || 'null')
      return saved?.id === jobId && typeof saved.text === 'string' ? saved.text : ''
    } catch { return '' }
  })
  const [question, setQuestion] = useState('')
  const [problem, setProblem] = useState('')
  const active = useRef<AbortController | null>(null)
  const view = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const input = useRef<HTMLInputElement>(null)
  const latest = useRef(draft)

  useLayoutEffect(() => {
    latest.current = draft || question
    const node = view.current
    if (node && follow.current) node.scrollTop = node.scrollHeight
  }, [chat, draft, question, problem])

  useEffect(() => () => {
    active.current?.abort()
    active.current = null
    if (latest.current) session.setItem('jt_learning_draft', JSON.stringify({ id: jobId, text: latest.current }))
    else session.removeItem('jt_learning_draft')
  }, [session, jobId])

  async function send() {
    const text = draft.trim()
    if (!text || active.current || !session.current()) return
    const op = new AbortController()
    active.current = op
    follow.current = true
    setDraft('')
    setQuestion(text)
    setProblem('')
    const timer = window.setTimeout(() => op.abort(), 35000)
    try {
      const response = await fetch('/api/chat', {
        method: 'POST', signal: op.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: text, history: chat.slice(-6),
          diagnosis: { miss_skills: remaining, phases, target_job: title } }),
        cache: 'no-store',
      })
      if (!response.ok) {
        if (response.status === 429) { setProblem('刚才提问较多，请稍后重试。'); return }
        if ([401, 403].includes(response.status)) { setProblem('登录已过期，请重新登录。'); return }
        throw new Error()
      }
      const data = await response.json()
      if (active.current !== op || !session.current()) return
      if (typeof data.answer !== 'string' || !data.answer.trim()) throw new Error()
      setChat(prev => [...prev, { role: 'user', content: text }, { role: 'assistant', content: data.answer }])
      setQuestion('')
    } catch {
      if (active.current === op) setProblem('这次未收到回答。你可以继续编辑，或先查看学习资源。')
    } finally {
      window.clearTimeout(timer)
      if (active.current === op) active.current = null
    }
  }

  function editAgain() {
    active.current?.abort()
    active.current = null
    if (!draft.trim()) setDraft(question)
    setQuestion('')
    setProblem('')
    window.requestAnimationFrame(() => input.current?.focus())
  }

  const pending = !!question && !problem
  return (
    <section className="rounded-2xl border flex flex-col lg:sticky lg:top-24 overflow-hidden"
      style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)', height: 'min(440px, 80dvh)' }}>
      <div className="flex items-center gap-3 px-5 py-4 border-b" style={{ borderColor: 'var(--color-outline-variant)' }}>
        <img src="/mascot/xiaogui/idle.png" alt="" className="h-10 w-10 rounded-xl object-contain" />
        <h2 className="text-sm font-semibold">小星 · 学习助手</h2>
      </div>
      <div ref={view} role="log" aria-label="学习问答" className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3 [overflow-wrap:anywhere]"
        onScroll={e => { const n = e.currentTarget; follow.current = n.scrollHeight - n.scrollTop - n.clientHeight < 40 }}>
        {!chat.length && !question && <p className="text-sm leading-6" style={{ color: 'var(--color-on-surface-variant)' }}>
          {remaining.length ? `可以问我，怎样用一个小项目练习 ${remaining[0]}，为「${title}」做准备。`
            : `可以让我根据「${title}」的要求，帮你设计一次项目练习。`}
        </p>}
        {chat.map((turn, index) => (
          <p key={index} className="max-w-[90%] rounded-2xl px-4 py-3 text-sm leading-6 whitespace-pre-wrap"
            style={turn.role === 'user' ? { marginLeft: 'auto', background: 'var(--color-primary)', color: 'var(--color-on-primary)' }
              : { background: 'var(--color-surface)' }}>{turn.content}</p>
        ))}
        {question && <>
          <p className="max-w-[90%] ml-auto rounded-2xl px-4 py-3 text-sm" style={{ background: 'var(--color-primary)', color: 'var(--color-on-primary)' }}>{question}</p>
          <p role="status" className="text-sm">{problem || '小星正在整理回答…'}</p>
          {problem && !draft.trim() && <button className="underline text-sm" onClick={editAgain}>编辑原问题</button>}
        </>}
      </div>
      <div className="p-4 border-t flex gap-2" style={{ borderColor: 'var(--color-outline-variant)' }}>
        <input maxLength={2000} value={draft} ref={input} onChange={e => setDraft(e.target.value)} readOnly={pending}
          onKeyDown={e => { if (e.key === 'Enter' && !isCompositionKey(e.nativeEvent) && !e.repeat) void send() }}
          aria-label="学习问题" placeholder={pending ? '等待回答…' : '输入学习问题'} className="min-w-0 flex-1 rounded-xl border px-3 py-2 text-base sm:text-sm"
          style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface)' }} />
        <button onClick={pending ? editAgain : send} disabled={!pending && !draft.trim()}
          className="px-4 min-h-11 rounded-xl text-sm font-semibold disabled:opacity-50"
          style={{ background: 'var(--color-primary)', color: 'var(--color-on-primary)' }}>{pending ? '停止' : '发送'}</button>
      </div>
    </section>
  )
}
