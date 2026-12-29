const circumference = 2 * Math.PI * 49

export default function MatchGauge({ overall, grade }: { overall: number; grade: string }) {
  const score = Math.round(overall)
  return (
    <div className="relative grid place-items-center h-24 w-24 shrink-0 sm:h-28 sm:w-28">
      <svg viewBox="0 0 112 112" aria-hidden="true" className="h-full w-full -rotate-90" fill="none" strokeWidth={8}>
        <circle cx="56" cy="56" r="49" stroke="var(--color-surface-container-high)" />
        <circle cx="56" cy="56" r="49" stroke="var(--color-primary)" strokeLinecap={score ? 'round' : 'butt'}
          strokeDasharray={circumference} strokeDashoffset={circumference * (1 - score / 100)}
          style={{ transition: 'stroke-dashoffset var(--xt-enter) var(--xt-ease)' }} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center" aria-live="polite" aria-atomic="true">
        <span className="sr-only">匹配分</span>
        <span key={score} className="xt-stat text-2xl font-bold tabular-nums sm:text-3xl">{score}</span>
        <span className="text-xs" style={{ color: 'var(--color-on-surface-variant)' }}>{grade ? `${grade} 级` : '参考分'}</span>
      </div>
    </div>
  )
}
