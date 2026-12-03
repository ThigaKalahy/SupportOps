import { lockCutoff } from "../lib/daily-lock.ts"
import { formatDate, parseDisplayDate, todayBusinessDate } from "../lib/dates.ts"
import { labels } from "../lib/labels.ts"
import { fieldErrorsOf } from "../lib/validators/fields.ts"
import { selfReportSchema } from "../lib/validators/member-portal.ts"

import { createAgreementRecord, completeAgreementRecord } from "./agreements.ts"
import { auditOf, writeAudit } from "./audit.ts"
import { db } from "./db.ts"
import { countsOf, dueLabelOf, toneOf, type ExtensionAgreement, type ExtensionAgreementInput, type ExtensionReportInput, type ExtensionState } from "./extension-types.ts"
import { getMyAgreements } from "./queries/agreements.ts"
import { findWatchForWrite } from "./queries/watch.ts"
import { MODULES } from "../lib/modules.ts"

import { canWrite, hasModule, teamScope, type TeamContext } from "./scope.ts"

/**
 * C30 — a extensão do Chrome, do lado do GESTOR: os combinados dele no time ativo, os mesmos do
 * bloco "Seus combinados" da home (o lugar de gestor ou, se ele também é pessoa do time, os
 * dele — C25/C27). Só o combinado que está com ele — nunca o do time, mesmo que o nível permitisse.
 *
 * - Feito: conclui na hora (como o "Concluir" da home) e oferece o próximo passo.
 * - Parcial / Não feito (e Não necessário, C32, com o módulo): relato pendente (`AgreementSelfReport`) que a próxima daily captura e
 *   já traz preenchido na revisão, como o do time. O prazo não muda aqui (D12): só sugerido.
 */

type Tx = Parameters<Parameters<typeof db.$transaction>[0]>[0]

/** Teto da lista: a extensão mostra todos os abertos dele, não só os 8 da home. */
const EXTENSION_LIMIT = 200
const OPEN = ["OPEN", "IN_PROGRESS"] as const

class LockedError extends Error {}

/** Daily do time aberta há menos de 4 horas (D41): o relato fica para depois dela. */
async function dailyLocked(ctx: TeamContext, client: Pick<typeof db, "daily"> = db): Promise<boolean> {
  const draft = await client.daily.findFirst({ where: { ...teamScope(ctx), status: "DRAFT", openedAt: { gte: lockCutoff() } }, select: { id: true } })
  return draft !== null
}

export async function managerExtensionState(ctx: TeamContext): Promise<ExtensionState> {
  const today = todayBusinessDate()
  const [mine, team, locked, reasons] = await Promise.all([
    getMyAgreements(ctx, today, EXTENSION_LIMIT),
    db.team.findUnique({ where: { id: ctx.teamId }, select: { name: true } }),
    dailyLocked(ctx),
    db.blockerReason.findMany({ where: { ...teamScope(ctx), isActive: true }, orderBy: { order: "asc" }, select: { id: true, label: true } }),
  ])
  const reports = mine
    ? await db.agreementSelfReport.findMany({
        where: { ...teamScope(ctx), memberId: mine.memberId, dailyId: null, agreementId: { in: mine.rows.map((a) => a.id) } },
        select: { agreementId: true, outcome: true, blockerText: true },
      })
    : []
  const reportOf = new Map(reports.map((r) => [r.agreementId, r]))
  const agreements: ExtensionAgreement[] = (mine?.rows ?? []).map((a) => ({
    id: a.id,
    title: a.title,
    central: a.central,
    due: formatDate(a.dueDate, "business"),
    dueLabel: dueLabelOf(a.deadline, formatDate(a.dueDate, "business")),
    tone: toneOf(a.deadline),
    overdue: (a.deadline.daysUntilDue ?? 1) < 0,
    today: a.deadline.daysUntilDue === 0,
    reported: reportOf.get(a.id)?.outcome ?? null,
    blocker: reportOf.get(a.id)?.blockerText ?? null,
  }))
  return {
    surface: "manager",
    team: team?.name ?? "",
    person: null,
    locked,
    // Sem lugar para receber combinado (leitor, ou gestor ainda sem lugar): só lê.
    canWrite: canWrite(ctx) && mine !== null,
    agreements,
    counts: countsOf(agreements),
    home: "/",
    reasons,
    notNeeded: hasModule(ctx, MODULES.AGREEMENT_NOT_NEEDED),
  }
}

