import type { Prisma, WatchHeat } from "@prisma/client"

import { formatDate, parseDisplayDate, todayBusinessDate } from "../lib/dates.ts"
import { fill, labels } from "../lib/labels.ts"
import { fieldErrorsOf, textOrNull, type ActionResult } from "../lib/validators/fields.ts"
import {
  createWatchSchema,
  editWatchSchema,
  decisionWatchSchema,
  addWatchTicketSchema,
  removeWatchTicketSchema,
  gutWatchSchema,
  heatWatchSchema,
  resolveWatchSchema,
  reviewWatchSchema,
  visibilityWatchSchema,
  watchRefSchema,
} from "../lib/validators/watch.ts"
import { gutOf, gutScore } from "../lib/gut.ts"
import { parseTicketInput } from "../lib/watch-tickets.ts"
import { cooler, defaultWatchDue, hotter } from "../lib/watch.ts"

import { auditOf, writeAudit } from "./audit.ts"
import { resolveCentralId } from "./centrals.ts"
import { db } from "./db.ts"
import { recordTimelineEvents, syncTimelineContent, syncTimelineVisibility, timelineEventFor } from "./timeline.ts"
import { getThresholds } from "./queries/thresholds.ts"
import { findActiveWatchForLink, findWatchForWrite, resolveWatchLinks, WATCH_LINKS } from "./queries/watch.ts"
import { requireManager, teamScope, type TeamContext } from "./scope.ts"

/**
 * Escrita de "Em observação" (P21, D24–D27). Núcleo de src/actions/watch.ts.
 *
 * - Nasce PRIVATE, sempre (D25): nenhum caminho cria SHARED.
 * - Escreve TimelineEvent só quando há pessoa (D26): na criação e na
 *   resolução, com a visibilidade da observação; revisões não.
 * - Resolver exige texto (D27); arquivar não.
 * - Mesmo registro de origem com observação ATIVA: devolve a existente, não duplica.
 * Toda escrita é auditada (`watch.*`).
 */

type Tx = Parameters<Parameters<typeof db.$transaction>[0]>[0]
type Result = { ok: true; id: string; existed: boolean } | Extract<ActionResult, { ok: false }>

const LINKS = WATCH_LINKS

function audit(ctx: TeamContext, action: string, entityId: string, before?: unknown, after?: unknown, tx?: Tx) {
  const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue
  return writeAudit(
    {
      action: `watch.${action}`,
      entity: "WatchItem",
      entityId,
      ...(before === undefined ? {} : { before: json(before) }),
      ...(after === undefined ? {} : { after: json(after) }),
    },
    auditOf(ctx, tx),
  )
}

export async function createWatchItemRecord(ctx: TeamContext, input: unknown): Promise<Result> {
  requireManager(ctx)
  const parsed = createWatchSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: labels.validation.generic, fieldErrors: fieldErrorsOf(parsed.error) }
  const data = parsed.data
  const resolved = await resolveWatchLinks(ctx, data)
  if (!resolved) return { ok: false, error: labels.validation.generic }
  const existing = await findActiveWatchForLink(ctx, { ...data, memberId: resolved.memberId ?? "" })
  if (existing) return { ok: true, id: existing.id, existed: true }
  // C22: prazo informado; sem campo, o sugerido pelo grau (dias úteis); vazio, sem prazo.
  const dueDate =
    data.dueDate === undefined ? defaultWatchDue(data.heat, todayBusinessDate(), await getThresholds(ctx)) : data.dueDate ? parseDisplayDate(data.dueDate) : null

  const now = new Date()
  const created = await db.$transaction(async (tx) => {
    const item = await tx.watchItem.create({
      data: {
        ...teamScope(ctx),
        organizationId: ctx.organizationId,
        title: data.title,
        context: textOrNull(data.context),
        heat: data.heat,
        dueDate,
        origin: data.origin,
        // D25: nasce PRIVATE, sem exceção e sem configuração que mude o padrão.
        visibility: "PRIVATE",
        memberId: resolved.memberId,
        centralId: resolved.centralId,
        ...Object.fromEntries(LINKS.map((k) => [k, data[k] || null])),
        createdAt: now,
        createdByUserId: ctx.userId,
        lastReviewedAt: now,
        heatChangedAt: now,
      },
    })
    if (item.memberId) {
      await recordTimelineEvents(tx, ctx, [
        timelineEventFor.watchCreated({ ...item, memberId: item.memberId, authorUserId: ctx.userId }),
      ])
    }
    await audit(ctx, "create", item.id, undefined, { title: item.title, heat: item.heat, origin: item.origin, memberId: item.memberId, dueDate: item.dueDate }, tx)
    return item
  })
  return { ok: true, id: created.id, existed: false }
}

