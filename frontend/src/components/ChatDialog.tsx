import { isCompositionKey } from '../lib/textInput'
import { useState, useEffect, useRef, memo, useCallback } from 'react'
import { X, Send, Loader2 } from 'lucide-react'

import { useMessageDrafts, type Draft } from '../lib/MessageDrafts'
import ActionDialog from './ActionDialog'
import { useMessageHistory, type Message } from './useMessageHistory'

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

export default function ChatDialog(props: ChatDialogProps) {
  if (!props.open) return null
  const id = [props.role || 'enterprise', props.matchRecordId].join(':')
  return <Conversation key={id} {...props} id={id} />
}

function Conversation({ id, onClose, matchRecordId, candidate, role = 'enterprise' }: ChatDialogProps & { id: string }) {
  const drafts = useMessageDrafts()
  const [reconciled, setReconciled] = useState(false)
  const [draft] = useState<Draft>(() => drafts.get(id) || { value: '' })
  const [waiting] = useState(() => draft.pending)
  const [initializing, setInitializing] = useState(!!waiting)
  const history = useMessageHistory(role, matchRecordId, initializing)
  const { messages, ready, error, paused } = history
  const company = role === 'jobseeker' ? history.company || candidate.name : undefined
  const peer = role === 'jobseeker' && paused ? '企业待核验' : company || candidate.name
  const [addressedTo, setAddressedTo] = useState(draft.company)
  const changed = !paused && !!addressedTo && !!company && addressedTo !== company
  // Let the browser retain caret, selection, undo and IME state while typing.
  const [hasText, setHasText] = useState(() => !!draft.value.trim())
  const [sending, setSending] = useState(!!draft.pending)
  const [warning, warn] = useState(draft.warning)
  const field = useRef<HTMLTextAreaElement>(null)
  const apiBase = '/api/' + role

  useEffect(() => {
    if (!waiting) return
    let open = true
    waiting.then(() => {
      if (!open) return
      setSending(false)
      if (field.current) field.current.value = draft.value
      setHasText(!!draft.value.trim())
      setAddressedTo(draft.company)
      warn(draft.warning)
      setInitializing(false)
    })
    return () => { open = false }
  }, [draft, waiting])

  const edit = useCallback((text: string) => {
    setReconciled(false)
    draft.afterId = undefined
    draft.company = text ? draft.company || company : undefined
    setAddressedTo(draft.company)
    draft.value = text
    draft.warning = undefined
    if (text) drafts.set(id, draft)
    else drafts.delete(id)
    warn(undefined)
    if (field.current && field.current.value !== text) field.current.value = text
    setHasText(!!text.trim())
  }, [drafts, id, draft, company])

  useEffect(() => {
    if (sending || !ready || draft.afterId === undefined) return
    const after = draft.afterId
    if (messages.some(m => m.id > after && m.sender_type === role && m.content === draft.value.trim())) {
      edit('')
      setReconciled(true)
    }
  }, [draft, edit, messages, ready, role, sending])

  function confirmCompany() {
    draft.company = company
    setAddressedTo(company)
    draft.warning = undefined
    warn(undefined)
    field.current?.focus({ preventScroll: true })
  }

  function handleSend() {
    const content = draft.value.trim()
    if (!content || !ready || paused || changed || draft.pending) return
    const after = draft.afterId ?? messages[messages.length - 1]?.id ?? 0
    setSending(true)
    warn(undefined)
    draft.pending = fetch(apiBase + '/messages', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ match_record_id: matchRecordId, content, after_id: after, expected_company: company }),
      signal: AbortSignal.timeout(30000),
    }).then(async r => {
      if (r.status >= 500) throw Error()
      const result = await r.json()
      if (!r.ok || !result.success || !result.data?.id) {
        if (result.error?.code === 'SEND_MESSAGE_ERROR') throw Error()
        if (r.status === 403 || r.status === 409) history.refresh()
        draft.warning = r.status === 403 ? '这条消息未发出，草稿已保留。'
          : [404, 409].includes(r.status) ? '岗位或会话已变化，消息已保留。请刷新后重新确认。'
          : '发送失败，内容已保留。请稍后重试。'
        return
      }
      history.sent({ ...result.data, content, sender_type: role })
      edit('')
    }).catch(() => {
      draft.afterId = after
      draft.warning = '暂未确认发送结果，原文已保留。请先核对消息记录。'
      history.refresh()
    }).finally(() => {
      draft.pending = undefined
      warn(draft.warning)
      setSending(false)
      if (document.activeElement === document.body) field.current?.focus({ preventScroll: true })
    })
  }

  return (
    <ActionDialog label={'与' + peer + '沟通'} className="xt-chat-dialog" onClose={onClose}>
      <div className="h-full flex flex-col overflow-hidden">
        {/* 头部 */}
        <div className="flex items-center justify-between px-6 py-4 border-b shrink-0"
          style={{ borderColor: 'var(--color-outline-variant)' }}>
          <div className="min-w-0 flex items-center gap-3">
            <div className="shrink-0 w-10 h-10 rounded-full flex items-center justify-center text-base font-semibold"
              style={{ background: 'var(--color-primary-fixed)', color: 'var(--color-primary)' }}>
              {Array.from(peer)[0]}
            </div>
            <div className="min-w-0">
              <p className="truncate text-base font-medium" style={{ color: 'var(--color-on-surface)' }} title={peer}>{peer}</p>
              <p className="truncate text-sm" style={{ color: 'var(--color-on-surface-variant)' }}>
                {candidate.job_title || '未指定岗位'}{!paused && candidate.match != null && <> · 匹配度 {candidate.match}%</>}
              </p>
            </div>
          </div>
          <button aria-label="关闭对话" onClick={onClose} className="shrink-0 size-11 grid place-items-center rounded-lg transition-colors hover:bg-[var(--color-surface-container-high)]">
            <X className="h-5 w-5" style={{ color: 'var(--color-on-surface-variant)' }} />
          </button>
        </div>

        {/* 消息列表 */}
        <div role="log" ref={history.list} onScroll={history.scrolled}
          className="xt-transcript flex-1 min-h-0 overflow-y-auto overscroll-contain px-6 py-4 space-y-4">
          {history.hasOlder && <div className="text-center">
            <button onClick={history.previous} disabled={history.loadingPast} className="text-sm px-3 py-2" style={{ color: 'var(--color-primary)' }}>
              {history.loadingPast ? '加载中…' : '查看更早消息'}
            </button>
          </div>}
          {error === 'load' ? (
            <div className="text-center py-8 text-sm" role="alert">
              暂时无法读取消息。
              <button className="underline p-2" onClick={history.refresh}>重试</button>
            </div>
          ) : !ready ? (
            <div className="flex items-center justify-center py-20 gap-2.5" style={{ color: 'var(--color-on-surface-variant)' }}>
              <Loader2 className="h-5 w-5 animate-spin" />
              <span className="text-base">加载消息</span>
            </div>
          ) : (
            <MessageRows messages={messages} role={role} />
          )}
        </div>

        {history.more && <button onClick={history.end} className="xt-pop text-sm py-2" style={{ color: 'var(--color-primary)' }}>有新消息，回到最新</button>}
        {ready && error && <p role="status" className="text-center text-sm">
          {error === 'past' ? '更早消息暂时无法读取。' : '消息暂时无法更新。'}
          <button className="underline p-2" onClick={history.refresh}>重试</button>
        </p>}
        {reconciled && <p className="px-5 pb-2 text-sm" role="status">已在记录中找到这条消息，无需重发。</p>}
        {paused ? <p className="px-5 pb-2 text-sm" role="status">
          {role === 'jobseeker' ? '企业待核验，暂时只能查看记录。' : '请在企业信息中完成核验后再沟通。'}
          {hasText && '草稿已保留。'}
        </p> : changed ? <div className="px-5 pb-2 text-sm break-all max-h-[24dvh] overflow-auto" role="status">
          收件企业已更名为「{company}」。
          <button type="button" className="underline px-1 py-2" onClick={confirmCompany}>确认收件企业</button>
        </div> : warning && <p className="px-5 pb-2 text-sm" role="alert">{warning}</p>}
        <div className="shrink-0 px-6 py-4 border-t flex items-end gap-2"
          style={{ borderColor: 'var(--color-outline-variant)' }}>
          <textarea rows={1} enterKeyHint="send" title="回车发送，Shift + 回车换行"
            ref={field} defaultValue={draft.value} maxLength={2000} aria-label="输入消息"
            onChange={e => edit(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey && !isCompositionKey(e.nativeEvent)) {
                e.preventDefault()
                if (!e.repeat) handleSend()
              }
            }}
            placeholder={paused ? "暂停沟通" : "输入消息"} readOnly={sending || paused}
            className="xt-chat-field min-w-0 flex-1 px-3 rounded-xl border text-base"
            style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface)', color: 'var(--color-on-surface)' }}
          />
          <button
            onClick={handleSend}
            aria-label={sending ? '发送中' : '发送'} disabled={!hasText || sending || !ready || paused || changed}
            className="shrink-0 h-11 w-11 rounded-xl flex items-center justify-center transition-colors disabled:opacity-50"
            style={{ background: 'var(--color-primary)', color: 'var(--color-on-primary, white)' }}
          >
            {sending ? <Loader2 className="h-5 w-5 animate-spin" /> : <Send className="h-5 w-5" />}
          </button>
        </div>
      </div>
    </ActionDialog>
  )
}

