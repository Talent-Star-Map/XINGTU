import { memo } from 'react'
import type { CustomContent, CustomItem } from '../../../../types/resume'
import { EditorItems } from '../ItemActions'

const blank = (): CustomItem => ({
  id: String(Date.now()) + Math.random().toString(36).slice(2, 6),
  title: '', subtitle: '', date: '', description: '',
})

function CustomFormImpl({
  content, onChange,
}: { content: CustomContent; onChange: (c: CustomContent) => void }) {
  return (
    <EditorItems name="自定义条目" items={content?.items || []} blank={blank}
      onChange={items => onChange({ ...content, items })}>
      {(it, change) => <>
        <div className="grid grid-cols-2 gap-4">
          <label className="block space-y-1">
            <span className="text-xs text-zinc-500">标题</span>
            <input value={it.title} onChange={(e) => change({ title: e.target.value })}
              className="w-full h-9 px-3 rounded-lg border border-zinc-200 text-sm outline-none focus:border-blue-400 bg-white" />
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-zinc-500">副标题</span>
            <input value={it.subtitle || ''} onChange={(e) => change({ subtitle: e.target.value })}
              className="w-full h-9 px-3 rounded-lg border border-zinc-200 text-sm outline-none focus:border-blue-400 bg-white" />
          </label>
          <label className="block space-y-1 col-span-full">
            <span className="text-xs text-zinc-500">日期</span>
            <input value={it.date || ''} onChange={(e) => change({ date: e.target.value })}
              placeholder="2024年 或 2024-01" className="w-full h-9 px-3 rounded-lg border border-zinc-200 text-sm outline-none focus:border-blue-400 bg-white" />
          </label>
        </div>
        <label className="block space-y-1">
          <span className="text-xs text-zinc-500">描述</span>
          <textarea value={it.description} onChange={(e) => change({ description: e.target.value })}
            rows={2} className="w-full px-3 py-2 rounded-lg border border-zinc-200 text-sm outline-none focus:border-blue-400 bg-white resize-y" />
        </label>
      </>}
    </EditorItems>
  )
}

export const CustomForm = memo(CustomFormImpl)
