import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Check, X, Copy, RotateCw, ShieldOff } from 'lucide-react'
import './compose.css'

interface ShareInfo {
  exists: boolean
  expired?: boolean
  token?: string
  visit_count?: number
  expire_at?: string
}

interface Props {
  resumeId: number
  resumeTitle: string
  revision?: string
  onClose: () => void
}

const days = [7, 30, 0]

export default function ShareResumeDialog({ resumeId, resumeTitle, revision, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const linkField = useRef<HTMLInputElement>(null)
  const [info, setInfo] = useState<ShareInfo>()
  const [message, setMessage] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [expireDays, setExpireDays] = useState(7)
  const [attempt, retry] = useState(0)
  const link = info?.token ? window.location.origin + '/share/' + info.token : ''

  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])

  useEffect(() => {
    const request = new AbortController()
    let active = true
    const timeout = setTimeout(() => request.abort(), 12000)
    setLoading(true)
    setInfo(undefined)
    setMessage('')
    setConfirm(false)
    fetch('/api/resume-center/share-info/' + resumeId, { signal: request.signal, cache: 'no-store' })
      .then(r => r.json())
      .then(d => {
        if (!d.success || !d.data) throw new Error()
        if (active) setInfo(d.data)
      })
      .catch(() => { if (active) setMessage('暂时无法读取分享状态。请重新检查后再操作。') })
      .finally(() => { clearTimeout(timeout); if (active) setLoading(false) })
    return () => { active = false; clearTimeout(timeout); request.abort() }
  }, [resumeId, attempt])

  async function change(method: 'POST' | 'DELETE') {
    if (!info || busy) return
    setBusy(true)
    setMessage('')
    const request = new AbortController()
    const timeout = setTimeout(() => request.abort(), 15000)
    try {
      const r = await fetch('/api/resume-center/share/' + resumeId, {
        method, signal: request.signal,
        ...(method === 'POST' ? {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ expire_days: expireDays, expected_revision: revision }),
        } : {}),
      })
      const d = await r.json()
      if (r.status === 409) {
        setMessage('简历已在其他窗口更新，请关闭并重新打开简历，确认后再分享。')
        return
      }
      if (!d.success) throw new Error()
      if (method === 'POST') {
        setInfo({ ...d.data, exists: true })
        setMessage(d.data.reused ? '已有可用的分享链接。' : '链接已生成。复制后可自行发送。')
      } else {
        setInfo({ exists: false })
        setMessage('分享已撤销，原链接已失效。')
      }
    } catch {
      // The server may already have committed the change. Check before offering another write.
      setInfo(undefined)
      setMessage('未能确认操作结果，请重新检查链接状态。')
    } finally {
      clearTimeout(timeout)
      setBusy(false)
      setConfirm(false)
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(link)
      setMessage('已复制链接。')
    } catch {
      linkField.current?.select()
      setMessage('请手动复制已选中的链接。')
    }
  }

  function dismiss() {
    if (busy) return
    if (confirm) setConfirm(false)
    else onClose()
  }

  return <dialog ref={dialog} className="resume-compose resume-share" aria-labelledby="share-title"
    onCancel={e => { e.preventDefault(); dismiss() }}
    onClick={e => { if (e.target === e.currentTarget) dismiss() }}>
    <div>
      <header>
        <div className="min-w-0">
          <h2 id="share-title">{confirm ? '撤销这份简历的分享？' : '分享简历'}</h2>
          <p className="truncate">{resumeTitle}</p>
        </div>
        <button disabled={busy} aria-label="关闭" onClick={onClose}><X size={18}/></button>
      </header>
      <div className="compose-body" aria-busy={loading || busy}>
        {loading ? <p role="status">正在检查分享状态…</p> : !info ? null : confirm
          ? <p>原链接将立即失效，再次分享需要发送新链接。已经下载的副本无法收回。</p>
          : <>
            <p>任何拿到链接的人都能查看已显示的内容，包括联系方式和作品链接。草稿名称不会显示。之后保存的修改会同步到原链接。</p>
            {info.exists ? <>
              <div className="share-url">
                <input ref={linkField} aria-label="简历链接" readOnly value={link} onFocus={e => e.target.select()}/>
                <button onClick={copy}><Copy size={16}/>复制</button>
              </div>
              <small>{info.expire_at ? '有效至 ' + info.expire_at + '（北京时间）' : '永久有效'} · 已访问 {info.visit_count || 0} 次</small>
            </> : <fieldset disabled={busy}>
              <legend>{info.expired ? '原链接已过期。请选择新链接的有效期' : '链接有效期'}</legend>
              <div className="compose-skills">
                {days.map(n => <button key={n} aria-pressed={expireDays === n}
                  onClick={() => setExpireDays(n)}>{expireDays === n && <Check size={14}/>}{n ? n + ' 天' : '永久'}</button>)}
              </div>
              <small>可随时撤销分享。撤销不会删除已下载的副本。</small>
            </fieldset>}
          </>}
        {message && <p role={info ? 'status' : 'alert'}>{message}</p>}
      </div>
      {!loading && <footer><div>
        {info?.exists && !confirm
          ? <button className="muted" onClick={() => { setMessage(''); setConfirm(true) }}><ShieldOff size={16}/>撤销分享</button>
          : <button className="muted" onClick={dismiss} disabled={busy}>取消</button>}
        {!info ? <button onClick={() => retry(n => n + 1)}><RotateCw size={16}/>重新检查</button>
          : confirm ? <button className="danger" disabled={busy} onClick={() => change('DELETE')}>{busy ? '正在撤销…' : '确认撤销'}</button>
          : info.exists ? <button onClick={onClose}>完成</button>
          : <button disabled={busy} onClick={() => change('POST')}>{busy ? '正在生成…' : '生成链接'}</button>}
      </div></footer>}
    </div>
  </dialog>
}
