import { useRef, useState } from 'react'
import { ArrowUpRight, ExternalLink, RefreshCw } from 'lucide-react'
import OpportunityMap, { type RegionStat } from './OpportunityMap'
import SkillRiver, { type SkillWindow } from './SkillRiver'
import { sourceTime, useTrendSource } from '../../lib/useTrendRefresh'
import GitHubDailyObservation, { type Snapshot } from './GitHubDailyObservation'
import CitySalaryDistribution from './CitySalaryDistribution'
import { EmptyVisual, VisualCard } from './VisualPrimitives'

type Count = { name: string; count: number }
type Sources = {
  evidence: { id: number; url: string; title: string; city: string; company?: string
    salary_mid_k: number | null; source: string; collected_at?: string }[]
  evidence_total: number
}
type Market = Sources & {
  cities: RegionStat[]; families: string[]; city_options: string[]; skills: Count[]
  provinces: RegionStat[]; province_cities: Record<string, string[]>; unmapped_jobs: number
  total_jobs: number; companies: number; salary_samples: number; method: string
  latest_collection?: string; latest_salary_collection?: string
}
type OpenSource = {
  repo_count: number; latest_collection?: string; history: Snapshot[]; skills: Count[]
  repos: { name: string; url: string; language?: string; stars: number }[]
}
type Scope = { refreshKey: number; onRefresh: () => void }
type SourceState = { loading: boolean; failed: boolean; data?: unknown; retry: () => void }

function ReadState({ source, name }: { source: SourceState; name: string }) {
  if (source.failed) return <p role="alert" className="text-sm py-2">
    {name}暂时无法更新。{source.data ? '仍显示上次读取的结果。' : ''}
    <button className="min-h-10 underline ml-2" onClick={source.retry}>重试{name}</button>
  </p>
  if (!source.data && source.loading) return <div role="status" className="grid place-items-center min-h-56 text-sm opacity-70">正在读取{name}…</div>
  return null
}

function Refresh({ busy, onRefresh }: { busy: boolean; onRefresh: () => void }) {
  return <button onClick={onRefresh} disabled={busy} className="text-xs border rounded-lg px-3 py-2 min-h-10 min-w-[6.5rem] justify-center inline-flex gap-2 items-center">
    <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />{busy ? '更新中…' : '刷新数据'}
  </button>
}

function Ranking({ values, selected, onSelect }: { values: Count[]; selected?: string; onSelect?: (value: string) => void }) {
  if (!values.length) return <EmptyVisual>当前条件下暂无可统计的标签</EmptyVisual>
  return <ol className="text-xs tabular-nums">{values.slice(0, 12).map(({ name, count }) => {
    const row = <>
      <span className="truncate text-left" title={name}>{name}</span>
      <span className="rounded-full h-2 overflow-hidden bg-[var(--color-surface-container)]">
        <span aria-hidden className="xt-measure block h-full rounded-full" style={{
          background: onSelect ? 'var(--color-primary)' : '#13a89e',
          transform: `scaleX(${count / Math.max(1, values[0].count)})`,
        }} />
      </span>
      <span className="text-right">{count.toLocaleString()}</span>
    </>
    const layout = 'grid grid-cols-[32%_1fr_3rem] gap-2 items-center w-full min-h-8 p-1 rounded-md'
    return <li key={name}>{onSelect
      ? <button className={layout + ' hover:bg-[var(--color-surface-container)] aria-pressed:bg-[var(--color-surface-container-high)]'}
          aria-pressed={selected === name} aria-controls="xt-job-sources" onClick={() => onSelect(selected === name ? '' : name)}>{row}</button>
      : <div className={layout}>{row}</div>}</li>
  })}</ol>
}