const findOwned = findWatchForWrite

/** "Revisado hoje": com a atualização obrigatória (C5). Grava WatchReview com a nota, lastReviewedAt e reviewCount. Sem timeline. */
export async function reviewWatchItemRecord(ctx: TeamContext, input: unknown): Promise<ActionResult> {
  requireManager(ctx)
  const parsed = reviewWatchSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: labels.validation.generic, fieldErrors: fieldErrorsOf(parsed.error) }
  const item = await findOwned(ctx, parsed.data.id)
  if (!item || item.status !== "ACTIVE") return { ok: false, error: labels.validation.generic }
  await db.$transaction((tx) => recordWatchReview(tx, ctx, item, parsed.data.note))
  return { ok: true }
}

/**
 * "Revisado hoje" dentro de uma transação já aberta (C5: a nota é o histórico).
 * Usado também pelo "Próximo passo" da daily, que revisa a observação do caso.
 */
export async function recordWatchReview(
  tx: Tx,
  ctx: TeamContext,
  item: { id: string; heat: WatchHeat; lastReviewedAt: Date },
  note: string,
) {
  const now = new Date()
  await tx.watchReview.create({
    data: { ...teamScope(ctx), watchItemId: item.id, reviewedAt: now, note, heatBefore: item.heat, heatAfter: item.heat, authorUserId: ctx.userId },
  })
  await tx.watchItem.update({ where: { id: item.id, ...teamScope(ctx) }, data: { lastReviewedAt: now, reviewCount: { increment: 1 } } })
  await audit(ctx, "review", item.id, { lastReviewedAt: item.lastReviewedAt }, { lastReviewedAt: now, note }, tx)
}

/** Esfriar / Esquentar: um grau, com WatchReview (antes → depois); conta como revisão. */
export async function changeWatchHeatRecord(ctx: TeamContext, input: unknown): Promise<ActionResult & { heat?: WatchHeat }> {
  requireManager(ctx)
  const parsed = heatWatchSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: labels.validation.generic }
  const item = await findOwned(ctx, parsed.data.id)
  if (!item || item.status !== "ACTIVE") return { ok: false, error: labels.validation.generic }
  const next = parsed.data.direction === "up" ? hotter(item.heat) : cooler(item.heat)
  if (!next) return { ok: false, error: labels.validation.generic }
  const now = new Date()
  await db.$transaction(async (tx) => {
    await tx.watchReview.create({ data: { ...teamScope(ctx), watchItemId: item.id, reviewedAt: now, heatBefore: item.heat, heatAfter: next, authorUserId: ctx.userId } })
    await tx.watchItem.update({
      where: { id: item.id, ...teamScope(ctx) },
      data: { heat: next, heatChangedAt: now, lastReviewedAt: now, reviewCount: { increment: 1 } },
    })
    await audit(ctx, "heat", item.id, { heat: item.heat }, { heat: next }, tx)
  })
  return { ok: true, heat: next }
}

/**
 * C26 — dar (ou tirar) o GUT de uma observação ativa. É uma repriorização: entra no histórico
 * (WatchReview com o GUT antes e depois e o porquê, se houver) e conta como revisão. O grau
 * não muda sozinho — o GUT só ordena dentro do grau e sugere outro quando discorda.
 */
