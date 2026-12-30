import { memo, useId, useRef } from 'react'
import type { WorkExperienceContent, WorkExperienceItem } from '../../../../types/resume'
import { EditorItems, EntryLines } from '../ItemActions'

const blankItem = (): WorkExperienceItem => ({
  id: String(Date.now()) + Math.random().toString(36).slice(2, 6),
  company: '', position: '', location: '',
  startDate: '', endDate: null, current: false,
  description: '', technologies: [], highlights: [],
})

function EmploymentEnd({ item, change }: {
  item: WorkExperienceItem
  change: (patch: Partial<WorkExperienceItem>) => void
}) {
  const id = useId()
  // Keep the previous month local to this row. A current job is saved with no end date.
  const previous = useRef<string | null>(null)
  return (
    <div className="space-y-1">
      <div className="text-xs text-zinc-500 flex items-center justify-between">
        <label htmlFor={id}>结束时间</label>
        <label className="flex items-center gap-1 min-h-6">
          <input type="checkbox" checked={item.current} onChange={e => {
            if (e.target.checked) previous.current = item.endDate || null
            change({ current: e.target.checked, endDate: e.target.checked ? null : previous.current })
          }}/>
          至今
        </label>
      </div>
      <input id={id} type="month" disabled={item.current} value={item.endDate || ''}
        onChange={e => change({ endDate: e.target.value || null })}
        className="w-full h-9 px-3 rounded-lg border border-zinc-200 text-sm outline-none bg-white disabled:bg-zinc-100" />
    </div>
  )
}

function WorkExperienceFormImpl({
  content, onChange,
}: { content: WorkExperienceContent; onChange: (c: WorkExperienceContent) => void }) {
  return (
    <EditorItems name="工作经历" items={content?.items || []} blank={blankItem}
      onChange={items => onChange({ ...content, items })}>
      {(it, change) => <>
        <div className="grid grid-cols-2 gap-4">
          <label className="block space-y-1">
            <span className="text-xs text-zinc-500">公司</span>
            <input value={it.company} onChange={(e) => change({ company: e.target.value })}
              className="w-full h-9 px-3 rounded-lg border border-zinc-200 text-sm outline-none focus:border-blue-400 bg-white" />
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-zinc-500">职位</span>
            <input value={it.position} onChange={(e) => change({ position: e.target.value })}
              className="w-full h-9 px-3 rounded-lg border border-zinc-200 text-sm outline-none focus:border-blue-400 bg-white" />
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-zinc-500">开始时间</span>
            <input type="month" value={it.startDate} onChange={(e) => change({ startDate: e.target.value })}
              className="w-full h-9 px-3 rounded-lg border border-zinc-200 text-sm outline-none focus:border-blue-400 bg-white" />
          </label>
          <EmploymentEnd item={it} change={change}/>
        </div>

        <label className="block space-y-1">
          <span className="text-xs text-zinc-500">描述</span>
          <textarea value={it.description} onChange={(e) => change({ description: e.target.value })}
            rows={2} className="w-full px-3 py-2 rounded-lg border border-zinc-200 text-sm outline-none focus:border-blue-400 bg-white resize-y" />
        </label>

        <EntryLines name="技术" values={it.technologies} onChange={technologies => change({ technologies })}/>
        <EntryLines name="亮点" values={it.highlights} onChange={highlights => change({ highlights })}/>
      </>}
    </EditorItems>
  )
}

export const WorkExperienceForm = memo(WorkExperienceFormImpl)
