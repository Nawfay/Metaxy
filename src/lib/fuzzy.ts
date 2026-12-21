/**
 * Scores `path` against `query` as a subsequence match. Higher is better;
 * null means no match. Favors matches in the file name, consecutive runs,
 * and matches right after a separator.
 */
export function fuzzyScore(query: string, path: string): { score: number; hits: number[] } | null {
  if (!query) return { score: 0, hits: [] }
  const q = query.toLowerCase().replace(/\s+/g, "")
  const p = path.toLowerCase()
  const nameStart = p.lastIndexOf("/") + 1
  const hits: number[] = []
  let score = 0
  let qi = 0
  let prev = -2
  for (let i = 0; i < p.length && qi < q.length; i++) {
    if (p[i] !== q[qi]) continue
    let s = 1
    if (i === prev + 1) s += 4
    const before = p[i - 1]
    if (i === 0 || before === "/" || before === "-" || before === "_" || before === "." || before === " ") s += 3
    if (i >= nameStart) s += 2
    score += s
    hits.push(i)
    prev = i
    qi++
  }
  if (qi < q.length) return null
  score -= p.length * 0.02
  if (p.slice(nameStart).startsWith(q)) score += 10
  return { score, hits }
}

export function fuzzyFilter(query: string, items: string[], limit = 60) {
  const scored: { item: string; score: number; hits: number[] }[] = []
  for (const item of items) {
    const r = fuzzyScore(query, item)
    if (r) scored.push({ item, ...r })
  }
  scored.sort((a, b) => b.score - a.score || a.item.length - b.item.length)
  return scored.slice(0, limit)
}
