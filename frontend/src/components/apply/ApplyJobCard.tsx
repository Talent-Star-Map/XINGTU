import { useState, useEffect, useRef } from 'react'
import { Send, ExternalLink, CheckCircle2, Building, X } from 'lucide-react'
import { JSNav } from '../../lib/NavContext'
import ActionDialog from '../ActionDialog'

interface ApplyJob {
  id: number
  title: string
  company: string
}

interface ChannelData {
  onboarded: boolean
  applied: boolean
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

export default function ApplyJobCard({ job }: { job: ApplyJob }) {
  return <Contact key={job.id} job={job} />
}

function Contact({ job }: { job: ApplyJob }) {
  const { setPage } = JSNav.use()
  const [channel, setChannel] = useState<ChannelData | null>(null)
  const [retry, setRetry] = useState(0)
  const [sending, setSending] = useState(false)
  const [open, setOpen] = useState(false)
  const [tip, setTip] = useState('')
  const [message, setMessage] = useState(`您好，我对贵司「${job.title}」岗位很感兴趣，想了解招聘要求和应聘流程。`)
  const pending = useRef<AbortController | null>(null)

  useEffect(() => {
    const op = new AbortController()
    let active = true
    const timer = window.setTimeout(() => op.abort(), 10000)
    setTip('')
    setChannel(null)
    void fetch('/api/apply/channel/' + job.id, { signal: op.signal })
      .then(async r => {
        const result = await r.json()
        if (!r.ok || !result.success || !result.data) throw new Error()
        if (active) setChannel(result.data)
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
  }, [job.id, retry])

  async function contact() {
    if (pending.current || !channel?.enterprise_id || !message.trim()) return
    const op = new AbortController()
    pending.current = op
    const timer = window.setTimeout(() => op.abort(), 15000)
    setTip('')
    setSending(true)
    try {
      const response = await fetch('/api/apply/' + job.id, {
        method: 'POST', signal: op.signal, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recipient_id: channel.enterprise_id, message: message.trim() }),
      })
      const result = await response.json()
      if (pending.current !== op) return
      if (response.ok && result.success) {
        setChannel({ ...channel, applied: true })
        setOpen(false)
      } else if (['CHANNEL_CHANGED', 'NOT_ONBOARDED', 'CLOSED', 'JOB_NOT_FOUND'].includes(result.error?.code)) {
        setOpen(false)
        setChannel(null)
        setTip(result.error?.code === 'CLOSED' ? '企业已关闭这个岗位。' : '联系渠道已变化，请重新确认。')
      } else {
        setTip('发送失败，内容已保留。请稍后重试。')
      }
    } catch {
      if (pending.current === op) {
        setOpen(false)
        setChannel(null)
        setTip('暂时无法确认是否送达。重新查询后再继续。')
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
    <section className="rounded-2xl border p-5 space-y-3"
      style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}>
      <h3 className="text-sm font-bold flex items-center gap-2"><Building className="size-4" /> 应聘渠道</h3>
      {!channel ? <div role="status" className="text-sm">{tip || '正在确认联系渠道…'}
        {tip && <button onClick={() => setRetry(n => n + 1)} className="ml-1 underline">重新查询</button>}
      </div> : channel.applied ? <>
        <p className="text-sm flex items-center gap-2" role="status">
          <CheckCircle2 className="size-4" /> 已联系企业
        </p>
        <button onClick={() => setPage('messages')} className={primary}>查看沟通消息</button>
      </> : channel.onboarded && channel.enterprise_id ? <>
        <p className="text-sm">可向已认证企业发起站内沟通。发送前可以修改问候语。</p>
        <button onClick={() => setOpen(true)} className={primary}><Send className="size-4" /> 联系企业</button>
      </> : outside ? <>
        <p className="text-sm">{channel.source_url ? '前往原招聘页面确认岗位状态。' : '没有原始链接，可按企业和岗位名称在外部网站搜索。'}</p>
        <p className="text-xs text-[var(--color-on-surface-variant)]">{outside.hostname} · 在新窗口打开</p>
        <a href={outside.href} className={primary} target="_blank" rel="noopener noreferrer">
          {channel.source_url ? '查看招聘原文' : '搜索该岗位'} <ExternalLink className="size-4" />
        </a>
      </> : <p className="text-sm">暂时没有可用的应聘渠道。</p>}

      {open && <ActionDialog label="联系企业" onClose={close} dismissible={!sending} className="w-[28rem]">
        <div className="space-y-4 p-5">
          <div className="flex items-start justify-between gap-2">
            <h2 className="font-bold">联系 {channel?.company || job.company}</h2>
            <button aria-label="关闭联系窗口" className="p-1 shrink-0" disabled={sending} onClick={close}><X className="size-5" /></button>
          </div>
          <p className="text-sm">{job.title}</p>
          <textarea className="w-full border rounded-lg p-3 text-base" rows={4} maxLength={2000} value={message}
            style={{ borderColor: 'var(--color-outline-variant)' }} aria-label="发给企业的消息"
            onChange={e => setMessage(e.target.value)} disabled={sending} />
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