/** O combinado dele (lugar de gestor ou a própria pessoa), nos estados pedidos; null se não é. */
async function ownAgreement(ctx: TeamContext, agreementId: string, statuses: readonly ("OPEN" | "IN_PROGRESS" | "DONE")[]) {
  const mine = await getMyAgreements(ctx, todayBusinessDate(), 1)
  if (!mine) return null
  return db.agreement.findFirst({
    where: { ...teamScope(ctx), id: agreementId, memberId: mine.memberId, deletedAt: null, status: { in: [...statuses] } },
    select: { id: true, memberId: true, centralId: true, priority: true, watchItemId: true },
  })
}

/** Tira o relato pendente dele naquele combinado (concluído ou desfeito), com auditoria. */
async function dropPendingReport(ctx: TeamContext, agreementId: string, memberId: string, tx: Tx): Promise<boolean> {
  const report = await tx.agreementSelfReport.findFirst({ where: { ...teamScope(ctx), agreementId, memberId, dailyId: null }, select: { id: true, outcome: true } })
  if (!report) return false
  await tx.agreementSelfReport.delete({ where: { id: report.id, teamId: ctx.teamId } })
  await writeAudit({ action: "agreement.selfReport.delete", entity: "AgreementSelfReport", entityId: report.id, before: { agreementId, outcome: report.outcome } }, auditOf(ctx, tx))
  return true
}

/** Feito = concluir: só o combinado em aberto que está com ele. O relato pendente dele sai junto. */
export async function managerCompleteOwn(ctx: TeamContext, agreementId: string) {
  const mine = await getMyAgreements(ctx, todayBusinessDate(), EXTENSION_LIMIT)
  if (!mine?.rows.some((a) => a.id === agreementId)) {
    // Fora da lista (de outra pessoa, encerrado ou além do teto): confere direto, sem abrir exceção.
    const own = mine
      ? await db.agreement.findFirst({ where: { ...teamScope(ctx), id: agreementId, memberId: mine.memberId, status: { in: [...OPEN] } }, select: { id: true } })
      : null
    if (!own) return { ok: false as const, error: labels.extension.notYours }
  }
  const result = await completeAgreementRecord(ctx, { id: agreementId, outcome: "" })
  if (result.ok && mine) await db.$transaction((tx) => dropPendingReport(ctx, agreementId, mine.memberId, tx))
  return result
}