export default function JobseekerInsights({ refreshKey, onRefresh, view, onOpenPosting }: Scope & {
  view: 'visuals' | 'github'; onOpenPosting: (id: number, title: string) => void
}) {
  const [family, setFamily] = useState('')
  const [experience, setExperience] = useState('')
  const [city, setCity] = useState('')
  const [skill, setSkill] = useState('')
  const [province, setProvince] = useState('')
  const active = view === 'visuals'
  const query = new URLSearchParams({ family, experience, city })
  const market = useTrendSource<Market>(active ? `/api/trend/visuals?part=market&${query}` : null, refreshKey)
  const weekly = useTrendSource<SkillWindow[]>(active && !city && !experience
    ? `/api/trend/visuals?part=weekly&family=${encodeURIComponent(family)}` : null, refreshKey)
  const filtered = useTrendSource<Sources>(active && skill
    ? `/api/trend/visuals?part=evidence&${query}&skill=${encodeURIComponent(skill)}` : null, refreshKey)
  const changing = market.loading && !market.data && !!market.previous
  const data = changing ? market.previous : market.data
  const sources = skill ? filtered.data : data
  const activeProvince = data?.provinces.some(row => row.city === province) ? province : ''
  const scope = [family, experience, city].filter(Boolean).join(' · ')
  const selectCity = (value: string) => { setCity(value); setSkill(''); setProvince('') }
  const reset = () => { setFamily(''); setExperience(''); selectCity('') }
  const sourceRef = useRef<HTMLDivElement>(null)
  const skillsRef = useRef<HTMLDivElement>(null)
  const reveal = (target: HTMLDivElement | null) => {
    target?.focus({ preventScroll: true })
    target?.scrollIntoView({ block: 'start' })
  }
  if (!active) return <OpenSourceInsights refreshKey={refreshKey} onRefresh={onRefresh} />
  const options = market.previous
  const panel = { background: 'var(--color-surface-container-lowest)', borderColor: 'var(--color-outline-variant)' }
  const fields = 'w-full min-w-0 min-h-10 border rounded-lg px-1 sm:px-2 py-2 truncate bg-[var(--color-surface-container-lowest)]'
  return <div className="space-y-5 xt-screen">
    <div className="rounded-2xl border p-4 flex items-center justify-between gap-3 flex-wrap" style={panel}>
      <h2 className="text-base font-bold">招聘样本与技能需求</h2>
      <Refresh busy={market.loading || weekly.loading || filtered.loading} onRefresh={onRefresh} />
      <div className="w-full grid grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] sm:grid-cols-[minmax(0,13rem)_minmax(0,9rem)_minmax(0,11rem)_max-content] gap-2 text-sm">
        <select aria-label="岗位方向" className={fields} value={family} onChange={e => { setFamily(e.target.value); selectCity('') }}>
          <option value="">全部技术方向</option>
          {options?.families.map(f => <option key={f}>{f}</option>)}
        </select>
        <select aria-label="经验要求" className={fields} value={experience} onChange={e => { setExperience(e.target.value); selectCity('') }}>
          <option value="">全部经验要求</option>
          {['应届', '不限', '1-3', '3-5', '5-10'].map(v => <option key={v} value={v}>{v.includes('-') ? `${v}年` : v}</option>)}
        </select>
        <select aria-label="工作城市" className={fields} value={city} onChange={e => selectCity(e.target.value)}>
          <option value="">全部工作城市</option>
          {options?.city_options.map(v => <option key={v}>{v}</option>)}
        </select>
        <button onClick={reset} className="min-h-10 px-2 text-xs underline" style={{ visibility: scope || skill || activeProvince ? 'visible' : 'hidden' }}>重置筛选</button>
      </div>
    </div>
    {!changing && <ReadState name="招聘数据" source={market} />}
    {data && !data.total_jobs && <EmptyVisual>当前没有符合条件的招聘。{scope && <button className="ml-2 min-h-10 underline" onClick={reset}>查看全部</button>}</EmptyVisual>}
    {data && data.total_jobs > 0 && <div className="relative">
      {changing && <div role="status" className="absolute inset-0 z-10">
        <div className="sticky top-2 py-2 text-sm text-center rounded-xl" style={panel}>正在更新招聘样本…</div>
      </div>}
      <div className="space-y-5" aria-busy={changing} aria-hidden={changing} inert={changing}
        style={changing ? { opacity: .25 } : undefined}>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3" aria-label="样本概况">{[
        ['招聘岗位', data.total_jobs, '按来源链接去重'], ['招聘企业', data.companies, '按企业名称去重'],
        ['工作城市', data.cities.filter(row => row.city !== '地点未注明').length, '仅统计已标明地点'],
        ['有效薪资', data.salary_samples, `${Math.round(data.salary_samples / data.total_jobs * 100)}% 岗位可比较`],
      ].map(([label, value, note]) => <div key={label} className="rounded-xl border p-3 min-w-0" style={panel}>
        <p className="text-xs opacity-75">{label}</p>
        <p className="text-2xl sm:text-3xl font-bold tabular-nums mt-1"><span key={value} className="xt-stat">{value.toLocaleString()}</span></p>
        <p className="text-xs mt-1 opacity-70">{note}</p>
      </div>)}</div>
      <p className="text-xs opacity-75" aria-live="polite">{!changing && (scope || '全部技术岗位')} · {data.total_jobs.toLocaleString()} 条 · 最近采集 {sourceTime(data.latest_collection)}（北京时间）。有效月薪最近采集 {sourceTime(data.latest_salary_collection)}。</p>
      <div className="grid lg:grid-cols-2 gap-5 items-start">
        <div ref={skillsRef} className="min-w-0 scroll-mt-4" tabIndex={-1}>
          <VisualCard title="岗位中提到的技能" description="每个岗位的同一技能只计一次。点选一项筛选招聘原文，再点取消。">
            <Ranking values={data.skills} onSelect={setSkill} selected={skill} />
            <button className="mt-3 min-h-8 text-sm underline text-[var(--color-primary)]" onClick={() => reveal(sourceRef.current)}>
              查看{skill || '全部'}招聘来源 ↓
            </button>
          </VisualCard>
        </div>
        {!city && !experience ? <VisualCard title="每周技能变化" description="每周取同一招聘链接的最后一次完整公开记录。">
          <ReadState name="每周记录" source={weekly} />
          {weekly.data && <SkillRiver windows={weekly.data} note="按周比较技能提及数或提及率。" />}
        </VisualCard> : <CitySalaryDistribution cities={data.cities} scope={scope} onReset={reset} onCity={selectCity} />}
      </div>
      <div className="grid lg:grid-cols-2 gap-5 items-start">
        <VisualCard title="城市机会地图" description={`按工作城市汇总到省级，${data.unmapped_jobs} 条未能映射的记录保留在城市列表中。`}>
          <OpportunityMap rows={data.provinces} selected={activeProvince}
            onPick={name => setProvince(name === activeProvince ? '' : name)} />
          {activeProvince && <div className="mt-3 text-xs rounded-lg border p-3">
            <p className="font-semibold mb-2">{activeProvince} · 选择工作城市</p>
            <div className="flex flex-wrap gap-2">{data.province_cities[activeProvince]?.map(name =>
              <button key={name} className="border min-h-8 px-2 py-1 rounded" onClick={() => selectCity(name)}>{name}</button>
            ) || '当前筛选下暂无样本'}</div>
          </div>}
        </VisualCard>
        {!city && !experience ? <CitySalaryDistribution cities={data.cities} scope={scope} onReset={reset} onCity={selectCity} /> :
          <VisualCard title="城市机会对比" description="周记录暂不区分经验和城市。这里展示筛选后的城市分布。">
            <CityTable rows={data.cities} onCity={selectCity} />
          </VisualCard>}
      </div>
      {!city && !experience && <VisualCard title="城市机会对比" description="按岗位数量列出前 15 个城市。有三份以上有效样本时展示薪资中位数。">
        <CityTable rows={data.cities} onCity={selectCity} />
      </VisualCard>}
      <div ref={sourceRef} id="xt-job-sources" tabIndex={-1} className="scroll-mt-4">
        <VisualCard title={skill ? `招聘原文 · ${skill}` : '招聘样本与数据来源'}
          description={sources ? `共 ${sources.evidence_total} 条，展示最近采集的 ${sources.evidence.length} 条。` : undefined}
          action={<button className="min-h-8 shrink-0 underline text-xs" onClick={() => reveal(skillsRef.current)}>回到技能 ↑</button>}>
          {skill && <>
            <button onClick={() => setSkill('')} className="mb-2 min-h-10 text-sm underline">取消 {skill} 筛选</button>
            <ReadState name="招聘原文" source={filtered} />
          </>}
          <div className="grid md:grid-cols-2 gap-3">{sources?.evidence.map(r => <article key={r.id}
            className="rounded-lg border p-3 min-w-0 [overflow-wrap:anywhere] flex flex-col" style={panel}>
            <a href={r.url} target="_blank" rel="noreferrer"
              className="-mx-3 -mt-3 min-h-[44px] flex items-center justify-between gap-2 rounded-t-lg px-3 py-2 hover:underline underline-offset-4 hover:bg-[var(--color-surface-container-low)]">
              <span className="text-sm font-semibold">{r.title}<span className="sr-only">（新窗口打开招聘原文）</span></span><ExternalLink aria-hidden className="h-3.5 w-3.5 shrink-0" />
            </a>
            <p className="text-xs text-[var(--color-on-surface-variant)] mb-2">{r.company || '企业未注明'} · {r.city} · {r.salary_mid_k == null ? '暂无可比月薪' : `月薪区间中点 ${r.salary_mid_k}K`}</p>
            <div className="flex flex-wrap gap-x-2 items-center justify-between text-xs mt-auto">
              <span className="text-[var(--color-on-surface-variant)]">{r.source} · {sourceTime(r.collected_at)}</span>
              {r.company && <button className="xt-interactive min-h-[44px] -mr-2 -my-1 px-2 rounded-md underline underline-offset-4 text-[var(--color-primary)]"
                onClick={() => onOpenPosting(r.id, r.title)} aria-label={`查看采集记录 · ${r.title}`}>查看采集记录</button>}
            </div>
          </article>)}</div>
          <p className="text-xs opacity-70 leading-relaxed mt-4">{data.method}</p>
        </VisualCard>
      </div>
      </div>
    </div>}
  </div>
}

