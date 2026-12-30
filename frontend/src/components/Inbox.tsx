import { useEffect, useRef, useState } from 'react'
import { ChevronRight, Loader2, MessageSquare, RefreshCw } from 'lucide-react'
import ChatDialog from './ChatDialog'
import type { InboxRole } from './useUnreadBadge'

interface Thread {
  match_record_id: number
  job_title: string
  company?: string
  can_send?: boolean
  candidate_name?: string
  match_score: number | null
  last_message: string
  last_time: string
  unread_count: number
}

interface Data {
  conversations: Thread[]
  unread_total: number
  total: number
  page: number
  size: number
}

const localDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' })

function displayTime(text: string) {
  if (!text) return ''
  const date = text.slice(0, 10)
  if (date === localDay.format(new Date())) return text.slice(11, 16)
  if (date === localDay.format(Date.now() - 86400000)) return '昨天'
  return date.slice(5)
}

const surface = { borderColor: 'var(--color-outline-variant)' }

export default function Inbox({ role, compact = false }: { role: InboxRole; compact?: boolean }) {
  const [data, setData] = useState<Data>()
  const [peer, setPeer] = useState<{ id: number; name: string; job_title: string; match: number | null }>()
  const [failed, setFailed] = useState(false)
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState({ page: 1 })
  const list = useRef<HTMLDivElement>(null)
  const page = data?.page ?? 1
  const pages = data ? Math.ceil(data.total / data.size) : 1
  const reload = () => setQuery({ page })

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function load() {
      setLoading(true)
      setFailed(false)
      try {
        const response = await fetch(`/api/${role}/conversations?size=30&page=${query.page}`, { signal })
        const result = await response.json()
        if (signal.aborted) return
        const next = result.data
        if (!response.ok || !result.success || !Array.isArray(next?.conversations)) throw Error()
        if (!next.conversations.length && query.page > 1) {
          setQuery({ page: 1 })
          return
        }
        setData(next)
        window.dispatchEvent(new CustomEvent('xingtu:inbox', { detail: { role, total: next.unread_total } }))
      } catch {
        if (!signal.aborted) setFailed(true)
      } finally {
        if (!signal.aborted) setLoading(false)
      }
    }
    void load()
    return () => controller.abort()
  }, [role, query])
  useEffect(() => { if (list.current) list.current.scrollTop = 0 }, [page])

  const label = role === 'jobseeker' ? '招聘方' : '求职者'
  const refresh = <button type="button" className="rounded-lg p-2" onClick={reload} disabled={loading}
    title="刷新消息" aria-label="刷新消息"><RefreshCw aria-hidden size={17} className={loading ? 'animate-spin' : ''} /></button>

  return <div className="min-h-0 flex flex-1 flex-col h-full">
    {!compact && <header className="shrink-0 border-b flex items-center gap-3 px-4 md:px-9 py-4" style={surface}>
      <h1 className="text-2xl font-semibold">消息</h1>
      {!!data?.unread_total && <span className="text-sm tabular-nums" style={{ color: 'var(--accent-red-strong)' }}>{data.unread_total} 条未读</span>}
      <div className="ml-auto">{refresh}</div>
    </header>}
    {failed && <div className="text-center p-3 text-sm" role="alert">
      {data ? '消息更新失败，已保留上次结果。' : '消息暂时加载失败。'}
      <button onClick={() => setQuery({ ...query })} className="underline p-2">重新加载</button>
    </div>}
    <div className="flex-1 overflow-y-auto overscroll-contain" aria-busy={loading} ref={list}>
      {!data && loading && <div className="py-16 flex justify-center gap-2 text-sm" role="status"><Loader2 size={18} className="animate-spin"/>加载消息</div>}
      {data && !data.conversations.length && <div className="text-center py-16 px-6 text-sm">
        <MessageSquare className="mx-auto opacity-50 mb-4" size={30} />
        <p className="font-medium mb-2">暂无对话</p>
        <p style={{ color: 'var(--color-on-surface-variant)' }}>{role === 'jobseeker' ? '在岗位详情联系企业后，可在这里查看回复。' : '从人才星联系求职者后，可在这里继续沟通。'}</p>
        {compact && refresh}
      </div>}
      {data && data.conversations.length > 0 && <div className={compact ? '' : 'mx-auto max-w-5xl md:m-6 md:rounded-xl md:border overflow-hidden'} style={surface}>
        {data.conversations.map(conv => {
          const name = (role === 'jobseeker' ? (conv.can_send === false ? '企业待核验' : conv.company) : conv.candidate_name) || label
          return <button key={conv.match_record_id} type="button"
            onClick={() => setPeer({ id: conv.match_record_id, name, job_title: conv.job_title, match: conv.match_score })}
            className="w-full text-left flex items-center gap-3 px-4 py-3 transition-colors border-b last:border-b-0 hover:bg-[var(--color-surface-container-low)]" style={surface}>
            <span className="relative shrink-0 w-10 h-10 rounded-full flex items-center justify-center text-base font-semibold"
              style={{ background: 'var(--color-primary-fixed)', color: 'var(--color-primary)' }}>
              {Array.from(name)[0]}
              {conv.unread_count > 0 && <span className="xt-unread" aria-label={conv.unread_count + ' 条未读'}>
                {conv.unread_count > 99 ? '99+' : conv.unread_count}
              </span>}
            </span>
            <span className="flex-1 min-w-0">
              <span className="flex items-center justify-between gap-2">
                <span className={compact ? 'text-sm font-medium truncate' : 'text-base font-medium truncate'}>{name}</span>
                <span className="text-xs shrink-0 tabular-nums" style={{ color: 'var(--color-on-surface-variant)' }}>{displayTime(conv.last_time)}</span>
              </span>
              {conv.job_title && <span className="block truncate text-xs my-0.5" style={{ color: 'var(--color-primary)' }}>
                {conv.can_send === false && '暂停沟通 · '}{conv.job_title}{conv.match_score != null && ' · 匹配度 ' + conv.match_score + '%'}
              </span>}
              <span className="block text-sm truncate" style={{ color: 'var(--color-on-surface-variant)' }}>{conv.last_message || '暂无消息'}</span>
            </span>
            <ChevronRight aria-hidden className="h-4 w-4 shrink-0 opacity-60" />
          </button>
        })}
        {compact && <div className="text-center">{refresh}</div>}
      </div>}
    </div>
    {pages > 1 && <nav aria-label="会话翻页" className="flex items-center gap-4 justify-center text-sm py-2 border-t" style={surface}>
      <button disabled={loading || page <= 1} className="p-2 disabled:opacity-40" onClick={() => setQuery({ page: page - 1 })}>上一页</button>
      <span className="tabular-nums" aria-live="polite">{page} / {pages}</span>
      <button disabled={loading || page >= pages} className="p-2 disabled:opacity-40" onClick={() => setQuery({ page: page + 1 })}>下一页</button>
    </nav>}
    {peer && <ChatDialog open role={role} matchRecordId={peer.id} candidate={peer} onClose={() => { setPeer(undefined); reload() }} />}
  </div>
}
