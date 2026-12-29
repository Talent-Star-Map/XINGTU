import LiveSearchInput from '../LiveSearchInput'
import { useState } from 'react'
import { useList } from '../../lib/management'
import { ChevronRight, Loader2, RotateCcw, Network } from 'lucide-react'
type Node = { id: string; name: string; type: string; member_count?: number }
export default function GraphRolePicker({ value, onChange }: { value: string; onChange: (role: string) => void }) {
  const [nature, setNature] = useState('')
  const [query, setQuery] = useState('')
  const params = new URLSearchParams({ stage: nature ? 'roles' : 'nature', nature })
  const {data,loading,error:failure,reload} = useList<{ ready:boolean; nodes:Node[] }>('kg/explorer/employment?'+params)
  const error = failure ? '岗位目录加载失败' : !data?.ready ? '岗位图谱暂未就绪' : ''
  const nodes = data?.nodes || []
  const options = nodes.filter(node => node.type === (nature ? 'Cluster' : 'Nature') && node.name.toLowerCase().includes(query.toLowerCase()))
  return <section className="space-y-3" aria-label="图谱分级岗位选择">
    <div className="flex flex-wrap items-center gap-2 text-xs"><Network className="h-4 w-4 text-blue-500" /><button onClick={() => { setNature(''); setQuery('') }} className="font-semibold text-blue-500">岗位全景</button><ChevronRight className="h-3 w-3" /><span>{nature || '选择工作性质'}</span>{nature && <><ChevronRight className="h-3 w-3" /><span className="opacity-60">选择岗位方向</span></>}</div>
    <LiveSearchInput aria-label="筛选图谱岗位" value={query} onValueChange={setQuery} placeholder={nature ? '筛选该工作性质下的岗位方向' : '筛选工作性质'} className="w-full rounded-xl border bg-transparent px-3 py-2 text-xs outline-none focus:ring-2 focus:ring-blue-300" style={{ borderColor: 'var(--color-outline-variant)' }} />
    {loading ? <p className="flex items-center gap-2 py-4 text-xs opacity-60"><Loader2 className="h-4 w-4 animate-spin" />正在读取岗位图谱目录…</p> : error ? <div role="alert" className="flex items-center justify-between gap-3 text-xs text-amber-700"><span>{error}</span><button onClick={reload} className="flex shrink-0 items-center gap-1"><RotateCcw className="h-3 w-3" />重试</button></div> : <div className="grid max-h-64 grid-cols-1 gap-2 overflow-y-auto sm:grid-cols-2">{options.map(node => <button key={node.id} onClick={() => { if (nature) onChange(node.name); else { setNature(node.name); setQuery('') } }} aria-pressed={nature ? value === node.name : undefined} className="flex items-center justify-between gap-2 rounded-xl border p-3 text-left text-xs" style={{ borderColor: nature && value === node.name ? 'var(--color-primary)' : 'var(--color-outline-variant)', background: nature && value === node.name ? 'var(--color-primary-fixed)' : undefined }}><span className="font-medium">{node.name}</span><span className="flex shrink-0 items-center gap-1 text-[10px] opacity-50">{node.member_count || 0} 条招聘<ChevronRight className="h-3 w-3" /></span></button>)}{!options.length && <p className="py-3 text-xs opacity-50">暂无匹配目录，可更换工作性质或在上方填写目标岗位。</p>}</div>}
    <p className="text-[10px] opacity-50">选择岗位方向后，可在上方补充具体的职位名称。</p>
  </section>
}
