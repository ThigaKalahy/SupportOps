import type { AgreementOrigin, AgreementPriority, AgreementStatus, WatchHeat } from "@prisma/client"

import { parseDisplayDate } from "../lib/dates.ts"
import { fill, labels } from "../lib/labels.ts"
import { withManagerSeats } from "../lib/manager-seats.ts"
import { MODULES } from "../lib/modules.ts"
import { fieldErrorsOf, textOrNull, type ActionResult } from "../lib/validators/fields.ts"
import { dailySchema, draftRefSchema, editDailySchema, openDailySchema, type DailyInput } from "../lib/validators/daily.ts"

import { auditOf, writeAudit } from "./audit.ts"
import { linkPendingWatchItems, recordWatchReview } from "./watch.ts"
import { db } from "./db.ts"
import { teamFor } from "./queries/dailies.ts"
import { findActiveWatchForLink, findWatchForWrite } from "./queries/watch.ts"
import {
  moveAgreementDoneEvents,
  moveAgreementEvents,
  recordTimelineEvents,
  removeTimelineEvents,
  replaceTimelineEvents,
  syncTimelineContent,
  timelineEventFor,
  type TimelineEventInput,
} from "./timeline.ts"
import { hasModule, requireManager, teamScope, type TeamContext } from "./scope.ts"

type Tx = Parameters<Parameters<typeof db.$transaction>[0]>[0]

/**
 * Registro de daily (núcleo da Server Action de src/actions/dailies.ts). Tudo
 * numa ÚNICA transação: Daily, DailyParticipants, AgreementCheckins,
 * atualizações de Agreement, Agreements novos, linhas da timeline e AuditLog.
 *
 * Desfechos (D11, D12, D17):
 * - Feito: status DONE, completedAt = data da daily, checkin DONE, linha AGREEMENT_DONE.
 * - Parcial/Não feito + reagendar: estende o dueDate do MESMO combinado e grava
 *   o novo prazo no checkin. Não muda status nem cria registro; originalDueDate
 *   intocado (o banco recusa alterá-lo).
 * - Parcial/Não feito + substituir: o antigo vai para CANCELLED e o novo nasce
 *   com replacesAgreementId apontando para ele.
 * - Não necessário (C32, módulo AGREEMENT_NOT_NEEDED): vai para CANCELLED com o porquê em
 *   `outcome`; o checkin NOT_NEEDED guarda o porquê em `blockerText` e é o que tira o
 *   combinado do cumprimento (derivado em query).
 *
 * Timeline: uma linha DAILY por pessoa com nota, bloqueio ou combinado revisado.
 * Presença sem nota e sem combinado não gera linha.
 */

export type DailyResult = { ok: true; id: string } | Extract<ActionResult, { ok: false }>

type Outcome = "DONE" | "PARTIAL" | "NOT_DONE" | "NOT_NEEDED"

function date(value: string): Date {
  const parsed = parseDisplayDate(value)
  if (!parsed) throw new Error(`Data inválida após validação: ${value}`)
  return parsed
}

type ReviewInput = DailyInput["reviews"][number]
type RowInput = DailyInput["newAgreements"][number]
type ReviewAgreement = {
  id: string
  memberId: string
  title: string
  description: string | null
  origin: AgreementOrigin
  priority: AgreementPriority
  status: AgreementStatus
  dueDate: Date
  createdAt: Date
  centralId: string | null
  watchItemId: string | null
}
type CaseWatch = Map<string, { id: string; heat: WatchHeat; lastReviewedAt: Date }>
type TransferInput = { agreementId: string; memberId: string; reason: string }
/** C24: nome de quem passa e de quem recebe, para as linhas da timeline. */
type People = Map<string, string>
type Fail = Extract<ActionResult, { ok: false }>

/**
 * Confere tudo o que o formulário referencia (pessoas, combinados a revisar, motivos,
 * centrais) no time e lê, antes da transação, a observação de cada "próximo passo".
 */
