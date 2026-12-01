import { fill, labels } from "../lib/labels.ts"
import type { DeadlineSeverity } from "../lib/severity.ts"

/**
 * C30 — o que a extensão do Chrome recebe. Um formato só para os dois lados (colaborador e
 * gestor), montado em src/server/extension-member.ts e src/server/extension-manager.ts.
 * Só o que a lista mostra: título, cliente, prazo e, do lado do colaborador, o relato.
 */

export type ExtensionTone = "neutral" | "attention" | "attention-strong" | "overdue"

export interface ExtensionAgreement {
  id: string
  title: string
  central: string | null
  /** DD/MM/AAAA. */
  due: string
  dueLabel: string
  tone: ExtensionTone
  /** Vencido (prazo antes de hoje). */
  overdue: boolean
  /** Vence hoje. */
  today: boolean
  /** Colaborador: o relato ainda não capturado por uma daily. Gestor: sempre null. */
  reported: "DONE" | "PARTIAL" | "NOT_DONE" | null
}

export interface ExtensionState {
  surface: "member" | "manager"
  team: string
  person: string | null
  /** Daily acontecendo agora: o colaborador não grava (D43). */
  locked: boolean
  canWrite: boolean
  agreements: ExtensionAgreement[]
  /** O número do ícone: vencidos + vencem hoje, fora os já relatados como feitos. */
  counts: { overdue: number; today: number }
  /** Onde abrir no site. */
  home: "/me" | "/"
}

export function toneOf(deadline: DeadlineSeverity): ExtensionTone {
  if (deadline.severity === "overdue") return "overdue"
  if (deadline.severity === "attention") return deadline.strong ? "attention-strong" : "attention"
  return "neutral"
}

export function countsOf(agreements: ExtensionAgreement[]): ExtensionState["counts"] {
  const pending = agreements.filter((a) => a.reported !== "DONE")
  return { overdue: pending.filter((a) => a.overdue).length, today: pending.filter((a) => a.today).length }
}

/** Rótulo do prazo: em dia mostra a data ("Prazo 05/12/2026"); perto ou vencido, a frase da escala. */
export function dueLabelOf(deadline: DeadlineSeverity, due: string): string {
  return deadline.stage === "on-track" ? fill(labels.extension.dueOn, { date: due }) : deadline.label
}
