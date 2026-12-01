import { formatDate, todayBusinessDate } from "../lib/dates.ts"
import { labels } from "../lib/labels.ts"

import { createAgreementRecord, completeAgreementRecord } from "./agreements.ts"
import { db } from "./db.ts"
import { countsOf, dueLabelOf, toneOf, type ExtensionAgreement, type ExtensionState } from "./extension-types.ts"
import { getMyAgreements } from "./queries/agreements.ts"
import { canWrite, teamScope, type TeamContext } from "./scope.ts"

/**
 * C30 — a extensão do Chrome, do lado do GESTOR: os combinados dele no time ativo, os mesmos do
 * bloco "Seus combinados" da home (o lugar de gestor ou, se ele também é pessoa do time, os
 * dele — C25/C27). Concluir e criar pelos núcleos das telas; só o combinado que está com ele
 * — nunca o do time, mesmo que o nível permitisse.
 */

/** Teto da lista: a extensão mostra todos os abertos dele, não só os 8 da home. */
const EXTENSION_LIMIT = 200

export async function managerExtensionState(ctx: TeamContext): Promise<ExtensionState> {
  const today = todayBusinessDate()
  const [mine, team] = await Promise.all([
    getMyAgreements(ctx, today, EXTENSION_LIMIT),
    db.team.findUnique({ where: { id: ctx.teamId }, select: { name: true } }),
  ])
  const agreements: ExtensionAgreement[] = (mine?.rows ?? []).map((a) => ({
    id: a.id,
    title: a.title,
    central: a.central,
    due: formatDate(a.dueDate, "business"),
    dueLabel: dueLabelOf(a.deadline, formatDate(a.dueDate, "business")),
    tone: toneOf(a.deadline),
    overdue: (a.deadline.daysUntilDue ?? 1) < 0,
    today: a.deadline.daysUntilDue === 0,
    reported: null,
  }))
  return {
    surface: "manager",
    team: team?.name ?? "",
    person: null,
    locked: false,
    // Sem lugar para receber combinado (leitor, ou gestor ainda sem lugar): só lê.
    canWrite: canWrite(ctx) && mine !== null,
    agreements,
    counts: countsOf(agreements),
    home: "/",
  }
}

/** Concluir: só o combinado em aberto que está com ele. */
export async function managerCompleteOwn(ctx: TeamContext, agreementId: string) {
  const mine = await getMyAgreements(ctx, todayBusinessDate(), EXTENSION_LIMIT)
  if (!mine?.rows.some((a) => a.id === agreementId)) {
    // Fora da lista (de outra pessoa, encerrado ou além do teto): confere direto, sem abrir exceção.
    const own = mine
      ? await db.agreement.findFirst({ where: { ...teamScope(ctx), id: agreementId, memberId: mine.memberId, status: { in: ["OPEN", "IN_PROGRESS"] } }, select: { id: true } })
      : null
    if (!own) return { ok: false as const, error: labels.extension.notYours }
  }
  return completeAgreementRecord(ctx, { id: agreementId, outcome: "" })
}

/** Criar: combinado dele (lugar de gestor ou a própria pessoa), prazo informado ou hoje. */
export async function managerCreateOwn(ctx: TeamContext, input: { title: unknown; dueDate: unknown }) {
  const mine = await getMyAgreements(ctx, todayBusinessDate(), 1)
  if (!mine) return { ok: false as const, error: labels.extension.noSeat }
  const dueDate = typeof input.dueDate === "string" && input.dueDate.trim() ? input.dueDate.trim() : formatDate(todayBusinessDate(), "business")
  return createAgreementRecord(ctx, { memberId: mine.memberId, title: input.title, dueDate, description: "", priority: "NORMAL", origin: "MANAGER", centralId: "", watchItemId: "" })
}