function CityTable({ rows, onCity }: { rows: RegionStat[]; onCity: (city: string) => void }) {
  return <div className="overflow-x-auto">
    <table className="w-full text-sm tabular-nums whitespace-nowrap">
      <thead className="text-xs opacity-75 border-b"><tr>{['工作城市', '岗位', '企业', '有效月薪', '中位数'].map(h =>
        <th key={h} className="py-3 pr-4 text-left font-medium">{h}</th>)}</tr></thead>
      <tbody>{rows.slice(0, 15).map(r => <tr key={r.city} className="border-b last:border-0">
        <td className="py-2 pr-4"><button onClick={() => onCity(r.city)} className="min-h-8 underline">{r.city}</button></td>
        <td className="pr-4"><div className="relative min-w-16">
          <span className="absolute inset-0 rounded bg-blue-400/25 xt-measure" style={{ transform: `scaleX(${r.jobs / Math.max(1, rows[0]?.jobs)})` }} />
          <span className="relative px-2">{r.jobs}</span>
        </div></td>
        <td className="pr-4">{r.companies}</td><td className="pr-4">{r.salary_samples} 条 · {Math.round(r.salary_samples / r.jobs * 100)}%</td>
        <td>{r.salary_samples >= 3 ? `${r.median_salary_k}K` : '样本不足'}</td>
      </tr>)}</tbody>
    </table>
  </div>
}