async function prepare(
  ctx: TeamContext,
  reviews: ReviewInput[],
  memberIds: Set<string>,
  rows: { centralId: string }[],
  /** C20: daily do scrum master — não lê observação nem grava revisão nela (D40, D46). */
  conductor = false,
  /** C24: combinados passados para outra pessoa nesta daily. */
  transfers: TransferInput[] = [],
): Promise<Fail | { byId: Map<string, ReviewAgreement>; caseWatch: CaseWatch; people: People }> {
  // C32: "Não necessário" só com o módulo ligado no time.
  if (reviews.some((r) => r.outcome === "NOT_NEEDED") && !hasModule(ctx, MODULES.AGREEMENT_NOT_NEEDED)) {
    return { ok: false, error: labels.dailies.validation.notNeededOff }
  }
  const reviewIds = reviews.map((r) => r.agreementId)
  const transferIds = transfers.map((t) => t.agreementId)
  const reasonIds = [...new Set(reviews.map((r) => r.blockerReasonId).filter(Boolean))]
  const [members, agreements, reasons] = await Promise.all([
    db.teamMember.findMany({ where: { ...teamScope(ctx), ...withManagerSeats, id: { in: [...memberIds] } }, select: { id: true } }),
    db.agreement.findMany({
      where: { ...teamScope(ctx), id: { in: [...new Set([...reviewIds, ...transferIds])] } },
      select: {
        id: true,
        memberId: true,
        title: true,
        description: true,
        origin: true,
        priority: true,
        status: true,
        dueDate: true,
        createdAt: true,
        centralId: true,
        watchItemId: true,
      },
    }),
    db.blockerReason.count({ where: { ...teamScope(ctx), id: { in: reasonIds } } }),
  ])
  // Central de cada combinado (P19): opcional, mas se vier precisa ser ativa, do time e com o módulo ligado.
  const centralIds = [...new Set(rows.map((a) => a.centralId).filter(Boolean))]
  if (centralIds.length && !hasModule(ctx, MODULES.CENTRALS)) return { ok: false, error: labels.validation.generic }
  const validCentrals = centralIds.length
    ? await db.central.count({ where: { ...teamScope(ctx), id: { in: centralIds }, isActive: true, deletedAt: null } })
    : 0
  if (validCentrals !== centralIds.length) return { ok: false, error: labels.validation.generic }
  if (members.length !== memberIds.size || reasons !== reasonIds.length || new Set(reviewIds).size !== reviewIds.length) {
    return { ok: false, error: labels.validation.generic }
  }
  const byId = new Map(agreements.map((a) => [a.id, a]))
  if (reviewIds.some((id) => byId.get(id)?.status !== "OPEN" && byId.get(id)?.status !== "IN_PROGRESS")) {
    return { ok: false, error: labels.dailies.validation.agreementClosed }
  }
  // C24: troca só de combinado aberto, para outra pessoa do time que não esteja desligada.
  const people: People = new Map()
  if (transfers.length) {
    if (transferIds.some((id) => byId.get(id)?.status !== "OPEN" && byId.get(id)?.status !== "IN_PROGRESS")) {
      return { ok: false, error: labels.dailies.validation.agreementClosed }
    }
    const involved = [...new Set(transfers.flatMap((t) => [t.memberId, byId.get(t.agreementId)!.memberId]))]
    const found = await db.teamMember.findMany({ where: { ...teamScope(ctx), ...withManagerSeats, id: { in: involved } }, select: { id: true, preferredName: true, status: true } })
    for (const m of found) people.set(m.id, m.preferredName)
    const T = labels.agreements.transferErrors
    for (const t of transfers) {
      const target = found.find((m) => m.id === t.memberId)
      if (t.memberId === byId.get(t.agreementId)!.memberId) return { ok: false, error: T.sameMember }
      if (!target || target.status === "INACTIVE") return { ok: false, error: T.memberUnavailable }
    }
  }
  // Próximo passo: a observação ATIVA do caso (a ligada ao combinado ou a que nasceu dele).
  const caseWatch: CaseWatch = new Map()
  for (const review of reviews) {
    const agreement = byId.get(review.agreementId)
    if (conductor || review.outcome !== "DONE" || !review.nextTitle || !agreement) continue
    const linked = agreement.watchItemId ? await findWatchForWrite(ctx, agreement.watchItemId) : null
    const origin = linked?.status === "ACTIVE" ? null : await findActiveWatchForLink(ctx, { agreementId: agreement.id })
    const watch = linked?.status === "ACTIVE" ? linked : origin ? await findWatchForWrite(ctx, origin.id) : null
    if (watch) caseWatch.set(agreement.id, { id: watch.id, heat: watch.heat, lastReviewedAt: watch.lastReviewedAt })
  }
  return { byId, caseWatch, people }
}

/**
 * C24 — trocas de responsável feitas na daily, DEPOIS das revisões (o desfecho é de quem
 * estava com o combinado). O mesmo registro da tela do combinado (C4): o combinado muda de
 * `memberId`, `AgreementTransfer` com o motivo, a linha AGREEMENT acompanha o dono, uma linha
 * AGREEMENT_TRANSFER para cada pessoa e a auditoria. Prazos não mudam (D17).
 */
async function applyTransfers(
  tx: Tx,
  ctx: TeamContext,
  dailyId: string,
  transfers: TransferInput[],
  prepared: { byId: Map<string, ReviewAgreement>; people: People },
  timeline: TimelineEventInput[],
) {
  for (const t of transfers) {
    const agreement = prepared.byId.get(t.agreementId)!
    const moved = await tx.agreement.updateMany({
      where: { ...teamScope(ctx), id: agreement.id, memberId: agreement.memberId, status: { in: ["OPEN", "IN_PROGRESS"] } },
      data: { memberId: t.memberId },
    })
    if (moved.count !== 1) throw new ClosedAgreementError()
    const transfer = await tx.agreementTransfer.create({
      data: { ...teamScope(ctx), agreementId: agreement.id, fromMemberId: agreement.memberId, toMemberId: t.memberId, reason: t.reason, authorUserId: ctx.userId },
    })
    await moveAgreementEvents(tx, ctx, agreement.id, t.memberId)
    timeline.push(
      ...timelineEventFor.agreementTransfer({
        agreementId: agreement.id,
        title: agreement.title,
        from: { id: agreement.memberId, preferredName: prepared.people.get(agreement.memberId) ?? "" },
        to: { id: t.memberId, preferredName: prepared.people.get(t.memberId) ?? "" },
        reason: t.reason,
        at: transfer.transferredAt,
        authorUserId: ctx.userId,
      }),
    )
    await writeAudit(
      {
        action: "agreement.transfer",
        entity: "Agreement",
        entityId: agreement.id,
        before: { memberId: agreement.memberId },
        after: { memberId: t.memberId, reason: t.reason, via: "daily", dailyId },
      },
      auditOf(ctx, tx),
    )
  }
  return transfers.length
}