export async function setWatchGutRecord(ctx: TeamContext, input: unknown): Promise<ActionResult & { score?: number | null }> {
  requireManager(ctx)
  const parsed = gutWatchSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: labels.validation.generic, fieldErrors: fieldErrorsOf(parsed.error) }
  const item = await findOwned(ctx, parsed.data.id)
  if (!item || item.status !== "ACTIVE") return { ok: false, error: labels.validation.generic }
  const data = parsed.data
  const next = "clear" in data ? null : { gravity: data.gravity, urgency: data.urgency, trend: data.trend }
  const before = gutScore(gutOf(item))
  const after = gutScore(next)
  const prev = gutOf(item)
  if (prev && next && prev.gravity === next.gravity && prev.urgency === next.urgency && prev.trend === next.trend) return { ok: true, score: after }
  if (!prev && !next) return { ok: true, score: null }
  const now = new Date()
  await db.$transaction(async (tx) => {
    await tx.watchReview.create({
      data: {
        ...teamScope(ctx),
        watchItemId: item.id,
        reviewedAt: now,
        note: "clear" in data ? null : textOrNull(data.note),
        heatBefore: item.heat,
        heatAfter: item.heat,
        gutBefore: before,
        gutAfter: after,
        authorUserId: ctx.userId,
      },
    })
    await tx.watchItem.update({
      where: { id: item.id, ...teamScope(ctx) },
      data: {
        gutGravity: next?.gravity ?? null,
        gutUrgency: next?.urgency ?? null,
        gutTrend: next?.trend ?? null,
        lastReviewedAt: now,
        reviewCount: { increment: 1 },
      },
    })
    await audit(ctx, "gut", item.id, { gut: prev, score: before }, { gut: next, score: after }, tx)
  })
  return { ok: true, score: after }
}

/**
 * C26 — "Precisa de decisão gerencial": marcar grava desde quando; "Decisão tomada" exige o
 * texto da decisão, que entra no histórico como revisão. Auditado `watch.decision`.
 */
export async function setWatchDecisionRecord(ctx: TeamContext, input: unknown): Promise<ActionResult> {
  requireManager(ctx)
  const parsed = decisionWatchSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: labels.validation.generic, fieldErrors: fieldErrorsOf(parsed.error) }
  const item = await findOwned(ctx, parsed.data.id)
  if (!item || item.status !== "ACTIVE") return { ok: false, error: labels.validation.generic }
  const data = parsed.data
  if (data.needed === (item.needsDecisionAt !== null)) return { ok: true }
  const now = new Date()
  await db.$transaction(async (tx) => {
    if (!data.needed) {
      await tx.watchReview.create({
        data: { ...teamScope(ctx), watchItemId: item.id, reviewedAt: now, note: fill(labels.watch.decision.historyNote, { text: data.note }), heatBefore: item.heat, heatAfter: item.heat, authorUserId: ctx.userId },
      })
    }
    await tx.watchItem.update({
      where: { id: item.id, ...teamScope(ctx) },
      data: data.needed ? { needsDecisionAt: now } : { needsDecisionAt: null, lastReviewedAt: now, reviewCount: { increment: 1 } },
    })
    await audit(ctx, "decision", item.id, { needsDecisionAt: item.needsDecisionAt }, data.needed ? { needsDecisionAt: now } : { needsDecisionAt: null, decision: data.note }, tx)
  })
  return { ok: true }
}

/**
 * C27 — liga um chamado do Desk (interno ou do cliente) à observação ATIVA: o link colado ou o
 * número. O mesmo chamado do mesmo tipo não se repete (devolve o que já está). Auditado
 * `watch.ticket.add`. Não conta como revisão nem escreve timeline.
 */
export async function addWatchTicketRecord(ctx: TeamContext, input: unknown): Promise<(ActionResult & { ref?: string })> {
  requireManager(ctx)
  const parsed = addWatchTicketSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: labels.validation.generic, fieldErrors: fieldErrorsOf(parsed.error) }
  const item = await findOwned(ctx, parsed.data.id)
  if (!item || item.status !== "ACTIVE") return { ok: false, error: labels.watch.tickets.notActive }
  const patterns = await db.ticketUrlPattern.findMany({
    where: { ...teamScope(ctx), isActive: true },
    orderBy: { order: "asc" },
    select: { id: true, regex: true, captureGroup: true },
  })
  const ticket = parseTicketInput(parsed.data.value, patterns)
  if (!ticket) return { ok: false, error: labels.watch.tickets.invalid, fieldErrors: { value: labels.watch.tickets.invalid } }
  const kind = parsed.data.kind
  const existing = await db.watchTicket.findFirst({
    where: { ...teamScope(ctx), watchItemId: item.id, kind, ticketRef: ticket.ref },
    select: { id: true },
  })
  if (existing) return { ok: true, ref: ticket.ref }
  await db.$transaction(async (tx) => {
    const row = await tx.watchTicket.create({
      data: { ...teamScope(ctx), watchItemId: item.id, kind, ticketRef: ticket.ref, ticketUrl: ticket.url, createdByUserId: ctx.userId },
      select: { id: true },
    })
    await audit(ctx, "ticket.add", item.id, undefined, { ticketId: row.id, kind, ticketRef: ticket.ref, ticketUrl: ticket.url }, tx)
  })
  return { ok: true, ref: ticket.ref }
}

