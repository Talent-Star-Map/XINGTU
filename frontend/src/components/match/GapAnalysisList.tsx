import SkillGapCards, { type ComparedSkills } from './SkillGapCards'

interface Props {
  result: {
    skills: ComparedSkills
    recommendations?: string[]
  }
}

export default function GapAnalysisList({ result }: Props) {
  return (
    <>
      <SkillGapCards {...result.skills} />
      {!!result.recommendations?.length && (
        <details className="rounded-xl border px-4 sm:px-6 text-sm [overflow-wrap:anywhere]"
          style={{ borderColor: 'var(--color-outline-variant)', background: 'var(--color-surface-container-lowest)' }}>
          <summary className="py-3 cursor-pointer font-semibold">补充经历的建议</summary>
          <ol className="list-decimal pl-5 pb-4 space-y-2 leading-relaxed" style={{ color: 'var(--color-on-surface-variant)' }}>
            {result.recommendations.map((rec, i) => <li key={i}>{rec}</li>)}
          </ol>
        </details>
      )}
    </>
  )
}