/** Parcial / Não feito: relato pendente dele, que a próxima daily captura (fora do horário da daily). */
export async function managerReportOwn(ctx: TeamContext, agreementId: string, input: ExtensionReportInput) {
  if (!canWrite(ctx)) return { ok: false as const, error: labels.extension.refused }
  const parsed = selfReportSchema.safeParse({ agreementId, ...input })
  if (!parsed.success) return { ok: false as const, error: labels.validation.generic, fieldErrors: fieldErrorsOf(parsed.error) }
  const data = parsed.data
  // O Feito do gestor conclui (outra porta); aqui só o que a daily vai revisar.
  if (data.outcome === "DONE") return { ok: false as const, error: labels.extension.refused }
  // C32: "Não necessário" só com o módulo; leva só o porquê (sem motivo nem prazo).
  const notNeeded = data.outcome === "NOT_NEEDED"
  if (notNeeded && !hasModule(ctx, MODULES.AGREEMENT_NOT_NEEDED)) return { ok: false as const, error: labels.memberPortal.validation.notNeededOff }
  const agreement = await ownAgreement(ctx, agreementId, OPEN)
  if (!agreement) return { ok: false as const, error: labels.extension.notYours }
  const reasonId = notNeeded ? null : data.blockerReasonId || null
  if (reasonId && !(await db.blockerReason.findFirst({ where: { ...teamScope(ctx), id: reasonId, isActive: true }, select: { id: true } }))) {
    return { ok: false as const, error: labels.validation.generic }
  }
  const values = {
    outcome: data.outcome,
    blockerText: data.blockerText,
    blockerReasonId: reasonId,
    suggestedDueDate: !notNeeded && data.suggestedDueDate ? parseDisplayDate(data.suggestedDueDate) : null,
  }
  try {
    return await db.$transaction(async (tx) => {
      if (await dailyLocked(ctx, tx)) throw new LockedError()
      const scope = { ...teamScope(ctx), memberId: agreement.memberId, agreementId: agreement.id }
      const before = await tx.agreementSelfReport.findFirst({ where: { ...scope, dailyId: null }, select: { id: true, outcome: true, blockerText: true } })
      const saved = before
        ? await tx.agreementSelfReport.update({ where: { id: before.id, teamId: ctx.teamId }, data: values, select: { id: true } })
        : await tx.agreementSelfReport.create({ data: { ...scope, ...values }, select: { id: true } })
      await writeAudit(
        {
          action: before ? "agreement.selfReport.update" : "agreement.selfReport.create",
          entity: "AgreementSelfReport",
          entityId: saved.id,
          before: before ? { outcome: before.outcome, blockerText: before.blockerText } : null,
          after: { agreementId: agreement.id, ...values, suggestedDueDate: values.suggestedDueDate?.toISOString() ?? null },
        },
        auditOf(ctx, tx),
      )
      return { ok: true as const }
    })
  } catch (error) {
    if (error instanceof LockedError) return { ok: false as const, error: labels.memberPortal.locked.refused }
    throw error
  }
}

/** Desfaz o relato Parcial / Não feito dele, antes de a daily capturar. */
export async function managerUndoReport(ctx: TeamContext, agreementId: string) {
  if (!canWrite(ctx)) return { ok: false as const, error: labels.extension.refused }
  const agreement = await ownAgreement(ctx, agreementId, OPEN)
  if (!agreement) return { ok: false as const, error: labels.extension.notYours }
  const removed = await db.$transaction((tx) => dropPendingReport(ctx, agreement.id, agreement.memberId, tx))
  return removed ? { ok: true as const } : { ok: false as const, error: labels.memberPortal.validation.notFound }
}

/**
 * Próximo passo depois do Feito: combinado novo dele, herdando do concluído (ou ainda aberto) o
 * cliente, a prioridade e a observação ligada — se ela continua ativa.
 */
export async function managerNextStep(ctx: TeamContext, agreementId: string, input: ExtensionAgreementInput) {
  const origin = await ownAgreement(ctx, agreementId, [...OPEN, "DONE"])
  if (!origin) return { ok: false as const, error: labels.extension.notYours }
  // Pela query da observação (escopo e visibilidade — leitura sensível só em src/server/queries).
  const found = origin.watchItemId ? await findWatchForWrite(ctx, origin.watchItemId) : null
  const watch = found?.status === "ACTIVE" ? found : null
  return createAgreementRecord(ctx, {
    memberId: origin.memberId,
    title: input.title,
    dueDate: dueOrToday(input.dueDate),
    description: "",
    priority: origin.priority,
    origin: "MANAGER",
    centralId: origin.centralId ?? "",
    watchItemId: watch?.id ?? "",
  })
}

function dueOrToday(value: unknown): unknown {
  return typeof value === "string" && value.trim() ? value.trim() : formatDate(todayBusinessDate(), "business")
}

/** Criar: combinado dele (lugar de gestor ou a própria pessoa), prazo informado ou hoje. */
export async function managerCreateOwn(ctx: TeamContext, input: ExtensionAgreementInput) {
  const mine = await getMyAgreements(ctx, todayBusinessDate(), 1)
  if (!mine) return { ok: false as const, error: labels.extension.noSeat }
  return createAgreementRecord(ctx, { memberId: mine.memberId, title: input.title, dueDate: dueOrToday(input.dueDate), description: "", priority: "NORMAL", origin: "MANAGER", centralId: "", watchItemId: "" })
}