/** C27 — tira o chamado da observação ATIVA (apaga a ligação; a auditoria guarda o que era). */
export async function removeWatchTicketRecord(ctx: TeamContext, input: unknown): Promise<ActionResult> {
  requireManager(ctx)
  const parsed = removeWatchTicketSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: labels.validation.generic }
  const ticket = await db.watchTicket.findFirst({
    where: { id: parsed.data.ticketId, ...teamScope(ctx) },
    select: { id: true, watchItemId: true, kind: true, ticketRef: true, ticketUrl: true },
  })
  if (!ticket) return { ok: false, error: labels.validation.generic }
  // A observação precisa ser legível e ativa para quem tira (mesma regra de toda escrita).
  const item = await findOwned(ctx, ticket.watchItemId)
  if (!item || item.status !== "ACTIVE") return { ok: false, error: labels.watch.tickets.notActive }
  await db.$transaction(async (tx) => {
    await tx.watchTicket.delete({ where: { id: ticket.id, teamId: ctx.teamId } })
    await audit(ctx, "ticket.remove", item.id, { ticketId: ticket.id, kind: ticket.kind, ticketRef: ticket.ticketRef, ticketUrl: ticket.ticketUrl }, undefined, tx)
  })
  return { ok: true }
}

/** Resolver: texto obrigatório (D27); com pessoa, linha WATCH na timeline com a resolução. */
export async function resolveWatchItemRecord(ctx: TeamContext, input: unknown): Promise<ActionResult> {
  requireManager(ctx)
  const parsed = resolveWatchSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: labels.validation.generic, fieldErrors: fieldErrorsOf(parsed.error) }
  const item = await findOwned(ctx, parsed.data.id)
  if (!item || item.status !== "ACTIVE") return { ok: false, error: labels.validation.generic }
  const now = new Date()
  await db.$transaction(async (tx) => {
    await tx.watchItem.update({ where: { id: item.id, ...teamScope(ctx) }, data: { status: "RESOLVED", resolvedAt: now, resolutionNote: parsed.data.note } })
    if (item.memberId) {
      await recordTimelineEvents(tx, ctx, [
        timelineEventFor.watchResolved({
          id: item.id,
          memberId: item.memberId,
          title: item.title,
          createdAt: item.createdAt,
          resolvedAt: now,
          note: parsed.data.note,
          authorUserId: ctx.userId,
          visibility: item.visibility,
        }),
      ])
    }
    await audit(ctx, "resolve", item.id, { status: item.status }, { status: "RESOLVED", resolutionNote: parsed.data.note }, tx)
  })
  return { ok: true }
}

/** Arquivar: o que deixou de fazer sentido (não o que foi resolvido). Sem texto, sem timeline. */
export async function archiveWatchItemRecord(ctx: TeamContext, input: unknown): Promise<ActionResult> {
  requireManager(ctx)
  const parsed = watchRefSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: labels.validation.generic }
  const item = await findOwned(ctx, parsed.data.id)
  if (!item || item.status !== "ACTIVE") return { ok: false, error: labels.validation.generic }
  await db.$transaction(async (tx) => {
    await tx.watchItem.update({ where: { id: item.id, ...teamScope(ctx) }, data: { status: "ARCHIVED" } })
    await audit(ctx, "archive", item.id, { status: item.status }, { status: "ARCHIVED" }, tx)
  })
  return { ok: true }
}

/** Visibilidade: muda a observação e as linhas da timeline dela na mesma transação. */
export async function setWatchVisibilityRecord(ctx: TeamContext, input: unknown): Promise<ActionResult> {
  requireManager(ctx)
  const parsed = visibilityWatchSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: labels.validation.generic }
  const item = await findOwned(ctx, parsed.data.id)
  if (!item) return { ok: false, error: labels.validation.generic }
  await db.$transaction(async (tx) => {
    await tx.watchItem.update({ where: { id: item.id, ...teamScope(ctx) }, data: { visibility: parsed.data.visibility } })
    await syncTimelineVisibility(tx, ctx, { kind: "watchItem", id: item.id }, parsed.data.visibility)
    await audit(ctx, "visibility.update", item.id, { visibility: item.visibility }, { visibility: parsed.data.visibility }, tx)
  })
  return { ok: true }
}