/**
 * Desfechos (D11, D12, D17), na transação da daily. Conta por pessoa em `reviewedBy`
 * e acrescenta as linhas da timeline em `timeline`.
 */
async function applyReviews(
  tx: Tx,
  ctx: TeamContext,
  dailyId: string,
  day: Date,
  reviews: ReviewInput[],
  prepared: { byId: Map<string, ReviewAgreement>; caseWatch: CaseWatch },
  timeline: TimelineEventInput[],
  reviewedBy: Map<string, Record<Outcome, number>>,
  /** P26: relato do colaborador capturado por esta daily, por combinado. */
  reports: Map<string, { id: string; outcome: Outcome }> = new Map(),
) {
  const counts = { rescheduled: 0, replaced: 0, nextSteps: 0, diverged: 0, notNeeded: 0 }
  for (const review of reviews) {
    const agreement = prepared.byId.get(review.agreementId)!
    const mine = reviewedBy.get(agreement.memberId) ?? { DONE: 0, PARTIAL: 0, NOT_DONE: 0, NOT_NEEDED: 0 }
    mine[review.outcome]++
    reviewedBy.set(agreement.memberId, mine)

    // Condição de status no UPDATE: se outra tela encerrou o combinado no meio, a daily inteira volta.
    const open = { ...teamScope(ctx), id: agreement.id, status: { in: ["OPEN" as const, "IN_PROGRESS" as const] } }
    // D39: o checkin guarda o valor FINAL do gestor e aponta o relato; o relato nunca é sobrescrito.
    // Divergência compara só o desfecho — mudar a redação do impeditivo não é divergir.
    const report = reports.get(agreement.id)
    const diverged = report ? report.outcome !== review.outcome : false
    if (diverged) counts.diverged++
    const checkin = {
      ...teamScope(ctx),
      agreementId: agreement.id,
      dailyId,
      outcome: review.outcome,
      authorUserId: ctx.userId,
      selfReportId: report?.id ?? null,
      divergedFromSelfReport: diverged,
    }

    if (review.outcome === "DONE") {
      const done = await tx.agreement.updateMany({ where: open, data: { status: "DONE", completedAt: day } })
      if (done.count !== 1) throw new ClosedAgreementError()
      await tx.agreementCheckin.create({ data: checkin })
      timeline.push(timelineEventFor.agreementDone({ ...agreement, completedAt: day, outcome: null, authorUserId: ctx.userId }))
      // Próximo passo: o combinado foi cumprido, mas o caso seguiu por outro caminho. Nasce um
      // combinado novo da mesma pessoa, cliente e observação; o que mudou vira o porquê dele
      // e a revisão da observação (sem passar por "Parcial", que não seria verdade).
      if (review.nextTitle) {
        const watch = prepared.caseWatch.get(agreement.id) ?? null
        const nextDue = date(review.nextDueDate)
        const next = await tx.agreement.create({
          data: {
            ...teamScope(ctx),
            memberId: agreement.memberId,
            title: review.nextTitle,
            description: review.nextNote,
            origin: "DAILY",
            sourceDailyId: dailyId,
            priority: agreement.priority,
            centralId: nextCentral(ctx, review, agreement),
            watchItemId: watch?.id ?? agreement.watchItemId,
            originalDueDate: nextDue,
            dueDate: nextDue,
            authorUserId: ctx.userId,
          },
        })
        timeline.push(timelineEventFor.agreementCreated(next))
        if (watch) {
          await recordWatchReview(tx, ctx, watch, fill(labels.dailies.review.nextReview, { note: review.nextNote, title: review.nextTitle }))
        }
        counts.nextSteps++
      }
      continue
    }

    // C32: não foi feito e deixou de ser necessário — encerra com o porquê, sem combinado novo.
    if (review.outcome === "NOT_NEEDED") {
      const closed = await tx.agreement.updateMany({ where: open, data: { status: "CANCELLED", outcome: review.blockerText } })
      if (closed.count !== 1) throw new ClosedAgreementError()
      await tx.agreementCheckin.create({ data: { ...checkin, blockerText: review.blockerText, blockerReasonId: null } })
      counts.notNeeded++
      continue
    }

    const blocker = { blockerText: review.blockerText, blockerReasonId: review.blockerReasonId || null }
    if (review.action === "reschedule") {
      const newDueDate = date(review.newDueDate)
      const moved = await tx.agreement.updateMany({ where: open, data: { dueDate: newDueDate } })
      if (moved.count !== 1) throw new ClosedAgreementError()
      await tx.agreementCheckin.create({ data: { ...checkin, ...blocker, newDueDate } })
      counts.rescheduled++
      continue
    }

    const cancelled = await tx.agreement.updateMany({ where: open, data: { status: "CANCELLED" } })
    if (cancelled.count !== 1) throw new ClosedAgreementError()
    const due = date(review.replacementDueDate)
    const replacement = await tx.agreement.create({
      data: {
        ...teamScope(ctx),
        memberId: agreement.memberId,
        title: review.replacementTitle,
        origin: "DAILY",
        sourceDailyId: dailyId,
        priority: agreement.priority,
        // O substituto continua tratando o mesmo cliente e a mesma observação.
        centralId: agreement.centralId,
        watchItemId: agreement.watchItemId,
        originalDueDate: due,
        dueDate: due,
        replacesAgreementId: agreement.id,
        authorUserId: ctx.userId,
      },
    })
    await tx.agreementCheckin.create({ data: { ...checkin, ...blocker } })
    timeline.push(timelineEventFor.agreementCreated(replacement))
    counts.replaced++
  }
  return counts
}

