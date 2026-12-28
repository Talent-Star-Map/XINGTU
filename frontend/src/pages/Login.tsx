import { useState, useEffect, useRef } from 'react'
import { Link, useParams } from 'react-router-dom'
import './Login.css'
import BrandLogo from '../components/BrandLogo'
import { ArrowLeft, Loader2, Eye, EyeOff } from 'lucide-react'

interface Props { onLogin: (role: 'jobseeker' | 'enterprise' | 'admin') => void }

// Store only the account when requested. Password autofill belongs to the browser.
const STORAGE_KEY = 'xingtu_saved_login'

export default function Login({ onLogin }: Props) {
  const { role } = useParams()
  const userRole = role === 'enterprise' || role === 'admin' ? role : 'jobseeker'
  return <LoginForm key={userRole} userRole={userRole} onLogin={onLogin} />
}

function LoginForm({ userRole, onLogin }: Props & { userRole: Parameters<Props['onLogin']>[0] }) {
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [account, setAccount] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [cd, setCd] = useState(0)
  const [showPwd, setShowPwd] = useState(false)
  const [remember, setRemember] = useState(false)
  const pending = useRef<AbortController | null>(null)

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null')
      // Migrate the previous single-account cache without using its password.
      if (saved && typeof saved === 'object' && 'password' in saved) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ role: saved.role, account: saved.account }))
      }
      if (saved?.role === userRole && typeof saved.account === 'string') {
        setAccount(saved.account)
        setRemember(true)
      }
    } catch { /* optional preference */ }
    return () => pending.current?.abort()
  }, [userRole])

  useEffect(() => {
    if (cd <= 0) return
    const timer = window.setTimeout(() => setCd(cd - 1), 1000)
    return () => window.clearTimeout(timer)
  }, [cd])

  const switchMode = (next: 'login' | 'register') => {
    if (mode === next || loading) return
    setMode(next)
    setError('')
    setShowPwd(false)
    setCode('')
    setPassword('')
  }

  const sendCode = async () => {
    if (pending.current || cd) return
    if (!account.trim()) return setError('请输入邮箱或手机号')
    const controller = new AbortController()
    pending.current = controller
    setLoading(true); setError('')
    try {
      const r = await fetch(`/api/auth/send-code`, { method:'POST', headers:{'Content-Type':'application/json'}, signal:controller.signal, body:JSON.stringify({account: account.trim()}) })
      const d = await r.json()
      if (controller.signal.aborted) return
      if (!d.success) { setError(d.detail||d.message||'发送失败'); return }
      setCd(60)
    } catch { if (!controller.signal.aborted) setError('连接中断，请稍后重试。') }
    finally { pending.current = null; setLoading(false) }
  }

  const submit = async () => {
    if (pending.current) return
    if (!account.trim()||!password) return setError('请填写账号和密码')
    if (mode==='register'&&!code) return setError('请输入验证码')
    const controller = new AbortController()
    pending.current = controller
    setLoading(true); setError('')
    try {
      // 管理员走独立登录接口（无验证码、无注册流程，且只校验 admins 表）
      const url = userRole === 'admin'
        ? `/api/auth/admin/login`
        : (mode==='login' ? `/api/auth/login` : `/api/auth/register`)
      const body = userRole === 'admin'
        ? {account, password}
        : (mode==='login' ? {account,password,role:userRole} : {account,password,code,role:userRole})
      const r = await fetch(url, { method:'POST', headers:{'Content-Type':'application/json'}, signal:controller.signal, body:JSON.stringify({...body,account:account.trim()}) })
      const d = await r.json()
      if (controller.signal.aborted) return
      if (!d.success) { setError(d.detail||d.message||'操作失败'); return }
      if (mode==='register') {
        setError(''); setMode('login')
        return
      }
      if (remember) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ role: userRole, account: account.trim() }))
      } else {
        try {
          if (JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null')?.role === userRole) {
            localStorage.removeItem(STORAGE_KEY)
          }
        } catch { /* no readable preference */ }
      }
      localStorage.setItem('xingtu_token', d.data.token)
      localStorage.setItem('xingtu_role', d.data.role)
      localStorage.setItem('xingtu_user', JSON.stringify(d.data))
      onLogin(d.data.role)
    } catch { if (!controller.signal.aborted) setError('连接中断，请稍后重试。') }
    finally { pending.current = null; setLoading(false) }
  }

  const roleLabel = userRole === 'admin' ? '管理员' : userRole === 'enterprise' ? '企业' : '求职者'

  return (
    <div className="auth-stage">
      <div className="auth-wrap">
        <section className="auth-panel" data-auth-panel data-role={userRole} aria-labelledby="auth-title">
          <Link to="/" className="auth-back"><ArrowLeft aria-hidden="true" />返回星图</Link>
          <div className="auth-heading">
            <div className="auth-emblem" data-auth-emblem aria-hidden="true"><BrandLogo variant="mark" /></div>
            <h2 id="auth-title">{mode === 'login' ? '登录' : '注册'}星图</h2>
            <p>{roleLabel}入口</p>
          </div>
          {userRole !== 'admin' && (
            <div className="auth-tabs" aria-label="账户操作">
              <button type="button" disabled={loading} onClick={() => switchMode('login')} aria-pressed={mode === 'login'}>登录</button>
              <button type="button" disabled={loading} onClick={() => switchMode('register')} aria-pressed={mode === 'register'}>注册</button>
            </div>
          )}
          {error && <div className="auth-error" role="alert">{error}</div>}
          <form className="auth-fields" onSubmit={event => { event.preventDefault(); void submit() }} aria-busy={loading}>
            <div>
              <label htmlFor="auth-account" className="auth-label">邮箱{userRole !== 'admin' && ' / 手机号'}</label>
              <div className="auth-input-wrap" data-auth-field="account">
                <input id="auth-account" name="username" value={account} onChange={e => setAccount(e.target.value)} readOnly={loading}
                  autoComplete="username" placeholder={userRole === 'admin' ? '请输入管理员邮箱' : '请输入邮箱或手机号'} className="auth-input" />
              </div>
            </div>
            {mode === 'register' && userRole !== 'admin' && <div>
              <label htmlFor="auth-code" className="auth-label">验证码</label>
              <div className="auth-code-row">
                <div className="auth-input-wrap" data-auth-field="code">
                  <input id="auth-code" value={code} onChange={e => setCode(e.target.value)} readOnly={loading}
                    autoComplete="one-time-code" placeholder="输入验证码" className="auth-input" />
                </div>
                <button type="button" onClick={sendCode} disabled={loading || cd > 0} className="auth-code-send">{cd > 0 ? `${cd}s` : '获取'}</button>
              </div>
            </div>}
            <div>
              <label htmlFor="auth-password" className="auth-label">密码</label>
              <div className="auth-input-wrap" data-auth-field="password">
                <input id="auth-password" name="password" value={password} onChange={e => setPassword(e.target.value)} readOnly={loading}
                  type={showPwd ? 'text' : 'password'} autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                  placeholder="请输入密码" className="auth-input auth-password" />
                <button type="button" onClick={() => setShowPwd(!showPwd)} className="auth-eye"
                  aria-label={showPwd ? '隐藏密码' : '显示密码'} aria-pressed={showPwd}>
                  {showPwd ? <Eye aria-hidden="true" /> : <EyeOff aria-hidden="true" />}
                </button>
              </div>
            </div>
            {mode === 'login' && <label className="auth-remember">
              <input type="checkbox" disabled={loading} checked={remember} onChange={e => setRemember(e.target.checked)} />在此设备上记住账号
            </label>}
            <button type="submit" disabled={loading} className="auth-submit" data-auth-submit>
              {loading ? <Loader2 className="animate-spin" aria-label="正在处理" /> : mode === 'login' ? '登录' : '注册'}
            </button>
          </form>
        </section>
      </div>
    </div>
  )
}