// Editing a draft should not revisit every loaded message on each keystroke.
const MessageRows = memo(function MessageRows({ messages, role }: {
  messages: Message[]
  role: 'jobseeker' | 'enterprise'
}) {
  const [openedAt] = useState(() => messages[messages.length - 1]?.id ?? 0)
  if (!messages.length) return <div className="text-center py-20 space-y-1">
    <p>还没有消息</p>
    <p className="text-sm text-[var(--color-on-surface-variant)]">发条消息，开始沟通</p>
  </div>
  return messages.map(msg => <Bubble key={msg.id} message={msg} mine={msg.sender_type === role}
    fresh={msg.id > openedAt && msg === messages[messages.length - 1]} />)
})

const Bubble = memo(function Bubble({ message, mine, fresh }: {
  message: Message
  mine: boolean
  fresh: boolean
}) {
  return <div data-bubble={message.id} data-incoming={!mine && !message.is_read ? message.id : undefined}
    className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
    <div className="xt-bubble min-w-0 max-w-[82%] sm:max-w-[75%] rounded-2xl px-4 py-2.5 text-base"
      data-new={fresh || undefined} data-mine={mine || undefined}>
      <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{message.content}</p>
      <p className="text-xs tabular-nums mt-1 text-right">{message.created_at?.slice(11, 16)}</p>
    </div>
  </div>
})
