import { useState } from 'react'
import { useTrendSource } from '../../lib/useTrendRefresh'
import SkillRiver from './SkillRiver'
import { EmptyVisual, VisualCard } from './VisualPrimitives'

type Kind = 'added' | 'removed' | 'modified'
type RiverData = {
  record_count: number; observation_count: number; job_count: number; method: string
  jobs: { id: number; title: string; company?: string }[]
  windows: ({ date: string; samples: number; sources: string[]; run_ids: string[] } & Record<Kind, Record<string, number>>)[]
}

export default function SkillChangeRiver({ scopeNote = '', refreshKey = 0 }: { scopeNote?: string; refreshKey?: number }) {
  const [kind, setKind] = useState<Kind>('added')
  const [job, setJob] = useState('')
  const all = useTrendSource<RiverData>('/api/trend/skill-change-river', refreshKey)
  const one = useTrendSource<RiverData>(job ? `/api/trend/skill-change-river?job_id=${job}` : null, refreshKey)
  const data = all.data
  const active = job ? one.data : data
  const labels = { added: '候选新增', removed: '候选缺失', modified: '候选修改' }
  return <VisualCard title="岗位技能变化" description="按真实差异记录日期，观察不同技能涉及的岗位数量；下方可查看具体差异与来源。">
    {scopeNote && <p className="text-xs opacity-60 mb-3">{scopeNote}</p>}
    {all.failed && <p role="alert" className="text-sm">技能记录刷新失败。<button onClick={all.retry} className="ml-2 underline">重试</button></p>}
    {!data && all.failed ? null : !data ? <EmptyVisual>正在读取技能演化记录…</EmptyVisual> : <>
      <div className="flex flex-wrap gap-2 items-center mb-4">
        <select aria-label="技能演化岗位" value={job} onChange={e => setJob(e.target.value)} className="text-sm border rounded-lg px-3 py-2 bg-transparent max-w-full"><option value="">全部有记录岗位</option>{data.jobs.map(j => <option key={j.id} value={j.id}>{j.title}{j.company && ` · ${j.company}`}</option>)}</select>
        {(['added', 'removed', 'modified'] as Kind[]).map(k => <button key={k} aria-pressed={kind === k} onClick={() => setKind(k)} className={`text-xs border rounded-lg px-3 py-2 ${kind === k ? 'bg-blue-50 text-blue-600 border-blue-200' : ''}`}>{labels[k]}</button>)}
      </div>
      {one.failed && <p role="alert" className="text-sm">岗位历史刷新失败。<button onClick={one.retry} className="ml-2 underline">重试</button></p>}
      {!active && one.failed ? null : !active ? <EmptyVisual>正在读取岗位历史…</EmptyVisual> : <>
        <p className="text-xs opacity-60 mb-4">{active.job_count} 个岗位 · {active.windows.length} 天有记录，同一岗位每天取最后一份记录</p>
        <SkillRiver key={`${job}:${kind}`} windows={active.windows.map(w => ({ date: w.date, samples: w.samples, counts: w[kind] }))} note={`${active.method} 当前显示${labels[kind]}；提及率的分母是当日有差异记录的岗位数。`} />
        <details className="text-xs mt-4"><summary className="cursor-pointer opacity-75">查看数据来源与运行批次</summary><div className="space-y-2 mt-3">{active.windows.map(w => <div key={w.date} className="border rounded-lg p-3 break-words"><b>{w.date}</b> · {w.samples} 个岗位<p className="mt-1 opacity-70">来源：{w.sources.join('、') || '记录未提供来源名称'}</p><p className="mt-1 opacity-70">批次：{w.run_ids.join('、') || '记录未提供批次编号'}</p></div>)}</div></details>
      </>}
    </>}
  </VisualCard>
}
