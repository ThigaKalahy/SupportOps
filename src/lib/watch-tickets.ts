import { extractTicketRef, isHttpUrl, type TicketPattern } from "./priority-validation.ts"

/**
 * C27 — chamado do Desk numa observação: a pessoa cola o link ou digita o número.
 *
 * - Link: o número sai pelos padrões de URL do time (Configurações › Padrões de URL), os mesmos
 *   da validação de prioridade; sem padrão que reconheça, o último grupo de 3+ dígitos do link
 *   (o número aparece na tela, para conferir). O link fica guardado para abrir o chamado.
 * - Texto: o próprio número (sem "#"), só letras, números, ponto, hífen e barra.
 * Nada reconhecível: null (a tela pede o número).
 */
export function parseTicketInput(value: string, patterns: TicketPattern[]): { ref: string; url: string | null } | null {
  const text = value.trim()
  if (!text) return null
  if (isHttpUrl(text)) {
    const ref = extractTicketRef(text, patterns)?.ref ?? lastDigits(text)
    return ref ? { ref: ref.slice(0, 40), url: text } : null
  }
  const ref = text.replace(/^#/, "").trim()
  return /^[\p{L}\p{N}][\p{L}\p{N}./-]{0,39}$/u.test(ref) ? { ref, url: null } : null
}

function lastDigits(url: string): string | null {
  const path = url.replace(/^https?:\/\/[^/]+/i, "")
  const groups = path.match(/\d{3,}/g)
  return groups?.at(-1) ?? null
}
