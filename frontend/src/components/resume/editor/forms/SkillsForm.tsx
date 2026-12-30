import { memo } from 'react'
import type { SkillCategory, SkillsContent } from '../../../../types/resume'
import { EditorItems, EntryLines } from '../ItemActions'

const blank = (): SkillCategory => ({
  id: String(Date.now()) + Math.random().toString(36).slice(2, 6), name: '', skills: [],
})

function SkillsFormImpl({
  content, onChange,
}: { content: SkillsContent; onChange: (c: SkillsContent) => void }) {
  return (
    <EditorItems name="技能分类" items={content?.categories || []} blank={blank}
      onChange={categories => onChange({ ...content, categories })}>
      {(it, change) => <>
        <label className="block space-y-1">
          <span className="text-xs text-zinc-500">分类名称</span>
          <input value={it.name} onChange={e => change({ name: e.target.value })}
            placeholder="如 前端框架" className="w-full h-9 px-3 rounded-lg border border-zinc-200 text-sm outline-none bg-white" />
        </label>
        <EntryLines name="技能" values={it.skills} onChange={skills => change({ skills })}/>
      </>}
    </EditorItems>
  )
}

export const SkillsForm = memo(SkillsFormImpl)
