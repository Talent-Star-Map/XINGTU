import { useState, useEffect, useRef } from 'react'
import { Send, ExternalLink, CheckCircle2, Building, FilePenLine, X } from 'lucide-react'
import { JSNav } from '../../lib/NavContext'
import { useMessageDrafts } from '../../lib/MessageDrafts'
import ChatDialog from '../ChatDialog'
import ActionDialog from '../ActionDialog'

type ApplyJob = ({id: number; reference?: never} | {reference: string; id?: never}) & {
  title: string
  company: string
  location: string
  skills: string[]
}

interface ChannelData {
  onboarded: boolean
  applied: boolean
  title: string
  location: string
  match_record_id?: number
  closed?: boolean
  enterprise_id?: number
  source_url?: string
  jump_url?: string
  company: string
}

function destination(url: string | undefined) {
  try {
    const parsed = new URL(url || '')
    if (['https:', 'http:'].includes(parsed.protocol) && !parsed.username && !parsed.password) return parsed
  } catch { /* missing source */ }
  return null
}

type Props = { job: ApplyJob; onRefresh: () => void }

export default function ApplyJobCard(props: Props) {
  return <Contact key={props.job.reference ?? props.job.id} {...props} />
}

function Contact({ job, onRefresh }: Props) {
  const drafts = useMessageDrafts()
  const defaultMessage = `您好，我对贵司「${job.title}」岗位很感兴趣，想了解招聘要求和应聘流程。`
  // Never transfer a greeting to a new recipient, role or publication.
  const scope = JSON.stringify([job.reference ?? job.id, job.title, job.company, job.location])
  const draftKey = (recipient: number) => `greeting:${recipient}:${scope}`
  const { setPage } = JSNav.use()
  const direct = job.reference ? 'direct/' + encodeURIComponent(job.reference) : ''
  const [channel, setChannel] = useState<ChannelData | null>(null)
  const [check, setCheck] = useState<{ recipient?: number }>({})
  const [sending, setSending] = useState(false)
  const [open, setOpen] = useState(false)
  const [chat, setChat] = useState(false)
  const [unavailable, setUnavailable] = useState<'' | 'changed' | 'removed' | 'closed'>('')
  const [delivery, setDelivery] = useState<'unsent' | 'unknown'>()
  const view = useRef<HTMLButtonElement>(null)
  const [tip, setTip] = useState('')
  const [message, setMessage] = useState(defaultMessage)
  function edit(value: string) {
    setMessage(value)
    if (!channel?.enterprise_id) return
    const key = draftKey(channel.enterprise_id)
    if (value === defaultMessage) drafts.delete(key)
    else drafts.set(key, { value })
  }
  const pending = useRef<AbortController | null>(null)

  useEffect(() => {
    const op = new AbortController()
    let active = true
    const timer = window.setTimeout(() => op.abort(), 10000)
    setTip('')
    setChannel(null)
    void fetch('/api/apply/' + (direct || 'channel/' + job.id), { signal: op.signal })
      .then(async r => {
        const result = await r.json()
        if (!active) return
        if (result.error?.code === 'JOB_NOT_FOUND') { setUnavailable('removed'); return }
        if (!r.ok || !result.success || !result.data) throw new Error()
        const next: ChannelData = result.data
        if (next.title !== job.title || next.company !== job.company || next.location !== job.location ||
            (check.recipient && check.recipient !== next.enterprise_id)) {
          setUnavailable('changed')
        } else if (next.closed) {
          setUnavailable('closed')
        } else {
          const saved = next.enterprise_id ? drafts.get(draftKey(next.enterprise_id)) : undefined
          if (saved) {
            setMessage(saved.value)
            if (next.applied && saved.value.trim()) setDelivery('unknown')
          } else if (!check.recipient) setMessage(defaultMessage)
          setChannel(next)
        }
      })
      .catch(() => { if (active) setTip('暂时无法确认联系渠道。') })
      .finally(() => window.clearTimeout(timer))
    return () => {
      active = false
      op.abort()
      window.clearTimeout(timer)
      pending.current?.abort()
      pending.current = null
    }
  }, [direct, job.id, job.title, job.company, job.location, check])

  async function contact() {
    if (pending.current || !channel?.enterprise_id || !message.trim()) return
    const op = new AbortController()
    pending.current = op
    const timer = window.setTimeout(() => op.abort(), 15000)
    setTip('')
    setSending(true)
    try {
      const response = await fetch('/api/apply/' + (direct || job.id), {
        method: 'POST', signal: op.signal, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recipient_id: channel.enterprise_id, message: message.trim(),
          confirmed_title: job.title, confirmed_location: job.location }),
      })
      const result = await response.json()
      if (pending.current !== op) return
      if (response.ok && result.success) {
        if (!result.data?.existing) drafts.delete(draftKey(channel.enterprise_id))
        setChannel({ ...channel, applied: true, match_record_id: result.data?.match_record_id })
        setDelivery(result.data?.existing ? 'unsent' : undefined)
        setOpen(false)
        requestAnimationFrame(() => view.current?.focus({ preventScroll: true }))
      } else if (['POSTING_CHANGED', 'CHANNEL_CHANGED', 'NOT_ONBOARDED', 'CLOSED', 'JOB_NOT_FOUND'].includes(result.error?.code)) {
        setOpen(false)
        setDelivery('unsent')
        setUnavailable(result.error.code === 'CLOSED' ? 'closed' : result.error.code === 'JOB_NOT_FOUND' ? 'removed' : 'changed')
      } else {
        setTip('发送失败，内容已保留。请稍后重试。')
      }
    } catch {
      if (pending.current === op) {
        setOpen(false)
        setChannel(null)
        // The request may have reached the recipient. Recheck, never resend.
        setDelivery('unknown')
        setCheck({ recipient: channel.enterprise_id })
      }
    } finally {
      window.clearTimeout(timer)
      if (pending.current === op) { pending.current = null; setSending(false) }
    }
  }

  function close() {
    setOpen(false)
    setTip('')
  }

  const outside = destination(channel?.jump_url)
  const primary = 'w-full min-h-11 px-4 rounded-lg text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-50 bg-[var(--color-primary)] text-[var(--color-on-primary)]'
  return (
    <section className={direct ? 'text-sm' : 'rounded-2xl border p-5 space-y-3'}
      style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}>
      {!direct && <h3 className="text-sm font-bold flex items-center gap-2"><Building className="size-4" /> 应聘渠道</h3>}
      {unavailable ? <div role="status" className="text-sm">
        {unavailable === 'closed' ? '企业已关闭这个岗位。' : unavailable === 'removed' ? (direct ? '企业已更新或撤回这个岗位。' : '这个岗位已下线。') : '岗位或联系渠道已更新，请重新确认。'}
        {(unavailable === 'changed' || direct) && <button className="xt-link ml-2" onClick={onRefresh}>刷新岗位</button>}
      </div> : !channel ? <div role="status" className="text-sm">{tip || (check.recipient ? '正在确认消息是否送达…' : '正在确认联系渠道…')}
        {tip && <button onClick={() => setCheck({ ...check })} className="ml-1 underline">重新查询</button>}
      </div> : channel.applied ? <>
        <p className="text-sm flex items-center gap-2" role="status">
          <CheckCircle2 className="size-4" /> {direct ? '已就同名同城岗位联系这家企业' : '已联系企业'}
        </p>
        <button ref={view} onClick={() => channel.match_record_id ? setChat(true) : setPage('messages')}
          className={primary}>查看沟通消息</button>
        {chat && channel.match_record_id && <ChatDialog open role="jobseeker" matchRecordId={channel.match_record_id}
          candidate={{ id: channel.match_record_id, job_title: job.title, name: channel.company, match: null }}
          onClose={() => setChat(false)} />}
      </> : channel.onboarded && channel.enterprise_id ? <>
        <p role="status" className="text-sm">{check.recipient
          ? '暂未查到发送记录。问候语已保留，请确认后再发送。'
          : direct ? '发送后，可在「消息」中查看企业回复。' : '可向已认证企业发起站内沟通。发送前可以修改问候语。'}</p>
        <button onClick={() => setOpen(true)} className={primary}><Send className="size-4" /> 联系企业</button>
      </> : outside ? <>
        <p className="text-sm">{channel.source_url ? '前往原招聘页面确认岗位状态。' : '没有原始链接，可按企业和岗位名称在外部网站搜索。'}</p>
        <p className="text-xs text-[var(--color-on-surface-variant)]">{outside.hostname} · 在新窗口打开</p>
        <a href={outside.href} className={primary} target="_blank" rel="noopener noreferrer">
          {channel.source_url ? '查看招聘原文' : '搜索该岗位'} <ExternalLink className="size-4" />
        </a>
      </> : <p className="text-sm">暂时没有可用的应聘渠道。</p>}

      {channel && !unavailable && !delivery && <button type="button"
        className="w-full inline-flex items-center justify-center gap-2 min-h-[44px] rounded-lg text-sm font-semibold text-[var(--color-primary)] hover:bg-[var(--color-primary-fixed)]"
        onClick={() => setPage('resume-center', { resumeTarget: {
          title: job.title, company: job.company, skills: job.skills || [],
        } })}>
        <FilePenLine aria-hidden size={17}/>按此岗位起草简历
      </button>}

      {(delivery === 'unsent' || (delivery === 'unknown' && (unavailable || channel?.applied))) && <label className="block text-sm">
        {delivery === 'unsent' ? '这条消息未发送，可先复制保留。' : '已保留原文，请先核对聊天记录，避免重复发送。'}
        <textarea className="mt-2 w-full rounded-lg border p-2 text-base" readOnly value={message}
          onFocus={event => event.currentTarget.select()} />
      </label>}
      {open && <ActionDialog label="联系企业" onClose={close} dismissible={!sending} className="w-[28rem]">
        <div className="space-y-4 p-5">
          <div className="flex items-start justify-between gap-2">
            <h2 className="font-bold">联系 {channel?.company || job.company}</h2>
            <button aria-label="关闭联系窗口" className="p-1 shrink-0" disabled={sending} onClick={close}><X className="size-5" /></button>
          </div>
          <p className="text-sm">{job.title}</p>
          <textarea className="w-full border rounded-lg p-3 text-base" rows={4} maxLength={2000} value={message}
            style={{ borderColor: 'var(--color-outline-variant)' }} aria-label="发给企业的消息"
            onChange={e => edit(e.target.value)} disabled={sending} />
          <p className="text-sm text-[var(--color-on-surface-variant)]">这次只发送上面的消息，不附带简历文件。</p>
          {tip && <p role="alert" className="text-sm">{tip}</p>}
          <div className="flex gap-3 items-center">
            <button className="p-2 shrink-0 text-sm" onClick={close} disabled={sending}>取消</button>
            <button className={primary} disabled={sending || !message.trim()} onClick={contact}>
              {sending ? '正在发送…' : '确认发送消息'}
            </button>
          </div>
        </div>
      </ActionDialog>}
    </section>
  )
}