/** Centrais escolhidas nos próximos passos, para a mesma conferência das linhas da Seção 3. */
function nextCentrals(reviews: ReviewInput[]) {
  return reviews.filter((r) => r.outcome === "DONE" && r.nextTitle).map((r) => ({ centralId: r.nextCentralId }))
}

/** Próximo passo trata o mesmo cliente: a central escolhida na linha, ou a do combinado feito (C12). */
function nextCentral(ctx: TeamContext, review: ReviewInput, agreement: ReviewAgreement) {
  if (!hasModule(ctx, MODULES.CENTRALS)) return agreement.centralId
  return review.nextCentralId || agreement.centralId
}

/** Combinados de hoje (Seção 3): origem DAILY, prazo original = prazo (D17, D28). */
async function createRows(tx: Tx, ctx: TeamContext, dailyId: string, rows: RowInput[], timeline: TimelineEventInput[]) {
  const ids: string[] = []
  for (const row of rows) {
    const due = date(row.dueDate)
    const created = await tx.agreement.create({
      data: {
        ...teamScope(ctx),
        memberId: row.memberId,
        centralId: row.centralId || null,
        title: row.title,
        description: hasModule(ctx, MODULES.AGREEMENT_WHY) ? textOrNull(row.why) : null,
        origin: "DAILY",
        sourceDailyId: dailyId,
        originalDueDate: due,
        dueDate: due,
        authorUserId: ctx.userId,
      },
    })
    timeline.push(timelineEventFor.agreementCreated(created))
    // P21: observação marcada na linha antes de salvar passa a apontar para o combinado.
    await linkPendingWatchItems(tx, ctx, row.watchIds, { agreementId: created.id }, { centralId: created.centralId })
    ids.push(created.id)
  }
  return ids
}

/**
 * `conductor` (C20): registro do scrum master pela ponte src/server/member-daily.ts — o
 * próximo passo herda só o vínculo de observação do combinado feito, sem ler a observação
 * nem gravar revisão nela.
 */
export async function createDailyRecord(ctx: TeamContext, input: unknown, options: { conductor?: boolean } = {}): Promise<DailyResult> {
  requireManager(ctx)
  const parsed = dailySchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, error: labels.validation.generic, fieldErrors: fieldErrorsOf(parsed.error) }
  }
  const data = parsed.data
  const day = date(data.date)

  const team = await teamFor(ctx)
  if (!team) return { ok: false, error: labels.validation.generic }
  // P26: a daily aberta no passo zero, que este registro fecha. Já fechada ou descartada: recusa.
  const draft = data.draftId
    ? await db.daily.findFirst({ where: { ...teamScope(ctx), id: data.draftId, status: "DRAFT" }, select: { id: true, date: true } })
    : null
  if (data.draftId && !draft) return { ok: false, error: labels.dailies.opening.gone }
  if (draft && draft.date.getTime() !== day.getTime()) return { ok: false, error: labels.validation.generic }
  // C10: uma daily por data. Pega também a página aberta desde outro dia.
  const taken = await db.daily.findFirst({
    where: { ...teamScope(ctx), date: day, ...(draft ? { id: { not: draft.id } } : {}) },
    select: { id: true },
  })
  if (taken) return { ok: false, error: fill(labels.dailies.sameDay.taken, { date: data.date }) }

  const memberIds = new Set([...data.participants.map((p) => p.memberId), ...data.newAgreements.map((a) => a.memberId)])
  const prepared = await prepare(ctx, data.reviews, memberIds, [...data.newAgreements, ...nextCentrals(data.reviews)], options.conductor, data.transfers)
  if ("ok" in prepared) return prepared

  // P26: relatos e propostas que a daily aberta capturou.
  const [captured, proposals] = draft
    ? await Promise.all([
        db.agreementSelfReport.findMany({ where: { ...teamScope(ctx), dailyId: draft.id }, select: { id: true, agreementId: true, outcome: true } }),
        db.memberProposal.findMany({ where: { ...teamScope(ctx), dailyId: draft.id, status: "PENDING" }, select: { id: true, memberId: true, title: true } }),
      ])
    : [[], []]
  const reports = new Map(captured.map((r) => [r.agreementId, { id: r.id, outcome: r.outcome }]))
  const proposalById = new Map(proposals.map((p) => [p.id, p]))
  if (data.proposals.some((p) => !proposalById.has(p.id)) || new Set(data.proposals.map((p) => p.id)).size !== data.proposals.length) {
    return { ok: false, error: labels.dailies.opening.proposalGone }
  }

  let dailyId: string
  try {
    dailyId = await db.$transaction(
      async (tx) => {
        // P26: fecha a daily aberta (a condição de status impede fechar duas vezes); sem
        // passo zero, cria já fechada. Salvar não faz mais nada além disso e dos filhos.
        const content = { summary: textOrNull(data.summary), decisions: textOrNull(data.decisions), authorUserId: ctx.userId }
        let daily: { id: string }
        if (draft) {
          const closed = await tx.daily.updateMany({ where: { ...teamScope(ctx), id: draft.id, status: "DRAFT" }, data: { ...content, status: "CLOSED" } })
          if (closed.count !== 1) throw new DraftGoneError()
          daily = { id: draft.id }
        } else {
          daily = await tx.daily.create({ data: { ...teamScope(ctx), date: day, ...content, status: "CLOSED" }, select: { id: true } })
        }

        await tx.dailyParticipant.createMany({
          data: data.participants.map((p) => {
            const text = textOrNull(p.note)
            return {
              ...teamScope(ctx),
              dailyId: daily.id,
              memberId: p.memberId,
              present: p.present,
              note: p.isBlocker ? null : text,
              blocker: p.isBlocker ? text : null,
            }
          }),
        })

        const timeline: TimelineEventInput[] = []
        const reviewedBy = new Map<string, Record<Outcome, number>>()
        const counts = await applyReviews(tx, ctx, daily.id, day, data.reviews, prepared, timeline, reviewedBy, reports)
        const transferred = await applyTransfers(tx, ctx, daily.id, data.transfers, prepared, timeline)
        await createRows(tx, ctx, daily.id, data.newAgreements, timeline)
        const proposalCounts = await resolveProposals(tx, ctx, daily.id, data.proposals, proposalById, timeline)
        // P21: observações marcadas nas notas e nas linhas desta daily passam a apontar para ela.
        await linkPendingWatchItems(
          tx,
          ctx,
          [...data.participants.flatMap((p) => p.watchIds), ...data.newAgreements.flatMap((a) => a.watchIds)],
          { dailyId: daily.id },
        )

        // Uma linha DAILY por pessoa com nota, bloqueio ou combinado revisado.
        timeline.push(...participationLines(daily.id, day, ctx.userId, data.participants, reviewedBy))
        await recordTimelineEvents(tx, ctx, timeline)
        await writeAudit(
          {
            action: "daily.create",
            entity: "Daily",
            entityId: daily.id,
            after: {
              date: data.date,
              present: data.participants.filter((p) => p.present).length,
              absent: data.participants.filter((p) => !p.present).length,
              reviewed: data.reviews.length,
              done: data.reviews.filter((r) => r.outcome === "DONE").length,
              ...counts,
              transferred,
              created: data.newAgreements.length,
              selfReports: reports.size,
              proposals: proposalCounts,
            },
          },
          auditOf(ctx, tx),
        )
        return daily.id
      },
      // Uma daily cheia são dezenas de escritas; o padrão de 5s do Prisma é curto para o Neon.
      { maxWait: 10_000, timeout: 30_000 },
    )
  } catch (error) {
    if (error instanceof ClosedAgreementError || error instanceof DraftGoneError) return { ok: false, error: error.message }
    throw error
  }

  return { ok: true, id: dailyId }
}

