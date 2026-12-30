import { memo } from 'react'
import type { QrCodesContent, QrCodeItem } from '../../../../types/resume'
import { EditorItems } from '../ItemActions'

const blank = (): QrCodeItem => ({
  id: String(Date.now()) + Math.random().toString(36).slice(2, 6),
  label: '', url: '',
})

function QrCodesFormImpl({
  content, onChange,
}: { content: QrCodesContent; onChange: (c: QrCodesContent) => void }) {
  return (
    <EditorItems name="二维码" items={content?.items || []} blank={blank}
      onChange={items => onChange({ ...content, items })}>
      {(it, change) => <>
        <div className="grid grid-cols-2 gap-4">
          <label className="block space-y-1">
            <span className="text-xs text-zinc-500">标签</span>
            <input value={it.label} onChange={(e) => change({ label: e.target.value })}
              placeholder="如 GitHub" className="w-full h-9 px-3 rounded-lg border border-zinc-200 text-sm outline-none focus:border-blue-400 bg-white" />
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-zinc-500">URL</span>
            <input value={it.url} onChange={(e) => change({ url: e.target.value })}
              placeholder="https://..." className="w-full h-9 px-3 rounded-lg border border-zinc-200 text-sm outline-none focus:border-blue-400 bg-white" />
          </label>
        </div>
      </>}
    </EditorItems>
  )
}

export const QrCodesForm = memo(QrCodesFormImpl)
