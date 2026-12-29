/** Only link to external websites, never to a path relative to the recruiting app. */
export function website(value?: string) {
  if (!value?.trim()) return undefined
  const raw = value.trim()
  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : 'https://' + raw)
    if (!url.hostname.includes('.') || url.password || url.username || /[\\\s]/.test(raw)) return undefined
    return url.href
  } catch {
    return undefined
  }
}

export async function profileRequest<T>(action: 'profile' | 'avatar', init?: RequestInit): Promise<T> {
  const response = await fetch('/api/auth/' + action, init).catch(() => null)
  if (!response) throw new Error('连接中断，请检查网络后重试')
  const result = await response.json().catch(() => null)
  if (!response.ok || !result?.success) {
    const detail = result?.detail || result?.error?.message
    throw new Error(response.status === 413 ? '图片过大，请缩小后重新上传' :
      typeof detail === 'string' && /[\u4e00-\u9fa5]/.test(detail) && detail.length <= 100
        ? detail : '请求未完成，请稍后重试')
  }
  return result.data
}
