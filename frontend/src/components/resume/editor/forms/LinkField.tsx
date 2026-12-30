import { useId } from 'react'
import { portfolioLink } from '../../preview/utils'

export function LinkField({ label, value, change, qr = false }: {
  label: string
  value: string
  change: (url: string) => void
  qr?: boolean
}) {
  const id = useId()
  const link = portfolioLink(value)
  const invalid = !!value && !link
  const tip = invalid
    ? '此网址仅保留在草稿里。请填写完整的 http 或 https 网址，去掉账号和密码。'
    : qr && link && !link.code ? '网址较长，将保留链接，暂不生成二维码。' : ''
  return <div className="space-y-1">
    <label className="block text-xs text-zinc-500" htmlFor={id}>{label}</label>
    <input id={id} inputMode="url" autoCapitalize="off" spellCheck={false}
      value={value} onChange={e => change(e.target.value)}
      aria-invalid={invalid} aria-describedby={tip ? id + '-tip' : undefined} placeholder="https://..."
      className="w-full h-9 px-3 rounded-lg border border-zinc-200 text-sm outline-none bg-white"/>
    {tip && <span className="block text-xs text-zinc-500" id={id + '-tip'}>{tip}</span>}
  </div>
}