function OpenSourceInsights({ refreshKey, onRefresh }: Scope) {
  const source = useTrendSource<OpenSource>('/api/trend/visuals?part=github', refreshKey)
  const [date, setDate] = useState('')
  const data = source.data
  const daily = data?.history.find(s => s.date === date) ?? data?.history[data.history.length - 1]
  return <div className="space-y-5 xt-screen">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-base font-bold">GitHub 开源观察</h2>
      <Refresh busy={source.loading} onRefresh={onRefresh} />
    </div>
    <ReadState name="开源数据" source={source} />
    {data && <>
      <div className="grid lg:grid-cols-2 gap-5 items-start">
        <VisualCard title="仓库技术标签" description={`共 ${data.repo_count.toLocaleString()} 个仓库，每个仓库同名标签只计一次。最近采集 ${sourceTime(data.latest_collection)}（北京时间）。`}>
          <Ranking values={data.skills} />
          <p className="text-xs opacity-75 mt-3">按主要语言与 Topics 汇总。开源热度与岗位需求分别统计。</p>
        </VisualCard>
        <GitHubDailyObservation snapshots={data.history} daily={daily} onDate={setDate} />
      </div>
      {daily && <VisualCard title={`每日榜单 · ${daily.date}`} description={`本次保存 ${daily.repo_count} 个仓库，排名仅代表采集时刻。`}>
        <div className="overflow-x-auto">
          <table className="w-full text-xs tabular-nums">
            <thead className="opacity-75 border-b"><tr>{['序号', '仓库', '语言', '累计 Stars', '当日 Stars'].map(v => <th key={v} className="p-3 text-left whitespace-nowrap">{v}</th>)}</tr></thead>
            <tbody>{daily.repos?.map(r => <tr key={r.source_id} className="border-b last:border-0">
              <td className="p-3">{r.rank}</td>
              <td className="p-3"><a href={r.url} target="_blank" rel="noreferrer" className="inline-flex items-center min-h-[44px] -my-2 font-semibold underline underline-offset-4 [overflow-wrap:anywhere]">{r.source_id}</a>
                <p className="opacity-70 mt-1 max-w-md truncate">{r.description}</p></td>
              <td className="p-3">{r.primary_language || '未注明'}</td>
              <td className="p-3">{r.stars?.toLocaleString() ?? '未公开'}</td>
              <td className="p-3">{r.stars_today == null ? '未公开' : `+${r.stars_today}`}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </VisualCard>}
      <VisualCard title="来源仓库" description="按已采集的累计 Stars 排序。">
        <div className="grid md:grid-cols-2 gap-x-6 gap-y-2">{data.repos.map(r =>
          <a key={r.name} href={r.url} target="_blank" rel="noreferrer" className="flex items-center min-h-[44px] gap-2 border-b py-2 text-xs hover:underline underline-offset-4">
            <span className="flex-1 truncate font-medium">{r.name}</span>
            <span className="opacity-75">{r.language} · ★ {r.stars.toLocaleString()}</span><ArrowUpRight className="h-3.5 w-3.5" />
          </a>)}</div>
      </VisualCard>
    </>}
  </div>
}