/**
 * Editar título e contexto de uma observação ATIVA (C4). Resolvida e arquivada
 * são histórico e não se editam. Com pessoa, a linha de criação da timeline
 * acompanha o texto novo (com o grau de quando nasceu); a de resolução não existe
 * ainda. Auditado `watch.update`.
 */
export async function updateWatchItemRecord(ctx: TeamContext, input: unknown): Promise<ActionResult> {
  requireManager(ctx)
  const parsed = editWatchSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: labels.validation.generic, fieldErrors: fieldErrorsOf(parsed.error) }
  const item = await findOwned(ctx, parsed.data.id)
  if (!item || item.status !== "ACTIVE") return { ok: false, error: labels.watch.edit.notActive }
  const title = parsed.data.title
  const context = textOrNull(parsed.data.context)
  // C7: central (cliente) — ausente não mexe; vazio tira; id precisa ser do time, ativa, com o módulo ligado.
  const centralId = parsed.data.centralId === undefined ? item.centralId : await resolveCentralId(ctx, parsed.data.centralId)
  if (centralId === undefined) return { ok: false, error: labels.validation.generic, fieldErrors: { centralId: labels.validation.generic } }
  // C22: prazo — ausente não mexe; vazio tira; estender (para depois do atual) exige o motivo,
  // que entra no histórico da observação como revisão (ex.: "aguardando publicação").
  const dueDate = parsed.data.dueDate === undefined ? item.dueDate : parsed.data.dueDate ? parseDisplayDate(parsed.data.dueDate) : null
  const extended = item.dueDate !== null && dueDate !== null && dueDate.getTime() > item.dueDate.getTime()
  if (extended && parsed.data.dueReason.length < 3) {
    return { ok: false, error: labels.watch.due.extendRequired, fieldErrors: { dueReason: labels.watch.due.extendRequired } }
  }
  await db.$transaction(async (tx) => {
    await tx.watchItem.update({ where: { id: item.id, ...teamScope(ctx) }, data: { title, context, centralId, dueDate } })
    if (extended) {
      const note = fill(labels.watch.due.extended, {
        from: formatDate(item.dueDate!, "business"),
        to: formatDate(dueDate!, "business"),
        reason: parsed.data.dueReason,
      })
      await recordWatchReview(tx, ctx, item, note)
    }
    if (item.memberId) {
      // O grau do título da timeline é o de quando a observação nasceu.
      const first = await tx.watchReview.findFirst({
        where: { ...teamScope(ctx), watchItemId: item.id },
        orderBy: { reviewedAt: "asc" },
        select: { heatBefore: true },
      })
      const createdRow = timelineEventFor.watchCreated({
        ...item,
        title,
        context,
        heat: first?.heatBefore ?? item.heat,
        memberId: item.memberId,
        authorUserId: item.createdByUserId,
      })
      await syncTimelineContent(tx, ctx, { kind: "watchItem", id: item.id }, { title: createdRow.title, summary: context }, "WATCH")
    }
    await audit(ctx, "update", item.id, { title: item.title, context: item.context, centralId: item.centralId, dueDate: item.dueDate }, { title, context, centralId, dueDate }, tx)
  })
  return { ok: true }
}

/**
 * Observações criadas num formulário ainda não salvo (nota da daily, combinado
 * novo da daily, 1:1, feedback): ao salvar, ganham o vínculo com o registro,
 * na mesma transação. Só as do time do contexto e ainda sem esse vínculo.
 */
export async function linkPendingWatchItems(
  tx: Tx,
  ctx: Pick<TeamContext, "teamId">,
  ids: string[],
  link: Partial<Record<(typeof LINKS)[number], string>>,
  /** C7: a central do registro (cliente) entra na observação que ainda não tem uma. */
  inherit: { centralId?: string | null } = {},
): Promise<void> {
  if (ids.length === 0) return
  const [key, value] = Object.entries(link)[0] ?? []
  if (!key || !value) return
  await tx.watchItem.updateMany({
    where: { ...teamScope(ctx), id: { in: ids }, [key]: null },
    data: { [key]: value },
  })
  if (inherit.centralId) {
    await tx.watchItem.updateMany({
      where: { ...teamScope(ctx), id: { in: ids }, centralId: null },
      data: { centralId: inherit.centralId },
    })
  }
}
