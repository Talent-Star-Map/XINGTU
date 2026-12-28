import { useState, useEffect, useRef, useLayoutEffect } from 'react'
import { X, Send, Loader2 } from 'lucide-react'

interface Message {
  id: number
  sender_type: string
  sender_id: number
  content: string
  is_read: number
  created_at: string
}

interface Candidate {
  id: number
  name: string
  job_title: string
  match: number | null
}

interface ChatDialogProps {
  open: boolean
  onClose: () => void
  matchRecordId: number
  candidate: Candidate
  /** 谁在用这个弹窗：enterprise（默认，TalentSearch/消息页）或 jobseeker（求职端消息页） */
  role?: 'enterprise' | 'jobseeker'
}

// Drafts never leave this tab. A late acknowledgement belongs to its original conversation.
type Draft = { value: string; pending?: Promise<void>; warning?: string }
const drafts = new Map<string, Draft>()

export default function ChatDialog(props: ChatDialogProps) {
  if (!props.open) return null
  const user = JSON.parse(localStorage.getItem('xingtu_user') || 'null')
  const id = [props.role || 'enterprise', user?.id, props.matchRecordId].join(':')
  return <Conversation key={id} {...props} id={id} />
}

function Conversation({ id, onClose, matchRecordId, candidate, role = 'enterprise' }: ChatDialogProps & { id: string }) {
  const [draft] = useState<Draft>(() => drafts.get(id) || { value: '' })
  const [messages, setMessages] = useState<Message[]>([])
  const [input, setInput] = useState(draft.value)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const [sending, setSending] = useState(!!draft.pending)
  const [warning, warn] = useState(draft.warning)
  const scrollRef = useRef<HTMLDivElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const apiBase = '/api/' + role

  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function load() {
      setLoading(true)
      setFailed(false)
      try {
        if (draft.pending) {
          await draft.pending
          if (signal.aborted) return
          setSending(false)
          setInput(draft.value)
          warn(draft.warning)
        }
        const res = await fetch(apiBase + '/messages/' + matchRecordId + '?size=100', { signal })
        const body = await res.json()
        if (!res.ok || !body.success || !Array.isArray(body.data?.messages)) throw Error()
        if (signal.aborted) return
        setMessages(body.data.messages)
        fetch(apiBase + '/messages/read?match_record_id=' + matchRecordId, { method: 'POST' })
          .then(r => r.json())
          .then(d => { if (d.success) window.dispatchEvent(new Event('xingtu:msg-read')) })
          .catch(() => {})
      } catch {
        if (!signal.aborted) setFailed(true)
      } finally {
        if (!signal.aborted) setLoading(false)
      }
    }
    load()
    return () => controller.abort()
  }, [apiBase, draft, matchRecordId, retry])

  useLayoutEffect(() => {
    const list = scrollRef.current
    if (list && !loading) list.scrollTop = list.scrollHeight
  }, [messages, loading])

  function edit(text: string) {
    draft.value = text
    draft.warning = undefined
    if (text) drafts.set(id, draft)
    else drafts.delete(id)
    warn(undefined)
    setInput(text)
  }

  function handleSend() {
    const content = input.trim()
    if (!content || loading || failed || draft.pending) return
    setSending(true)
    warn(undefined)
    draft.pending = fetch(apiBase + '/messages', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ match_record_id: matchRecordId, content }),
      signal: AbortSignal.timeout(30000),
    }).then(async r => {
      const result = await r.json()
      if (!r.ok || !result.success || !result.data?.id) {
        draft.warning = '发送失败，内容已保留。请稍后重试。'
        return
      }
      setMessages(prev => [...prev, { ...result.data, content, sender_type: role }])
      edit('')
    }).catch(() => {
      draft.warning = '未确认是否送达。请先重新打开会话核对，避免重复发送。'
    }).finally(() => {
      draft.pending = undefined
      warn(draft.warning)
      setSending(false)
      if (dialog.current?.open) field.current?.focus({ preventScroll: true })
    })
  }

  return (
    <dialog ref={dialog} className="xt-chat-dialog rounded-2xl border" aria-label={'与' + candidate.name + '沟通'}
      onCancel={e => { e.preventDefault(); onClose() }}
      onClick={e => { if (e.target === dialog.current) onClose() }}>
      <div className="h-full flex flex-col overflow-hidden">
        {/* 头部 */}
        <div className="flex items-center justify-between px-6 py-4 border-b shrink-0"
          style={{ borderColor: 'var(--color-outline-variant)' }}>
          <div className="min-w-0 flex items-center gap-3">
            <div className="shrink-0 w-10 h-10 rounded-full flex items-center justify-center text-base font-semibold"
              style={{ background: 'var(--color-primary-fixed)', color: 'var(--color-primary)' }}>
              {candidate.name[0]}
            </div>
            <div className="min-w-0">
              <p className="truncate text-base font-medium" style={{ color: 'var(--color-on-surface)' }}>{candidate.name}</p>
              <p className="truncate text-sm" style={{ color: 'var(--color-on-surface-variant)' }}>
                {candidate.job_title || '未指定岗位'}{candidate.match != null && <> · 匹配度 {candidate.match}%</>}
              </p>
            </div>
          </div>
          <button aria-label="关闭对话" onClick={onClose} className="shrink-0 p-2 rounded-lg transition-colors hover:bg-[var(--color-surface-container-high)]">
            <X className="h-5 w-5" style={{ color: 'var(--color-on-surface-variant)' }} />
          </button>
        </div>

        {/* 消息列表 */}
        <div role="log" ref={scrollRef} className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
          {failed ? (
            <div className="text-center py-8 text-sm" role="alert">
              暂时无法读取消息。
              <button className="underline p-2" onClick={() => setRetry(n => n + 1)}>重试</button>
            </div>
          ) : loading ? (
            <div className="flex items-center justify-center py-20 gap-2.5" style={{ color: 'var(--color-on-surface-variant)' }}>
              <Loader2 className="h-5 w-5 animate-spin" />
              <span className="text-base">加载消息</span>
            </div>
          ) : messages.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-20 gap-2">
              <p className="text-base" style={{ color: 'var(--color-on-surface-variant)' }}>暂无消息</p>
              <p className="text-sm" style={{ color: 'var(--color-on-surface-variant)', opacity: 0.6 }}>发送第一条消息开始沟通</p>
            </div>
          ) : (
            messages.map(msg => {
              const isMine = msg.sender_type === role
              return (
                <div key={msg.id} className={`flex ${isMine ? 'justify-end' : 'justify-start'}`}>
                  <div className={`max-w-[75%] rounded-2xl px-4 py-2.5 text-base`}
                    style={{
                      background: isMine ? 'var(--color-primary)' : 'var(--color-surface-container-high)',
                      color: isMine ? 'white' : 'var(--color-on-surface)',
                    }}>
                    <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{msg.content}</p>
                    <p className="text-xs mt-1 opacity-60 text-right">
                      {msg.created_at?.slice(11, 16) || ''}
                    </p>
                  </div>
                </div>
              )
            })
          )}
        </div>

        {warning && <p className="px-5 pb-2 text-sm" role="alert">{warning}</p>}
        <div className="shrink-0 px-6 py-4 border-t flex items-center gap-3"
          style={{ borderColor: 'var(--color-outline-variant)' }}>
          <input
            ref={field} value={input} maxLength={2000} aria-label="输入消息"
            onChange={e => edit(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && !e.repeat && e.keyCode !== 229) {
                e.preventDefault()
                handleSend()
              }
            }}
            placeholder="输入消息" readOnly={sending}
            className="min-w-0 flex-1 h-11 px-4 rounded-lg border text-base outline-none focus:border-[color:var(--color-primary)] disabled:opacity-50"
            style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface)', color: 'var(--color-on-surface)' }}
          />
          <button
            onClick={handleSend}
            aria-label={sending ? '发送中' : '发送'} disabled={!input.trim() || sending || loading || failed}
            className="h-11 w-11 rounded-lg flex items-center justify-center transition-colors disabled:opacity-50"
            style={{ background: 'var(--color-primary)', color: 'white' }}
          >
            {sending ? <Loader2 className="h-5 w-5 animate-spin" /> : <Send className="h-5 w-5" />}
          </button>
        </div>
      </div>
    </dialog>
  )
}
