import { memo, useId, useRef, useState } from 'react'
import { profileLink } from '../../preview/utils'
import { Camera } from 'lucide-react'
import type { PersonalInfoContent } from '../../../../types/resume'

/** 表单字段定义 — 顺序按截图排版 */
const FIELDS: {
  key: keyof PersonalInfoContent
  label: string
  type?: 'text' | 'select'
  options?: string[]
  fullWidth?: boolean
}[] = [
  { key: 'fullName', label: '姓名' },
  { key: 'jobTitle', label: '职位' },
  { key: 'age', label: '年龄' },
  { key: 'gender', label: '性别', type: 'select', options: ['', '男', '女', '其他'] },
  { key: 'politicalStatus', label: '政治面貌', type: 'select', options: ['', '群众', '共青团员', '中共党员', '民主党派', '无党派人士'] },
  { key: 'ethnicity', label: '民族', type: 'select', options: ['', '汉族', '蒙古族', '回族', '藏族', '维吾尔族', '满族', '其他'] },
  { key: 'hometown', label: '籍贯' },
  { key: 'maritalStatus', label: '婚姻状况', type: 'select', options: ['', '未婚', '已婚', '离异', '保密'] },
  { key: 'yearsOfExperience', label: '工作年限' },
  { key: 'educationLevel', label: '最高学历', type: 'select', options: ['', '高中', '大专', '本科', '硕士', '博士', '其他'] },
  { key: 'email', label: '邮箱' },
  { key: 'phone', label: '电话' },
  { key: 'wechat', label: '微信' },
  { key: 'location', label: '所在地' },
  { key: 'website', label: '个人网站', fullWidth: true },
  { key: 'github', label: 'GitHub', fullWidth: true },
  { key: 'linkedin', label: 'LinkedIn', fullWidth: true },
]

/** 输入框统一样式 — 圆角细边 + focus 蓝边 */
const INPUT_CLASS = 'w-full h-10 px-3 rounded-lg border border-zinc-200 text-sm text-zinc-800 outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-100 transition-colors bg-white placeholder:text-zinc-400'

function PersonalInfoFormImpl({
  content, onChange,
}: { content: PersonalInfoContent; onChange: (c: PersonalInfoContent) => void }) {
  const c = content || ({} as PersonalInfoContent)
  const prefix = useId()
  const [photoError, setPhotoError] = useState('')
  const latest = useRef({ c, onChange })
  latest.current = { c, onChange }
  const set = (k: keyof PersonalInfoContent, v: string) => latest.current.onChange({ ...latest.current.c, [k]: v })
  const fileRef = useRef<HTMLInputElement>(null)

  const avatarShape: 'circle' | 'photo1inch' = c.avatarShape || 'circle'
  const onPickFile = () => fileRef.current?.click()
  const onFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    e.target.value = ''
    setPhotoError('')
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 2 * 1024 * 1024) {
      setPhotoError('请选择 2 MB 以内的 JPG、PNG 或 WebP 图片。')
      return
    }
    const reader = new FileReader()
    reader.onerror = () => setPhotoError('图片未能读取，请换一张。')
    reader.onload = () => set('avatar', String(reader.result || ''))
    reader.readAsDataURL(file)
  }

  const avatarBoxClass = avatarShape === 'circle'
    ? 'h-12 w-12 rounded-full'
    : 'h-14 w-11 rounded-md'

  const essential = ['fullName', 'jobTitle', 'email', 'phone']
  const other = FIELDS.filter(f => !essential.includes(f.key))
  const filled = other.filter(f => !!c[f.key]).length
  const fields = (rows: typeof FIELDS) => (
      <div className="grid grid-cols-2 gap-x-6 gap-y-4">
        {rows.map((f) => {
          const value = c[f.key]
          const link = ['github', 'website', 'linkedin'].includes(f.key)
          const hiddenLink = link && !!value && !profileLink(value)
          return (
            <div key={f.key} className={`space-y-1.5 ${f.fullWidth ? 'col-span-full' : ''}`}>
              <label htmlFor={prefix + f.key} className="block text-xs text-zinc-500">{f.label}</label>
              {f.type === 'select' ? (
                <div className="relative">
                  <select id={prefix + f.key}
                    value={c[f.key] as string || ''}
                    onChange={(e) => set(f.key, e.target.value)}
                    className={`${INPUT_CLASS} appearance-none pr-9`}
                  >
                    {f.options!.map(o => <option key={o} value={o}>{o || f.label}</option>)}
                  </select>
                  <span aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-zinc-400 text-xs">▾</span>
                </div>
              ) : (
                <input
                  id={prefix + f.key} type={f.key === 'email' ? 'email' : f.key === 'phone' ? 'tel' : 'text'}
                  value={c[f.key] as string || ''}
                  onChange={(e) => set(f.key, e.target.value)}
                  placeholder={f.label}
                  aria-invalid={hiddenLink || undefined}
                  aria-describedby={hiddenLink ? prefix + f.key + '-link' : undefined}
                  className={INPUT_CLASS}
                />
              )}
              {hiddenLink && <span id={prefix + f.key + '-link'} className="block text-xs text-zinc-500">
                此内容仅保留在草稿里。请填写账号名或不含登录信息的完整网址。
              </span>}
            </div>
          )
        })}
      </div>
  )
  return (
    <div className="space-y-4">
      {fields(FIELDS.filter(f => essential.includes(f.key)))}
      {/* ─── 头像区 ─── */}
      <div className="flex flex-wrap items-center gap-3">
        {/* 上传框 — 形状由 avatarShape 决定 */}
        <button
          type="button"
          onClick={onPickFile}
          className={`relative ${avatarBoxClass} border-2 border-dashed border-zinc-300 hover:border-blue-400 transition-all flex items-center justify-center bg-zinc-50 text-zinc-400 overflow-hidden shrink-0`}
          title="点击上传头像"
        >
          {c.avatar ? (
            <img src={c.avatar} alt="当前证件照" className="h-full w-full object-cover" />
          ) : (
            <Camera className="h-6 w-6" />
          )}
        </button>
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            onChange={onFileChange}
          />
        {!c.avatar ? <button type="button" className="text-sm min-h-9 text-zinc-500" onClick={onPickFile}>添加证件照（选填）</button>
        : <><div className="inline-flex p-1 rounded-full bg-zinc-100 text-sm">
          {(['circle', 'photo1inch'] as const).map((shape) => (
            <button
              key={shape} aria-pressed={avatarShape === shape}
              type="button"
              onClick={() => set('avatarShape', shape)}
              className={`px-4 h-8 rounded-full transition-colors ${
                avatarShape === shape
                  ? 'bg-white text-zinc-800 shadow-sm font-medium'
                  : 'text-zinc-500 hover:text-zinc-700'
              }`}
            >
              {shape === 'circle' ? '圆形' : '1寸照'}
            </button>
          ))}
        </div><button type="button" className="text-sm min-h-9" onClick={() => set('avatar', '')}>移除照片</button></>}
      </div>
      {other.length > 0 && <details className="editor-optional">
        <summary>更多个人信息（选填）{filled ? ' · 已填 ' + filled + ' 项' : ''}</summary>
        {fields(other)}
      </details>}
      {photoError && <p role="alert" style={{color:'var(--color-error)'}}>{photoError}</p>}
    </div>
  )
}

// memo:content 引用不变时跳过重渲染
export const PersonalInfoForm = memo(PersonalInfoFormImpl)
