import { useRef, useState, type ReactNode } from 'react'
import { Building, Camera, Loader2 } from 'lucide-react'
import { profileRequest, website } from '../lib/profile'

export function ProfileImage({src, fallback}: {src?: string; fallback?: ReactNode}) {
  const [failed, setFailed] = useState<string>()
  const url = src && /^\/uploads\/avatars\/[\w.-]+\.(png|jpg|webp|jpeg)$/i.test(src) ? src :
    src && /^https?:\/\//i.test(src) ? website(src) : undefined
  return url && url !== failed ?
    <img className="w-full h-full object-cover" alt="" src={url} referrerPolicy="no-referrer" onError={() => setFailed(url)}/> :
    fallback || <Building size={32} aria-hidden/>
}

export default function ProfilePhoto({src, onSave, initial, disabled}: {
  src?: string; onSave: (url: string) => void; initial?: string; disabled?: boolean
}) {
  const input = useRef<HTMLInputElement>(null)
  const lock = useRef(false)
  const [busy, setBusy] = useState(false)
  const [message,setMessage] = useState('')
  const label = initial ? '头像' : '企业标志'
  async function change() {
    const file = input.current?.files?.[0]
    if (!file || lock.current) return
    input.current!.value = ''
    if (file.size > 5 * 1024 * 1024) return setMessage('请选择 5 MB 以内的图片')
    const body = new FormData()
    body.append('file',file)
    lock.current = true
    setBusy(true)
    setMessage('')
    try {
      const {url} = await profileRequest<{url:string}>('avatar', {method:'POST',body})
      onSave(url)
      setMessage(label + '已更新')
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : '上传失败，请重试')
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  return <div className="flex flex-col items-center gap-2 w-24 shrink-0">
    <button type="button" className="relative size-24" onClick={() => input.current?.click()}
      aria-label={busy ? '正在上传' : '更换' + label} disabled={disabled || busy}>
      <span className={'flex w-full h-full items-center justify-center overflow-hidden bg-[var(--color-surface-variant)] ' +
        (initial ? 'rounded-full' : 'rounded-2xl')}>
        <ProfileImage src={src} fallback={initial && <span className="text-3xl font-bold">{initial}</span>}/>
      </span>
      <span className="absolute bottom-0 right-0 p-2 rounded-full text-[var(--color-on-primary)] bg-[var(--color-primary)]">
        {busy ? <Loader2 size={17} className="animate-spin"/> : <Camera size={17}/>}
      </span>
    </button>
    <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" onChange={change} hidden/>
    <span role="status" className="text-xs text-center">{busy ? '正在上传…' : message}</span>
  </div>
}
