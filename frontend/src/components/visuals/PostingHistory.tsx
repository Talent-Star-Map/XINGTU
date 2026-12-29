import { ExternalLink } from 'lucide-react'
import { useTrendSource } from '../../lib/useTrendRefresh'

const fields = { title: '岗位名称', city: '工作地点', education: '学历', experience: '经验', pay: '月薪区间' }
type Field = keyof typeof fields
type Event = {
  previous: string; at: string; added: string[]; removed: string[]
  fields: Partial<Record<Field, [string, string]>>
}
type Version = Record<Field, string> & { at: string; skills: string[] | null }
const unavailable = {
  incomplete: '缺少企业或来源信息，无法核对同一条招聘。',
  ambiguous: '这条来源无法对应到唯一的招聘，已暂停比较。',
  unobserved: '尚未采集到这条招聘的完整公开正文。',
}
type Data = {
  title?: string; company?: string; source?: string; url?: string
  reason?: keyof typeof unavailable
  first?: string; latest?: Version; count: number; events: Event[]
  skipped: number; conflicts: number; truncated: boolean
}

function RecordedChanges({ data }: { data: Data }) {
  const { latest, count, events, reason } = data
  if (reason) return <p>{unavailable[reason]}</p>
  if (!latest) return <p>{data.conflicts || data.truncated
    ? '同一时刻存在多份不同的记录，无法确定先后顺序。' : '暂时没有可比较的完整记录。'}</p>
  const details = [latest.city, latest.education, latest.experience, latest.pay && `月薪 ${latest.pay}`].filter(Boolean)
  return <>
    <div className="rounded-xl p-3 space-y-1 bg-[var(--color-surface-container-low)]">
      <p className="text-xs text-[var(--color-on-surface-variant)]">最近采集于 {latest.at}（北京时间）</p>
      {latest.title && latest.title !== data.title && <p className="font-medium">{latest.title}</p>}
      {details.length > 0 && <p>{details.join(' · ')}</p>}
      <p>{latest.skills?.length ? `提到的技能 · ${latest.skills.join('、')}` : '本次未提取到技能标签。'}</p>
    </div>
    {count < 2 ? <p>目前只有一份完整记录，暂时无法比较。</p> : <>
      <p className="font-medium">从 {data.first?.slice(0, 10)} 起，{count} 份可用记录
        {events.length ? `中发现 ${events.length} 次变化` : '中未发现可确认的字段变化'}</p>
      {events.length > 0 && <ol className="border-l-2 pl-4 space-y-4" aria-label="同一条招聘的变化">
        {events.map(event => <li key={event.at} className="relative">
          <span aria-hidden="true" className="absolute -left-[1.32rem] top-1 size-2 rounded-full bg-[var(--color-primary)]"/>
          <p className="font-semibold">{event.at}</p>
          <p className="text-xs text-[var(--color-on-surface-variant)] mb-1">与 {event.previous} 的记录相比</p>
          {(Object.keys(event.fields) as Field[]).map(key => {
            const pair = event.fields[key]!
            return <p key={key}>{fields[key]} · {pair[0]} → {pair[1]}</p>
          })}
          {event.added.length > 0 && <p>新增提及 · {event.added.join('、')}</p>}
          {event.removed.length > 0 && <p>本次未再提及 · {event.removed.join('、')}</p>}
        </li>)}
      </ol>}
      <p className="text-xs text-[var(--color-on-surface-variant)]">
        只比较同一企业、同一招聘链接的完整公开记录。描述中未再提及的技能，仍需以企业要求为准。
      </p>
    </>}
    {data.skipped > 0 && <p className="text-xs">有 {data.skipped} 组技能提取结果缺失或口径不同，已跳过技能比较。</p>}
    {data.conflicts > 0 && <p className="text-xs">已跳过 {data.conflicts} 个记录冲突的时间点。</p>}
    {data.truncated && <p className="text-xs">仅查看最近 120 份记录内完整的时间点。</p>}
  </>
}

export default function PostingHistory({ jobId, revision }: { jobId: number; revision: number }) {
  const { data, failed, loading, retry } = useTrendSource<Data>(`/api/trend/jobs/${jobId}/observations`, revision)
  return <section className="text-sm leading-relaxed space-y-3 [overflow-wrap:anywhere]" aria-label="招聘原文记录">
    {!data && loading && <p role="status">正在读取这条招聘的公开记录…</p>}
    {failed && <p role="alert">{data ? '刷新失败，保留上次的公开记录。' : '暂时无法读取这条招聘的公开记录。'}
      <button className="underline min-h-8" onClick={retry}>重试公开记录</button>
    </p>}
    {data && <>
      <div className="flex flex-wrap items-center gap-x-3 justify-between">
        <span className="font-semibold">{[data.company, data.source].filter(Boolean).join(' · ')}</span>
        {data.url && <a className="inline-flex items-center gap-1 underline min-h-8 text-[var(--color-primary)]"
          href={data.url} rel="noreferrer" target="_blank">打开招聘原文<ExternalLink size={14}/></a>}
      </div>
      <RecordedChanges data={data}/>
    </>}
  </section>
}
