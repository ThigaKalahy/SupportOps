import { compareWatchUrgency, WATCH_HEATS, type WatchHeat, type WatchUrgency } from "./watch.ts"

/**
 * C26 — matriz GUT nas observações (decisão do usuário em 25/11/2026): Gravidade, Urgência e
 * Tendência, de 1 a 5 cada; a nota é G×U×T (1 a 125). Ordena as observações DENTRO de cada
 * grau — o grau (fogo) continua sendo a decisão do gestor; o GUT só ordena e, quando
 * discorda do grau, SUGERE outro (nunca muda sozinho). Regras puras, sem banco.
 */

export const GUT_DIMENSIONS = ["gravity", "urgency", "trend"] as const
export type GutDimension = (typeof GUT_DIMENSIONS)[number]
export const GUT_VALUES = [1, 2, 3, 4, 5] as const

export interface Gut {
  gravity: number
  urgency: number
  trend: number
}

/** A partir das colunas do banco; null se faltar qualquer uma (o CHECK exige as três ou nenhuma). */
export function gutOf(item: { gutGravity: number | null; gutUrgency: number | null; gutTrend: number | null }): Gut | null {
  if (item.gutGravity === null || item.gutUrgency === null || item.gutTrend === null) return null
  return { gravity: item.gutGravity, urgency: item.gutUrgency, trend: item.gutTrend }
}

export function gutScore(gut: Gut | null): number | null {
  return gut ? gut.gravity * gut.urgency * gut.trend : null
}

/** Grau que o GUT indicaria: 64+ (4×4×4) alto; 27+ (3×3×3) médio; abaixo, baixo. */
export const GUT_HEAT_THRESHOLDS = { high: 64, medium: 27 } as const

export function gutHeat(score: number): WatchHeat {
  return score >= GUT_HEAT_THRESHOLDS.high ? "HIGH" : score >= GUT_HEAT_THRESHOLDS.medium ? "MEDIUM" : "LOW"
}

/** O grau sugerido pelo GUT quando ele discorda do grau atual; null quando concorda ou não há GUT. */
export function gutSuggestion(heat: WatchHeat, score: number | null): WatchHeat | null {
  if (score === null) return null
  const suggested = gutHeat(score)
  return suggested === heat ? null : suggested
}

/** Ordem dentro do grau: maior GUT primeiro; sem GUT depois; empate decide `tie` (a urgência). */
export function compareByGut<T extends { gutScore: number | null }>(tie: (a: T, b: T) => number) {
  return (a: T, b: T): number => (b.gutScore ?? -1) - (a.gutScore ?? -1) || tie(a, b)
}

/**
 * Ordem das observações ATIVAS: por grau (alto, médio, baixo) e, dentro do grau, pelo GUT
 * (maior primeiro; sem GUT depois); empate pela urgência (C22). Numera a posição em cada grau.
 */
export function rankActive<T extends { heat: WatchHeat; lastReviewedAt: Date; urgency: WatchUrgency; gutScore: number | null; rank: number | null }>(rows: T[]): T[] {
  const byGut = compareByGut<T>((a, b) => compareWatchUrgency(a, b))
  const sorted = [...rows].sort((a, b) => WATCH_HEATS.indexOf(a.heat) - WATCH_HEATS.indexOf(b.heat) || byGut(a, b))
  const position: Partial<Record<WatchHeat, number>> = {}
  return sorted.map((r) => ({ ...r, rank: (position[r.heat] = (position[r.heat] ?? 0) + 1) }))
}
