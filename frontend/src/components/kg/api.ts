/**
 * api.ts — 知识图谱 API 客户端(求职者端)
 * 封装 /api/kg/* 和 /api/kg/chat/* 的调用。
 */

const TOKEN = () => localStorage.getItem('xingtu_token') || ''

async function getJson<T = any>(url: string, signal?: AbortSignal): Promise<T> {
  const r = await fetch(url, { signal, headers: { Authorization: `Bearer ${TOKEN()}` } })
  if (!r.ok) throw new Error(`${url} → ${r.status}`)
  const j = await r.json()
  if (!j.success) throw new Error(j.message || 'API error')
  return j.data
}

async function postJson<T = any>(url: string, body: any): Promise<T> {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN()}` },
    body: JSON.stringify(body),
  })
  if (!r.ok) throw new Error(`${url} → ${r.status}`)
  const j = await r.json()
  if (!j.success) throw new Error(j.message || 'API error')
  return j.data
}

export const kgApi = {
  uploadAttachment: async (file: File): Promise<ChatAttachment> => {
    const form = new FormData()
    form.append('file', file)
    const response = await fetch('/api/kg/chat/attachments', {
      method: 'POST', headers: { Authorization: `Bearer ${TOKEN()}` }, body: form,
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(response.status === 401 ? '登录已失效，请重新登录' : data.detail || '材料上传失败，请重试')
    return data.data
  },
  removeAttachment: (id: string) => fetch(`/api/kg/chat/attachments/${encodeURIComponent(id)}`, {
    method: 'DELETE', headers: { Authorization: `Bearer ${TOKEN()}` },
  }),
  personalGraph: (signal?: AbortSignal) => getJson('/api/kg/personal/graph', signal),
  overview: () => getJson('/api/kg/jobs/overview'),
  catalog: (includeUnverified = false, techStack = '', level = '') => {
    const p = new URLSearchParams({ include_unverified: String(includeUnverified) })
    if (techStack) p.set('tech_stack', techStack)
    if (level) p.set('level', level)
    return getJson(`/api/kg/catalog?${p}`)
  },
  roleDefinition: (role: string, draft = false) => getJson(`/api/kg/roles/definition?role=${encodeURIComponent(role)}&draft=${draft}`),
  roleDefinitionHistory: (role: string) => getJson(`/api/kg/admin/roles/${encodeURIComponent(role)}/versions`),
  roleDefinitionEvidence: (role: string) => getJson(`/api/kg/admin/roles/${encodeURIComponent(role)}/evidence`),
  saveRoleDefinition: (role: string, fields: Record<string, unknown>, publish: boolean, reviewNote: string) =>
    postJson(`/api/kg/admin/roles/${encodeURIComponent(role)}/versions`, { fields, publish, review_note: reviewNote }),
  graph: (limitJobs = 200, limitSkills = 80, techStack?: string | null, level?: string | null) => {
    const p = new URLSearchParams({
      limit_jobs: String(limitJobs),
      limit_skills: String(limitSkills),
    })
    if (techStack) p.set('tech_stack', techStack)
    if (level) p.set('level', level)
    return getJson(`/api/kg/jobs/graph?${p.toString()}`)
  },
  jobDetail: (id: number) => getJson(`/api/kg/jobs/${id}`),
  jobEvolution: (id: number, metric = 'salary_avg', from?: string, to?: string) => {
    const p = new URLSearchParams({ metric })
    if (from) p.set('from', from)
    if (to) p.set('to', to)
    return getJson(`/api/kg/jobs/${id}/evolution?${p.toString()}`)
  },
  jobChanges: (id: number) => getJson(`/api/kg/jobs/${id}/changes`),
  timelineAnchors: (bucket = 'month') => getJson(`/api/kg/snapshot/timeline?bucket=${bucket}`),
  snapshotAt: (date: string, limit = 100) =>
    getJson(`/api/kg/snapshot/at?date=${date}&limit=${limit}`),
  semanticSearch: (query: string, topK = 20, asOf?: string) =>
    postJson('/api/kg/semantic-search', { query, top_k: topK, as_of: asOf }),
  catalogSearch: (query: string, topK = 8) =>
    postJson('/api/kg/catalog-search', { query, top_k: topK }),
  personalRecommend: () => getJson('/api/kg/personal/recommend'),
  personalGap: (jobId: number) => getJson(`/api/kg/personal/gap?job_id=${jobId}`),
  chatTools: () => getJson('/api/kg/chat/tools'),
}

export type ChatAttachment = { id: string; name: string; kind: 'document' | 'image'; truncated: boolean; expires_in: number }

export type KgEvent =
  | { event: 'materials_started' }
  | { event: 'profile_ready'; status: 'ready' | 'empty' | 'unavailable'; sources: string[] }
  | { event: 'plan_started'; step: string }
  | { event: 'plan_ready'; plan_id: string; tasks: any[]; execution_mode: string }
  | { event: 'executor_step'; task_id: string; status: string; tool: string; description: string }
  | { event: 'tool_call'; task_id: string; tool: string; args: any }
  | { event: 'tool_result'; task_id: string; result: string; full_result?: any }
  | { event: 'report_token'; token: string }
  | { event: 'report_done'; answer: string; references: any[]; execution_count: number }
  | { event: 'error'; message: string }

/**
 * 流式调用 /api/kg/chat,逐个回调事件。
 */
export async function streamChat(
  message: string,
  onEvent: (ev: KgEvent) => void,
  history?: any[],
  jobId?: number,
  signal?: AbortSignal,
  attachmentIds?: string[],
) {
  const resp = await fetch('/api/kg/chat', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${TOKEN()}`,
    },
    body: JSON.stringify({ message, history, job_id: jobId, attachment_ids: attachmentIds || [] }),
    signal,
  })
  if (!resp.ok || !resp.body) {
    const error = await resp.json().catch(() => ({}))
    throw new Error(resp.status === 401 ? '登录已失效，请重新登录' : typeof error.detail === 'string' ? error.detail : resp.status === 422 ? '问题、对话或附件无效，请检查后重试' : '智能问答暂不可用，请稍后重试')
  }
    const reader = resp.body.getReader()
    const decoder = new TextDecoder()
    let buf = ''
    let completed = false
    try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buf += decoder.decode(value, { stream: true })
      buf = buf.replace(/\r\n/g, '\n')
      let nl
      while ((nl = buf.indexOf('\n\n')) !== -1) {
        const chunk = buf.slice(0, nl)
        buf = buf.slice(nl + 2)
        const payload = chunk.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trimStart()).join('\n').trim()
        if (!payload) continue
        if (payload === '[DONE]') {
          if (!completed) throw new Error('回答未完成，请重试')
          return
        }
        try {
          const ev: KgEvent = JSON.parse(payload)
          if (ev.event === 'report_done' || ev.event === 'error') completed = true
          onEvent(ev)
        } catch {
          /* ignore */
        }
      }
    }
    if (!completed && !signal?.aborted) throw new Error('连接已中断，已保留收到的内容，请重试')
    } finally {
      await reader.cancel().catch(() => {})
      reader.releaseLock()
    }
}
