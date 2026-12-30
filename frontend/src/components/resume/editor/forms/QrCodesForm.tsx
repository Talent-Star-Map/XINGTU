import { memo } from 'react'
import type { QrCodesContent, QrCodeItem } from '../../../../types/resume'
import { portfolioLink } from '../../preview/utils'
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
          <LinkField value={it.url || ''} change={url => change({ url })}/>
        </div>
      </>}
    </EditorItems>
  )
}

function LinkField({ value, change }: { value: string; change: (value: string) => void }) {
  const link = portfolioLink(value)
  const invalid = !!value && !link
  return <label className="block space-y-1">
    <span className="text-xs text-zinc-500">作品网址</span>
    <input type="url" inputMode="url" value={value} onChange={e => change(e.target.value)}
      aria-invalid={invalid} placeholder="https://..."
      className="w-full h-9 px-3 rounded-lg border border-zinc-200 text-sm outline-none bg-white"/>
    {invalid && <span className="block text-xs text-zinc-500">请填完整的 http 或 https 网址，去掉账号和密码后才能显示。</span>}
    {link && !link.code && <span className="block text-xs text-zinc-500">网址较长，将保留链接，暂不生成二维码。</span>}
  </label>
}

export const QrCodesForm = memo(QrCodesFormImpl)
