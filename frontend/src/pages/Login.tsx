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
  const [accounts, setAccounts] = useState({login:'', register:''})
  const account = accounts[mode]
  const [passwords, setPasswords] = useState({ login:'', register:'' })
  const password = passwords[mode]
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState<'code' | 'submit' | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [sent, setSent] = useState<Record<string, number>>({})
  const [now, setNow] = useState(Date.now)
  const registering = mode === 'register'
  const recipient = account.trim().toLowerCase()
  const expires = sent[recipient] || 0
  const seconds = registering ? Math.max(0, Math.ceil((expires - now) / 1000)) : 0
  const counting = seconds > 0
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
        setAccounts(previous => ({...previous, login:saved.account}))
        setRemember(true)
      }
    } catch { /* optional preference */ }
    return () => {
      pending.current?.abort()
      pending.current = null
    }
  }, [userRole])

  useEffect(() => {
    if (!counting) return
    const tick = () => setNow(Date.now())
    const timer = window.setInterval(tick, 1000)
    document.addEventListener('visibilitychange', tick)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [counting])

  function resetFeedback() {
    setError('')
    setNotice('')
  }

  function switchMode(next: 'login' | 'register') {
    if (mode === next || busy === 'submit') return
    if (busy === 'code') {
      pending.current?.abort()
      pending.current = null
      setBusy(null)
    }
    setMode(next)
    setNow(Date.now())
    resetFeedback()
    setShowPwd(false)
    if (!accounts[next] && account.includes('@')) setAccounts({...accounts, [next]:account})
  }

  function changeAccount(value: string) {
    if (registering && value.trim().toLowerCase() !== recipient) setCode('')
    setNow(Date.now())
    setAccounts({...accounts, [mode]:value})
    resetFeedback()
  }

  function invalid(message: string, field?: string) {
    setNotice('')
    setError(message)
    if (field) document.getElementById('auth-' + field)?.focus()
  }

  function enter(data: { role: Parameters<Props['onLogin']>[0]; token: string }) {
    try {
      if (remember && !registering) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({role:userRole, account:account.trim()}))
      } else if (!registering && JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null')?.role === userRole) {
        localStorage.removeItem(STORAGE_KEY)
      }
    } catch { /* remembering the account is optional */ }
    try {
      // Set the token last so another tab sees the complete identity.
      localStorage.setItem('xingtu_user', JSON.stringify(data))
      localStorage.setItem('xingtu_role', data.role)
      localStorage.setItem('xingtu_token', data.token)
    } catch {
      if (registering) {
        setAccounts({...accounts, login:account})
        setPasswords({login:'', register:''})
        setMode('login')
      }
      setShowPwd(false)
      invalid((registering ? '注册成功。' : '') + '请允许本站保存登录状态后重新登录。')
      return
    }
    onLogin(data.role)
  }

  async function request(action: 'code' | 'submit') {
    if (pending.current || (action === 'code' && seconds)) return
    const email = account.trim()
    if (!email) return invalid(registering || userRole === 'admin' ? '请输入邮箱' : '请输入邮箱或手机号', 'account')
    if (registering && !/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(email)) return invalid('请输入有效的邮箱地址', 'account')
    if (action === 'submit') {
      if (registering && !/^\d{6}$/.test(code)) return invalid('请输入邮件中的 6 位验证码', 'code')
      if (!password) return invalid('请填写密码', 'password')
      if (registering && (Array.from(password).length < 8 || !/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/\d/.test(password))) {
        return invalid('密码至少 8 位，含大小写字母和数字', 'password')
      }
      if (registering && new TextEncoder().encode(password).length > 72) return invalid('密码过长，最多 72 字节', 'password')
    }
    const endpoint = action === 'code' ? 'send-code' : userRole === 'admin' ? 'admin/login' : mode
    const body = action === 'code' ? {account:email} : {
      account:email, password, role:userRole === 'admin' ? undefined : userRole, code:registering ? code : undefined,
    }
    const controller = new AbortController()
    pending.current = controller
    setBusy(action)
    resetFeedback()
    let timedOut = false
    const timeout = window.setTimeout(() => { timedOut = true; controller.abort() }, 20000)
    try {
      const r = await fetch('/api/auth/' + endpoint, {
        method:'POST', headers:{'Content-Type':'application/json'}, signal:controller.signal, body:JSON.stringify(body),
      })
      const d = await r.json().catch(() => null)
      if (controller.signal.aborted) return
      if (action === 'code' && (d?.success || r.status === 429)) {
        const at = Date.now()
        const wait = Number.isFinite(d?.retry_after) ? Math.max(1, d.retry_after) : 60
        setSent(previous => ({...previous, [recipient]:at + wait * 1000}))
        setNow(at)
      }
      if (!r.ok || !d?.success) {
        const message = d?.detail || d?.message
        invalid(typeof message === 'string' ? message : r.status === 429 ? '操作频繁，请稍后再试' : '服务暂时不可用，请稍后重试')
        return
      }
      if (action === 'code') {
        setCode(current => current === code ? '' : current)
        setNotice('验证码已发送，10 分钟内有效')
        if (document.activeElement?.classList.contains('auth-code-send') || document.activeElement === document.body) {
          document.getElementById('auth-code')?.focus()
        }
      } else if (d.data?.token && d.data.role === userRole) {
        enter(d.data)
      } else if (registering && !d.data) {
        // Compatibility with earlier servers during a rolling upgrade.
        setMode('login')
        setAccounts({...accounts, login:account})
        setPasswords({ login:password, register:'' })
        setShowPwd(false)
        setNotice('注册成功，请登录')
      } else invalid('未能登录，请重新尝试')
    } catch {
      if (timedOut || !controller.signal.aborted) {
        invalid(action === 'submit' && registering ? '连接中断，请先尝试登录确认注册结果' : '连接中断，请稍后重试')
      }
    } finally {
      window.clearTimeout(timeout)
      if (pending.current === controller) {
        pending.current = null
        setBusy(null)
      }
    }
  }

  const roleLabel = userRole === 'admin' ? '管理员' : userRole === 'enterprise' ? '企业' : '求职者'

  return (
    <div className="auth-stage">
      <div className="auth-wrap">
        <section className="auth-panel" data-auth-panel data-mode={mode} data-role={userRole} aria-labelledby="auth-title">
          <Link to="/" className="auth-back"><ArrowLeft aria-hidden="true" />返回星图</Link>
          <div className="auth-heading">
            <div className="auth-emblem" data-auth-emblem aria-hidden="true"><BrandLogo variant="mark" /></div>
            <h2 id="auth-title">{mode === 'login' ? '登录' : '注册'}星图</h2>
            <p>{roleLabel}入口</p>
          </div>
          {userRole !== 'admin' && (
            <div className="auth-tabs" aria-label="账户操作">
              <button type="button" disabled={busy === 'submit'} onClick={() => switchMode('login')} aria-pressed={mode === 'login'}>登录</button>
              <button type="button" disabled={busy === 'submit'} onClick={() => switchMode('register')} aria-pressed={mode === 'register'}>注册</button>
            </div>
          )}
          <form className="auth-fields" onSubmit={event => { event.preventDefault(); void request('submit') }} aria-busy={!!busy} noValidate>
            <div>
              <label htmlFor="auth-account" className="auth-label">邮箱{!registering && userRole !== 'admin' && ' / 手机号'}</label>
              <div className="auth-input-wrap" data-auth-field="account">
                <input id="auth-account" name="username" value={account} onChange={e => changeAccount(e.target.value)} readOnly={!!busy}
                  inputMode={registering || userRole === 'admin' ? 'email' : 'text'} autoCapitalize="none" spellCheck={false}
                  autoComplete="username" placeholder={userRole === 'admin' ? '请输入管理员邮箱' : registering ? '请输入注册邮箱' : '请输入邮箱或手机号'} className="auth-input" />
              </div>
            </div>
            {registering && <div className="auth-code">
              <label htmlFor="auth-code" className="auth-label">验证码</label>
              <div className="auth-code-row">
                <div className="auth-input-wrap" data-auth-field="code">
                  <input id="auth-code" value={code} onChange={e => { setCode(e.target.value.replace(/\s/g, '')); setError('') }}
                    readOnly={busy === 'submit'} inputMode="numeric" autoComplete="one-time-code" placeholder="6 位数字" className="auth-input" />
                </div>
                <button type="button" onClick={() => void request('code')} disabled={!!busy || seconds > 0} className="auth-code-send">
                  {busy === 'code' ? '发送中…' : seconds ? seconds + ' 秒' : expires ? '重新发送' : '获取验证码'}
                </button>
              </div>
            </div>}
            <div>
              <label htmlFor="auth-password" className="auth-label">密码{registering && <span>至少 8 位，含大小写字母和数字</span>}</label>
              <div className="auth-input-wrap" data-auth-field="password">
                <input id="auth-password" name="password" value={password} onChange={e => { setPasswords({...passwords, [mode]:e.target.value}); setError('') }} readOnly={busy === 'submit'}
                  type={showPwd ? 'text' : 'password'} autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                  placeholder="请输入密码" className="auth-input auth-password" />
                <button type="button" onClick={() => setShowPwd(!showPwd)} className="auth-eye"
                  aria-label={showPwd ? '隐藏密码' : '显示密码'} aria-pressed={showPwd}>
                  {showPwd ? <Eye aria-hidden="true" /> : <EyeOff aria-hidden="true" />}
                </button>
              </div>
            </div>
            {mode === 'login' && <label className="auth-remember">
              <input type="checkbox" disabled={!!busy} checked={remember} onChange={e => setRemember(e.target.checked)} />在此设备上记住账号
            </label>}
            <div className="auth-action">
              <div className="auth-feedback">
                {error ? <span className="auth-error" role="alert">{error}</span> : <span role="status">{notice}</span>}
              </div>
              <button type="submit" disabled={!!busy} className="auth-submit" data-auth-submit>
                {busy === 'submit' ? <><Loader2 className="animate-spin" aria-hidden="true" />{registering ? '正在注册' : '正在登录'}</> : registering ? '注册并进入' : '登录'}
              </button>
            </div>
          </form>
        </section>
      </div>
    </div>
  )
}
