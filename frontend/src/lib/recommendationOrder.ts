import type { Recommendation } from '../components/match/JobSelector'

/** Reserve a visible slot for the search hit, even on long skill lists. */
export function visibleJobSkills(labels: string[], hit?: string): string[] {
  return hit && labels.includes(hit)
    ? [hit, ...labels.filter(label => label !== hit).slice(0, 5)]
    : labels.slice(0, 6)
}

/** Keep the leader. For an all-single-label opening, show one comparable
 * multi-skill option next to it. Never change the scores or salary sort. */
export function recommendationOrder(rows: Recommendation[]): Recommendation[] {
  if (rows.length <= 3 || rows.slice(0, 3).some(row => row.job_skill_count !== 1)) return rows
  const position = rows.findIndex((row, i) => i > 2 && row.matched_count >= 2 &&
    row.job_skill_count >= row.matched_count && Math.abs(rows[1].overall - row.overall) <= 10)
  if (position === -1) return rows
  return [rows[0], rows[position], ...rows.slice(1, position), ...rows.slice(position + 1)]
}
