import { memo } from 'react'
import type { LanguagesContent, LanguageItem } from '../../../../types/resume'
import { EditorItems } from '../ItemActions'

const PROFICIENCY = ['', '入门', '基础', '熟练', '精通', '母语']

const blank = (): LanguageItem => ({
  id: String(Date.now()) + Math.random().toString(36).slice(2, 6),
  language: '', proficiency: '', description: '',
})

function LanguagesFormImpl({
  content, onChange,
}: { content: LanguagesContent; onChange: (c: LanguagesContent) => void }) {
  return (
    <EditorItems name="语言" items={content?.items || []} blank={blank}
      onChange={items => onChange({ ...content, items })}>
      {(it, change) => <>
        <div className="grid grid-cols-2 gap-4">
          <label className="block space-y-1">
            <span className="text-xs text-zinc-500">语言</span>
            <input value={it.language} onChange={(e) => change({ language: e.target.value })}
              placeholder="如 英语" className="w-full h-9 px-3 rounded-lg border border-zinc-200 text-sm outline-none focus:border-blue-400 bg-white" />
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-zinc-500">熟练度</span>
            <select value={it.proficiency} onChange={(e) => change({ proficiency: e.target.value })}
              className="w-full h-9 px-3 rounded-lg border border-zinc-200 text-sm outline-none focus:border-blue-400 bg-white">
              {PROFICIENCY.map(p => <option key={p} value={p}>{p || '请选择'}</option>)}
            </select>
          </label>
        </div>
      </>}
    </EditorItems>
  )
}

export const LanguagesForm = memo(LanguagesFormImpl)
