import { memo } from 'react'
import type { CertificationsContent, CertificationItem } from '../../../../types/resume'
import { EditorItems } from '../ItemActions'

const blank = (): CertificationItem => ({
  id: String(Date.now()) + Math.random().toString(36).slice(2, 6),
  name: '', issuer: '', date: '', url: '',
})

function CertificationsFormImpl({
  content, onChange,
}: { content: CertificationsContent; onChange: (c: CertificationsContent) => void }) {
  return (
    <EditorItems name="资格证书" items={content?.items || []} blank={blank}
      onChange={items => onChange({ ...content, items })}>
      {(it, change) => <>
        <div className="grid grid-cols-2 gap-4">
          <label className="block space-y-1">
            <span className="text-xs text-zinc-500">证书名</span>
            <input value={it.name} onChange={(e) => change({ name: e.target.value })}
              className="w-full h-9 px-3 rounded-lg border border-zinc-200 text-sm outline-none focus:border-blue-400 bg-white" />
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-zinc-500">颁发机构</span>
            <input value={it.issuer} onChange={(e) => change({ issuer: e.target.value })}
              className="w-full h-9 px-3 rounded-lg border border-zinc-200 text-sm outline-none focus:border-blue-400 bg-white" />
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-zinc-500">获得日期</span>
            <input type="month" value={it.date} onChange={(e) => change({ date: e.target.value })}
              className="w-full h-9 px-3 rounded-lg border border-zinc-200 text-sm outline-none focus:border-blue-400 bg-white" />
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-zinc-500">证书链接(选填)</span>
            <input value={it.url || ''} onChange={(e) => change({ url: e.target.value })}
              placeholder="https://..." className="w-full h-9 px-3 rounded-lg border border-zinc-200 text-sm outline-none focus:border-blue-400 bg-white" />
          </label>
        </div>
      </>}
    </EditorItems>
  )
}

export const CertificationsForm = memo(CertificationsFormImpl)
