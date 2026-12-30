import { memo } from 'react'
import type { ProjectsContent, ProjectItem } from '../../../../types/resume'
import { EditorItems, EntryLines } from '../ItemActions'

const blankItem = (): ProjectItem => ({
  id: String(Date.now()) + Math.random().toString(36).slice(2, 6),
  name: '', url: '', startDate: '', endDate: '',
  description: '', technologies: [], highlights: [],
})

function ProjectsFormImpl({
  content, onChange,
}: { content: ProjectsContent; onChange: (c: ProjectsContent) => void }) {
  return (
    <EditorItems name="项目经历" items={content?.items || []} blank={blankItem}
      onChange={items => onChange({ ...content, items })}>
      {(it, change) => <>
        <div className="grid grid-cols-2 gap-4">
          <label className="block space-y-1">
            <span className="text-xs text-zinc-500">项目名称</span>
            <input value={it.name} onChange={(e) => change({ name: e.target.value })}
              className="w-full h-9 px-3 rounded-lg border border-zinc-200 text-sm outline-none focus:border-blue-400 bg-white" />
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-zinc-500">项目链接</span>
            <input value={it.url || ''} onChange={(e) => change({ url: e.target.value })}
              placeholder="https://..." className="w-full h-9 px-3 rounded-lg border border-zinc-200 text-sm outline-none focus:border-blue-400 bg-white" />
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-zinc-500">开始时间</span>
            <input type="month" value={it.startDate || ''} onChange={(e) => change({ startDate: e.target.value })}
              className="w-full h-9 px-3 rounded-lg border border-zinc-200 text-sm outline-none focus:border-blue-400 bg-white" />
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-zinc-500">结束时间</span>
            <input type="month" value={it.endDate || ''} onChange={(e) => change({ endDate: e.target.value })}
              className="w-full h-9 px-3 rounded-lg border border-zinc-200 text-sm outline-none focus:border-blue-400 bg-white" />
          </label>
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

export const ProjectsForm = memo(ProjectsFormImpl)