/**
 * P26: aceita ou descarta as propostas que o gestor decidiu. Aceitar cria o combinado da
 * pessoa que propôs (origem MEMBER, prazo original = prazo — D17) e liga a proposta a ele;
 * descartar guarda a nota. A proposta NUNCA é apagada (D42); sem decisão, fica PENDING.
 */
async function resolveProposals(
  tx: Tx,
  ctx: TeamContext,
  dailyId: string,
  decisions: DailyInput["proposals"],
  byId: Map<string, { id: string; memberId: string; title: string }>,
  timeline: TimelineEventInput[],
) {
  const counts = { accepted: 0, discarded: 0 }
  for (const decision of decisions) {
    const proposal = byId.get(decision.id)!
    const pending = { ...teamScope(ctx), id: proposal.id, status: "PENDING" as const }
    if (decision.action === "discard") {
      const done = await tx.memberProposal.updateMany({ where: pending, data: { status: "DISCARDED", managerNote: textOrNull(decision.managerNote) } })
      if (done.count !== 1) throw new DraftGoneError()
      counts.discarded++
      continue
    }
    const due = date(decision.dueDate)
    const created = await tx.agreement.create({
      data: {
        ...teamScope(ctx),
        memberId: proposal.memberId,
        title: decision.title,
        origin: "MEMBER",
        sourceDailyId: dailyId,
        originalDueDate: due,
        dueDate: due,
        authorUserId: ctx.userId,
      },
    })
    timeline.push(timelineEventFor.agreementCreated(created))
    const done = await tx.memberProposal.updateMany({ where: pending, data: { status: "ACCEPTED", resolvedAgreementId: created.id } })
    if (done.count !== 1) throw new DraftGoneError()
    counts.accepted++
  }
  return counts
}

/**
 * P26 — "Registrar nova daily" (passo zero). Numa transação: cria a Daily DRAFT (aberta
 * agora, por quem clicou) e CAPTURA o momento — todo relato pendente do time e toda
 * proposta PENDING passam a apontar para ela. A partir daí o portal do time trava (D41).
 * Uma daily por data (C10) e uma daily aberta por vez.
 */
export async function openDailyRecord(ctx: TeamContext, input: unknown): Promise<DailyResult> {
  requireManager(ctx)
  const parsed = openDailySchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: labels.validation.generic, fieldErrors: fieldErrorsOf(parsed.error) }
  const day = date(parsed.data.date)
  const [open, taken] = await Promise.all([
    db.daily.findFirst({ where: { ...teamScope(ctx), status: "DRAFT" }, select: { id: true } }),
    db.daily.findFirst({ where: { ...teamScope(ctx), date: day }, select: { id: true } }),
  ])
  if (open) return { ok: false, error: labels.dailies.opening.alreadyOpen }
  if (taken) return { ok: false, error: fill(labels.dailies.sameDay.taken, { date: parsed.data.date }) }
  const id = await db.$transaction(async (tx) => {
    const daily = await tx.daily.create({
      data: { ...teamScope(ctx), date: day, status: "DRAFT", openedAt: new Date(), openedByUserId: ctx.userId, authorUserId: ctx.userId },
      select: { id: true },
    })
    const reports = await tx.agreementSelfReport.updateMany({ where: { ...teamScope(ctx), dailyId: null }, data: { dailyId: daily.id } })
    const proposals = await tx.memberProposal.updateMany({ where: { ...teamScope(ctx), status: "PENDING" }, data: { dailyId: daily.id } })
    await writeAudit(
      { action: "daily.open", entity: "Daily", entityId: daily.id, after: { date: parsed.data.date, selfReports: reports.count, proposals: proposals.count } },
      auditOf(ctx, tx),
    )
    return daily.id
  })
  return { ok: true, id }
}

