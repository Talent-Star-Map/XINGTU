import { memo } from 'react'
import type { EducationContent, EducationItem } from '../../../../types/resume'
import { EditorItems, EntryLines } from '../ItemActions'

const blankItem = (): EducationItem => ({
  id: String(Date.now()) + Math.random().toString(36).slice(2, 6),
  institution: '', degree: '', field: '', location: '',
  startDate: '', endDate: '', gpa: '', highlights: [],
})

const DEGREES = ['', '高中', '大专', '本科', '硕士', '博士', '其他']

function EducationFormImpl({
  content, onChange,
}: { content: EducationContent; onChange: (c: EducationContent) => void }) {
  return (
    <EditorItems name="教育背景" items={content?.items || []} blank={blankItem}
      onChange={items => onChange({ ...content, items })}>
      {(it, change) => <>
        <div className="grid grid-cols-2 gap-4">
          <label className="block space-y-1">
            <span className="text-xs text-zinc-500">学校</span>
            <input value={it.institution} onChange={(e) => change({ institution: e.target.value })}
              className="w-full h-9 px-3 rounded-lg border border-zinc-200 text-sm outline-none focus:border-blue-400 bg-white" />
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-zinc-500">学位</span>
            <select value={it.degree} onChange={(e) => change({ degree: e.target.value })}
              className="w-full h-9 px-3 rounded-lg border border-zinc-200 text-sm outline-none focus:border-blue-400 bg-white">
              {DEGREES.map(d => <option key={d} value={d}>{d || '请选择'}</option>)}
            </select>
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-zinc-500">专业</span>
            <input value={it.field} onChange={(e) => change({ field: e.target.value })}
              className="w-full h-9 px-3 rounded-lg border border-zinc-200 text-sm outline-none focus:border-blue-400 bg-white" />
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-zinc-500">GPA</span>
            <input value={it.gpa || ''} onChange={(e) => change({ gpa: e.target.value })}
              placeholder="如 3.8/4.0" className="w-full h-9 px-3 rounded-lg border border-zinc-200 text-sm outline-none focus:border-blue-400 bg-white" />
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-zinc-500">开始时间</span>
            <input type="month" value={it.startDate} onChange={(e) => change({ startDate: e.target.value })}
              className="w-full h-9 px-3 rounded-lg border border-zinc-200 text-sm outline-none focus:border-blue-400 bg-white" />
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-zinc-500">结束时间</span>
            <input type="month" value={it.endDate} onChange={(e) => change({ endDate: e.target.value })}
              className="w-full h-9 px-3 rounded-lg border border-zinc-200 text-sm outline-none focus:border-blue-400 bg-white" />
          </label>
        </div>

        <EntryLines name="亮点" values={it.highlights} onChange={highlights => change({ highlights })}/>
      </>}
    </EditorItems>
  )
}

export const EducationForm = memo(EducationFormImpl)
