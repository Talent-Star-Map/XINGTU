import MatchRadar from '../visuals/MatchRadar'
import MatchGauge from './MatchGauge'
import DimensionBars, { type DimensionScore } from './DimensionBars'

const LABELS: Record<string, string> = { experience: '经验', education: '学历', salary: '月薪', location: '地点' }

export interface ScoreReport {
  overall: number
  grade: string
  summary: string
  score_version?: string
  dims: Record<string, DimensionScore>
  dimension_formula?: Record<string, string>
  missing_information?: string[]
  unavailable_job_information?: string[]
  raw_inputs_snapshot?: { source?: string; profile_skill_count?: number; job_skill_count?: number }
}

export default function MatchScorePanel({ result, onReview, reviewingDisabled }: { result: ScoreReport; onReview?: () => void; reviewingDisabled?: boolean }) {
  const missing = result.missing_information || []
  const absent = (result.unavailable_job_information || []).filter(key => !missing.includes(key))
  const source = result.raw_inputs_snapshot?.source
  const single = result.raw_inputs_snapshot?.job_skill_count === 1
  const scope = source === 'resume_center' ? '本份简历' : source === 'resume_cache' ? '上次解析的简历' :
    source === 'profile_field' ? '账号资料' : '所选技能'
  const labels = (keys: string[]) => keys.map(key => LABELS[key] || key).join('、')
  return (
    <section aria-label="匹配结果" className="rounded-2xl border p-4 sm:p-6 [overflow-wrap:anywhere]"
      style={{ background: 'var(--color-surface-container-lowest)', borderColor: 'var(--color-outline-variant)' }}>
      <div className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1.5 sm:gap-x-5">
        <div className="sm:row-span-2"><MatchGauge overall={result.overall} grade={single ? '' : result.grade} /></div>
        <div className="min-w-0 space-y-1.5 sm:self-end">
          <h2 className="text-sm font-semibold">{single ? '岗位只标注了 1 项技能' : '与岗位要求的匹配度'}</h2>
          <p className="text-xs leading-relaxed" style={{ color: 'var(--color-on-surface-variant)' }}>
            {source && <>依据{scope}{' · '}</>}{single ? '投递前请核对职责和其他技能要求。' : '满分 100 分，仅供选岗参考。'}
          </p>
        </div>
        <p className="col-span-2 sm:col-span-1 sm:self-start text-sm leading-relaxed">{result.summary}
          {onReview && <button type="button" onClick={onReview} disabled={reviewingDisabled}
            className="ml-1 min-h-8 font-medium underline underline-offset-4 disabled:opacity-60" style={{color:'var(--color-primary)'}}>查看岗位要求</button>}
        </p>
      </div>
      {(missing.length > 0 || absent.length > 0) && (
        <p className="mt-3 text-xs leading-relaxed" style={{ color: 'var(--color-on-surface-variant)' }}>
          {missing.length > 0 && <>资料中缺少可比较的{labels(missing)}信息。</>}
          {absent.length > 0 && <>岗位未提供可比较的{labels(absent)}信息。</>}
          这些项按默认分计入。
        </p>
      )}
      <details className="mt-2 border-t text-sm" style={{ borderColor: 'var(--color-outline-variant)' }}>
        <summary className="cursor-pointer pt-3 pb-1 font-medium" style={{ color: 'var(--color-primary)' }}>查看各项得分与计算依据</summary>
        <div className="grid sm:grid-cols-[1fr_40%] md:grid-cols-[1fr_17rem] gap-4 mt-1 mb-4">
          <DimensionBars dims={result.dims} dimensions={result.dimension_formula} />
          <MatchRadar dims={result.dims} />
        </div>
        <p className="text-xs pb-1" style={{ color: 'var(--color-on-surface-variant)' }}
          title={result.score_version}>单项得分乘以权重，再相加取整。</p>
      </details>
    </section>
  )
}