/** P26: assumir a daily aberta por outra pessoa — quem assume passa a ser quem a abriu. */
export async function takeOverDailyRecord(ctx: TeamContext, input: unknown): Promise<ActionResult> {
  requireManager(ctx)
  const parsed = draftRefSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: labels.validation.generic }
  const draft = await db.daily.findFirst({ where: { ...teamScope(ctx), id: parsed.data.id, status: "DRAFT" }, select: { id: true, openedByUserId: true } })
  if (!draft) return { ok: false, error: labels.dailies.opening.gone }
  await db.$transaction(async (tx) => {
    await tx.daily.update({ where: { id: draft.id, ...teamScope(ctx) }, data: { openedByUserId: ctx.userId } })
    await writeAudit(
      { action: "daily.takeover", entity: "Daily", entityId: draft.id, before: { openedByUserId: draft.openedByUserId }, after: { openedByUserId: ctx.userId } },
      auditOf(ctx, tx),
    )
  })
  return { ok: true }
}

/**
 * P26: descartar a daily aberta — apaga a Daily DRAFT (ela ainda não tem filhos: tudo é
 * gravado ao salvar) e devolve relatos e propostas capturados ao estado pendente.
 */
export async function discardDailyRecord(ctx: TeamContext, input: unknown): Promise<ActionResult> {
  requireManager(ctx)
  const parsed = draftRefSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: labels.validation.generic }
  const draft = await db.daily.findFirst({ where: { ...teamScope(ctx), id: parsed.data.id, status: "DRAFT" }, select: { id: true, date: true, openedAt: true } })
  if (!draft) return { ok: false, error: labels.dailies.opening.gone }
  await db.$transaction(async (tx) => {
    const reports = await tx.agreementSelfReport.updateMany({ where: { ...teamScope(ctx), dailyId: draft.id }, data: { dailyId: null } })
    const proposals = await tx.memberProposal.updateMany({ where: { ...teamScope(ctx), dailyId: draft.id, status: "PENDING" }, data: { dailyId: null } })
    const removed = await tx.daily.deleteMany({ where: { ...teamScope(ctx), id: draft.id, status: "DRAFT" } })
    if (removed.count !== 1) throw new DraftGoneError()
    await writeAudit(
      {
        action: "daily.discard",
        entity: "Daily",
        entityId: draft.id,
        before: { date: draft.date.toISOString().slice(0, 10), openedAt: draft.openedAt?.toISOString() ?? null },
        after: { selfReportsReturned: reports.count, proposalsReturned: proposals.count },
      },
      auditOf(ctx, tx),
    )
  })
  return { ok: true }
}

/** Uma linha DAILY por pessoa com nota, bloqueio ou combinado revisado (presença sozinha não vira linha). */
function participationLines(
  dailyId: string,
  day: Date,
  authorUserId: string,
  participants: { memberId: string; note: string; isBlocker: boolean }[],
  reviewedBy: Map<string, Record<Outcome, number>>,
): TimelineEventInput[] {
  const lines: TimelineEventInput[] = []
  const people = new Set([...participants.map((p) => p.memberId), ...reviewedBy.keys()])
  for (const memberId of people) {
    const participant = participants.find((p) => p.memberId === memberId)
    const text = textOrNull(participant?.note)
    const line = timelineEventFor.dailyParticipation({
      dailyId,
      memberId,
      date: day,
      note: participant?.isBlocker ? null : text,
      blocker: participant?.isBlocker ? text : null,
      authorUserId,
      reviewed: reviewedBy.get(memberId),
    })
    if (line) lines.push(line)
  }
  return lines
}

/**
 * Edição de daily salva (C11), no formato da criação, numa transação:
 * - data (C10: leva junto o que a daily gravou com ela), resumo, decisões, presença e notas;
 * - revisões NOVAS dos combinados que ficaram sem desfecho (as gravadas não mudam);
 * - combinados criados nela: editar (texto, porquê, central, responsável, prazo) ou remover,
 *   só enquanto nenhuma daily os revisou; e linhas novas.
 * Prazo de combinado criado nela é correção de lançamento: o original acompanha o atual
 * (exceção à D17 ligada só nesta transação, como na troca de data).
 */
