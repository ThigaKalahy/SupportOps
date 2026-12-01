import { formatDate } from "../lib/dates.ts"

import { db } from "./db.ts"
import { countsOf, dueLabelOf, toneOf, type ExtensionAgreement, type ExtensionState } from "./extension-types.ts"
import { createOwnAgreement } from "./member-agreements.ts"
import { deleteSelfReportCore, upsertSelfReportCore } from "./member-portal.ts"
import { getDailyLock, type MemberContext } from "./member-scope.ts"
import { getMyOpenAgreements } from "./queries/member-portal.ts"

/**
 * C30 — a extensão do Chrome, do lado do COLABORADOR. Só o que o portal já faz, pelos mesmos
 * núcleos do portal (D38): os próprios combinados em aberto, relatar "Feito" (e desfazer) e
 * criar combinado. Nada das telas do gestor é importado aqui — o teste estrutural garante.
 * O travamento da daily é conferido pelos núcleos, dentro da transação (D43).
 */

export async function memberExtensionState(ctx: MemberContext): Promise<ExtensionState> {
  const [rows, lock, team] = await Promise.all([
    getMyOpenAgreements(ctx),
    getDailyLock(ctx.teamId),
    db.team.findUnique({ where: { id: ctx.teamId }, select: { name: true } }),
  ])
  const agreements: ExtensionAgreement[] = rows.map((a) => ({
    id: a.id,
    title: a.title,
    central: a.central?.name ?? null,
    due: formatDate(a.dueDate, "business"),
    dueLabel: dueLabelOf(a.deadline, formatDate(a.dueDate, "business")),
    tone: toneOf(a.deadline),
    overdue: (a.deadline.daysUntilDue ?? 1) < 0,
    today: a.deadline.daysUntilDue === 0,
    reported: a.pendingReport?.outcome ?? null,
  }))
  return {
    surface: "member",
    team: team?.name ?? "",
    person: ctx.preferredName,
    locked: lock.locked,
    canWrite: true,
    agreements,
    counts: countsOf(agreements),
    home: "/me",
  }
}

/** "Feito" pela extensão = o relato do portal (a daily confirma). */
export function memberReportDone(ctx: MemberContext, agreementId: string) {
  return upsertSelfReportCore(ctx, { agreementId, outcome: "DONE" })
}

export function memberUndoReport(ctx: MemberContext, agreementId: string) {
  return deleteSelfReportCore(ctx, agreementId)
}

export function memberCreateAgreement(ctx: MemberContext, input: { title: unknown; dueDate: unknown }) {
  return createOwnAgreement(ctx, { title: input.title, dueDate: input.dueDate, centralId: "" })
}

