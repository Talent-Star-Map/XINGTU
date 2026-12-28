interface Props {
  value: number
  suffix?: string
  decimals?: number
}

export default function StatsCounter({ value, suffix = '', decimals = 0 }: Props) {
  const display = value.toFixed(decimals) + suffix
  return <span key={display} className="xt-stat tabular-nums">{display}</span>
}