export async function updateDailyRecord(ctx: TeamContext, input: unknown): Promise<ActionResult> {
  requireManager(ctx)
  const parsed = editDailySchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, error: labels.validation.generic, fieldErrors: fieldErrorsOf(parsed.error) }
  }
  const data = parsed.data
  const daily = await db.daily.findFirst({
    where: { ...teamScope(ctx), id: data.id, status: "CLOSED" },
    select: {
      id: true,
      date: true,
      summary: true,
      decisions: true,
      authorUserId: true,
      participants: { select: { memberId: true, present: true, note: true, blocker: true } },
      checkins: { select: { outcome: true, agreementId: true, newDueDate: true, agreement: { select: { memberId: true } } } },
      sourcedAgreements: {
        where: { deletedAt: null, replacesAgreementId: null },
        select: {
          id: true,
          memberId: true,
          centralId: true,
          title: true,
          description: true,
          dueDate: true,
          originalDueDate: true,
          status: true,
          _count: { select: { checkins: true } },
        },
      },
    },
  })
  if (!daily) return { ok: false, error: labels.validation.generic }
  const known = new Set(daily.participants.map((p) => p.memberId))
  const sent = new Set(data.participants.map((p) => p.memberId))
  if (sent.size !== data.participants.length || sent.size !== known.size || [...sent].some((id) => !known.has(id))) {
    return { ok: false, error: labels.validation.generic }
  }

  // C10: nova data. Uma daily por data: a data de outra daily do time é recusada.
  const day = date(data.date)
  const moved = day.getTime() !== daily.date.getTime()
  if (moved) {
    const taken = await db.daily.findFirst({ where: { ...teamScope(ctx), date: day, id: { not: daily.id } }, select: { id: true } })
    if (taken) {
      const message = fill(labels.dailies.sameDay.taken, { date: data.date })
      return { ok: false, error: message, fieldErrors: { date: message } }
    }
  }

  // Combinados criados nela: só os desta daily, e só os que nenhuma daily revisou.
  const existing = new Map(daily.sourcedAgreements.map((a) => [a.id, a]))
  const editable = (id: string) => {
    const a = existing.get(id)
    return a && a._count.checkins === 0 && (a.status === "OPEN" || a.status === "IN_PROGRESS") ? a : null
  }
  const changedRows = data.newAgreements.filter((r) => r.id)
  if (changedRows.some((r) => !editable(r.id))) return { ok: false, error: labels.dailies.edit.lockedRow }
  const newRows = data.newAgreements.filter((r) => !r.id && !r.remove)
  // Revisões novas: só de combinado que ainda não foi revisado nesta daily.
  const reviewedHere = new Set(daily.checkins.map((c) => c.agreementId))
  if (data.reviews.some((r) => reviewedHere.has(r.agreementId))) return { ok: false, error: labels.dailies.edit.alreadyReviewed }

  // C24: o responsável de um combinado criado nesta daily se corrige na própria linha, não por troca.
  const ownRows = new Set(data.newAgreements.map((r) => r.id).filter(Boolean))
  if (data.transfers.some((t) => ownRows.has(t.agreementId))) return { ok: false, error: labels.validation.generic }
  const memberIds = new Set([...data.newAgreements.filter((r) => !r.remove).map((r) => r.memberId)])
  const prepared = await prepare(ctx, data.reviews, memberIds, [
    ...data.newAgreements.filter((r) => !r.remove),
    ...nextCentrals(data.reviews),
  ], false, data.transfers)
  if ("ok" in prepared) return prepared

  const reviewedBy = new Map<string, Record<Outcome, number>>()
  for (const c of daily.checkins) {
    const counts = reviewedBy.get(c.agreement.memberId) ?? { DONE: 0, PARTIAL: 0, NOT_DONE: 0, NOT_NEEDED: 0 }
    counts[c.outcome]++
    reviewedBy.set(c.agreement.memberId, counts)
  }

  try {
    await db.$transaction(
      async (tx) => {
        await tx.daily.update({
          where: { id: daily.id, ...teamScope(ctx) },
          data: { date: day, summary: textOrNull(data.summary), decisions: textOrNull(data.decisions) },
        })
        const dateChange = moved ? await moveDailyDate(tx, ctx, daily, day) : null

        for (const p of data.participants) {
          const text = textOrNull(p.note)
          await tx.dailyParticipant.update({
            where: { dailyId_memberId: { dailyId: daily.id, memberId: p.memberId }, ...teamScope(ctx) },
            data: { present: p.present, note: p.isBlocker ? null : text, blocker: p.isBlocker ? text : null },
          })
        }

        const timeline: TimelineEventInput[] = []
        const counts = await applyReviews(tx, ctx, daily.id, day, data.reviews, prepared, timeline, reviewedBy)
        const transferred = await applyTransfers(tx, ctx, daily.id, data.transfers, prepared, timeline)

        // Combinados criados nela: correções e remoções.
        const rowChanges = { updated: 0, removed: 0, created: newRows.length }
        if (changedRows.length) {
          await tx.$queryRaw`SELECT set_config('prontuario.daily_date_change', 'on', true)`
        }
        for (const row of changedRows) {
          const before = editable(row.id)!
          if (row.remove) {
            await tx.agreement.update({ where: { id: before.id, ...teamScope(ctx) }, data: { deletedAt: new Date() } })
            await removeTimelineEvents(tx, ctx, { kind: "agreement", id: before.id })
            await writeAudit({ action: "agreement.delete", entity: "Agreement", entityId: before.id, before: auditRow(before) }, auditOf(ctx, tx))
            rowChanges.removed++
            continue
          }
          // A data da daily mudou junto: o prazo que era "o dia da daily" vai para o dia novo.
          const typed = date(row.dueDate)
          const due = moved && typed.getTime() === daily.date.getTime() ? day : typed
          const description = hasModule(ctx, MODULES.AGREEMENT_WHY) ? textOrNull(row.why) : before.description
          const after = {
            memberId: row.memberId,
            centralId: row.centralId || null,
            title: row.title,
            description,
            dueDate: due,
            originalDueDate: due,
          }
          const current = await tx.agreement.findFirst({
            where: { id: before.id, ...teamScope(ctx) },
            select: { memberId: true, centralId: true, title: true, description: true, dueDate: true },
          })
          if (
            current &&
            current.memberId === after.memberId &&
            current.centralId === after.centralId &&
            current.title === after.title &&
            current.description === after.description &&
            current.dueDate.getTime() === due.getTime()
          ) {
            continue
          }
          await tx.agreement.update({ where: { id: before.id, ...teamScope(ctx) }, data: after })
          await syncTimelineContent(tx, ctx, { kind: "agreement", id: before.id }, { title: row.title, summary: description }, "AGREEMENT")
          if (current && current.memberId !== row.memberId) await moveAgreementEvents(tx, ctx, before.id, row.memberId)
          await writeAudit(
            { action: "agreement.update", entity: "Agreement", entityId: before.id, before: auditRow(before), after: { ...after, via: "daily.edit" } },
            auditOf(ctx, tx),
          )
          rowChanges.updated++
        }
        await createRows(tx, ctx, daily.id, newRows, timeline)
        await linkPendingWatchItems(
          tx,
          ctx,
          [...data.participants.flatMap((p) => p.watchIds), ...newRows.flatMap((a) => a.watchIds)],
          { dailyId: daily.id },
        )

        await recordTimelineEvents(tx, ctx, timeline)
        await replaceTimelineEvents(
          tx,
          ctx,
          { kind: "daily", id: daily.id },
          "DAILY",
          participationLines(daily.id, day, daily.authorUserId, data.participants, reviewedBy),
        )
        await writeAudit(
          {
            action: "daily.update",
            entity: "Daily",
            entityId: daily.id,
            before: { date: daily.date, summary: daily.summary, decisions: daily.decisions, participants: daily.participants },
            after: {
              date: day,
              ...(dateChange ? { dateChange } : {}),
              summary: textOrNull(data.summary),
              decisions: textOrNull(data.decisions),
              participants: data.participants.map((p) => ({
                memberId: p.memberId,
                present: p.present,
                note: p.isBlocker ? null : textOrNull(p.note),
                blocker: p.isBlocker ? textOrNull(p.note) : null,
              })),
              reviewed: data.reviews.length,
              ...counts,
              transferred,
              agreements: rowChanges,
            },
          },
          auditOf(ctx, tx),
        )
      },
      { maxWait: 10_000, timeout: 30_000 },
    )
  } catch (error) {
    if (error instanceof ClosedAgreementError) return { ok: false, error: error.message }
    throw error
  }
  return { ok: true }
}

function auditRow(a: { memberId: string; centralId: string | null; title: string; description: string | null; dueDate: Date; originalDueDate: Date }) {
  return { memberId: a.memberId, centralId: a.centralId, title: a.title, description: a.description, dueDate: a.dueDate, originalDueDate: a.originalDueDate }
}

/**
 * C10: a daily muda de data e leva junto o que gravou COM a data dela — conclusão
 * dos combinados feitos nela, prazo dos combinados criados nela e dos reagendados
 * nela para o próprio dia. Prazo diferente da data da daily foi escolhido e fica.
 * O prazo original (D17) só muda aqui, com a exceção ligada nesta transação.
 */
async function moveDailyDate(
  tx: Tx,
  ctx: TeamContext,
  daily: { id: string; date: Date; checkins: { outcome: Outcome; agreementId: string; newDueDate: Date | null }[] },
  day: Date,
) {
  const old = daily.date
  await tx.$queryRaw`SELECT set_config('prontuario.daily_date_change', 'on', true)`
  const doneIds = daily.checkins.filter((c) => c.outcome === "DONE").map((c) => c.agreementId)
  const completed = await tx.agreement.findMany({
    where: { ...teamScope(ctx), id: { in: doneIds }, status: "DONE", completedAt: old },
    select: { id: true },
  })
  const completedIds = completed.map((a) => a.id)
  await tx.agreement.updateMany({ where: { ...teamScope(ctx), id: { in: completedIds } }, data: { completedAt: day } })
  await moveAgreementDoneEvents(tx, ctx, completedIds, day)

  const rescheduledIds = daily.checkins.filter((c) => c.newDueDate?.getTime() === old.getTime()).map((c) => c.agreementId)
  await tx.agreementCheckin.updateMany({ where: { ...teamScope(ctx), dailyId: daily.id, newDueDate: old }, data: { newDueDate: day } })
  const rescheduled = await tx.agreement.updateMany({
    where: { ...teamScope(ctx), id: { in: rescheduledIds }, dueDate: old },
    data: { dueDate: day },
  })
  const due = await tx.agreement.updateMany({ where: { ...teamScope(ctx), sourceDailyId: daily.id, dueDate: old }, data: { dueDate: day } })
  const original = await tx.agreement.updateMany({
    where: { ...teamScope(ctx), sourceDailyId: daily.id, originalDueDate: old },
    data: { originalDueDate: day },
  })
  return { completed: completedIds.length, rescheduled: rescheduled.count, dueDate: due.count, originalDueDate: original.count }
}

/** A daily aberta foi fechada ou descartada em outra tela no meio do salvamento. */
export class DraftGoneError extends Error {
  constructor() {
    super(labels.dailies.opening.gone)
    this.name = "DraftGoneError"
  }
}

export class ClosedAgreementError extends Error {
  constructor() {
    super(labels.dailies.validation.agreementClosed)
    this.name = "ClosedAgreementError"
  }
}
