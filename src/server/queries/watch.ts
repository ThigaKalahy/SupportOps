import type { AgreementStatus, Prisma, WatchHeat, WatchOrigin, WatchStatus, WatchTicketKind, Visibility } from "@prisma/client"

import type { AlertThresholds } from "../../lib/alert-thresholds.ts"
import type { DailyReportWatch } from "../../lib/daily-report.ts"
import type { WatchReportInput } from "../../lib/watch-report.ts"
import { withManagerSeats } from "../../lib/manager-seats.ts"
import { MODULES } from "../../lib/modules.ts"
import type { WatchFilters, WatchTab } from "../../lib/watch-filters.ts"
import { businessRangeInstants, todayBusinessDate } from "../../lib/dates.ts"
import { deadlineSeverity, type DeadlineSeverity } from "../../lib/severity.ts"
import { gutOf, gutScore, gutSuggestion, rankActive, type Gut } from "../../lib/gut.ts"
import { coldHighDays, compareWatch, reviewState, watchUrgency, type ReviewState, type WatchUrgency } from "../../lib/watch.ts"
import { db } from "../db.ts"
import { hasModule, teamScope, type TeamContext } from "../scope.ts"
import { visibilityFilter } from "../visibility.ts"

/**
 * Leituras de "Em observação" (P21). Toda leitura passa por `visibilityFilter`
 * (D25): o VIEWER só vê observação SHARED — em lista, contagem, perfil, home e
 * alerta. Escopo de time (teamScope, D30) em toda leitura, com ou sem pessoa.
 */

function scopeWhere(ctx: TeamContext): Prisma.WatchItemWhereInput {
  return { ...teamScope(ctx), deletedAt: null }
}

/* ─────────────── Apoio à escrita (src/server/watch.ts) ─────────────── */

/** A observação, para escrever nela (quem escreve é MANAGER; o filtro é a mesma regra de leitura). */
export async function findWatchForWrite(ctx: TeamContext, id: string) {
  return db.watchItem.findFirst({ where: { id, ...scopeWhere(ctx), ...visibilityFilter(ctx) } })
}

export type WatchLinkKey = "agreementId" | "dailyId" | "priorityValidationId" | "devReturnId" | "oneOnOneId" | "feedbackId"
export const WATCH_LINKS: readonly WatchLinkKey[] = ["agreementId", "dailyId", "priorityValidationId", "devReturnId", "oneOnOneId", "feedbackId"]

/** Observação ATIVA já ligada ao mesmo registro (dailyId só junto com a pessoa: uma por nota). */
export async function findActiveWatchForLink(ctx: TeamContext, data: Partial<Record<WatchLinkKey | "memberId", string>>) {
  const link = WATCH_LINKS.find((k) => k !== "dailyId" && data[k])
  const where: Prisma.WatchItemWhereInput | null = link
    ? { [link]: data[link] }
    : data.dailyId && data.memberId
      ? { dailyId: data.dailyId, memberId: data.memberId }
      : null
  if (!where) return null
  return db.watchItem.findFirst({
    where: { ...where, ...scopeWhere(ctx), status: "ACTIVE", ...visibilityFilter(ctx) },
    select: { id: true, heat: true },
  })
}

/**
 * Confere os vínculos de uma observação nova (todos do time do contexto) e deduz
 * pessoa e central do registro de origem. null se algum id não serve — inclusive
 * id de outro time.
 */
export async function resolveWatchLinks(ctx: TeamContext, data: Record<WatchLinkKey | "memberId" | "centralId", string>) {
  const scope = teamScope(ctx)
  const checks = await Promise.all([
    // C25: o gestor (lugar de gestor) é aceito como vínculo, mas a observação não fica "sobre" ele.
    data.memberId ? db.teamMember.findFirst({ where: { ...scope, ...withManagerSeats, id: data.memberId }, select: { id: true, managerUserId: true } }) : null,
    data.centralId ? db.central.findFirst({ where: { ...scope, id: data.centralId }, select: { id: true } }) : null,
    data.agreementId
      ? db.agreement.findFirst({ where: { ...scope, id: data.agreementId }, select: { memberId: true, centralId: true, member: { select: { managerUserId: true } } } })
      : null,
    data.dailyId ? db.daily.findFirst({ where: { ...scope, id: data.dailyId }, select: { id: true } }) : null,
    data.priorityValidationId
      ? db.priorityValidation.findFirst({ where: { ...scope, id: data.priorityValidationId }, select: { memberId: true, centralId: true } })
      : null,
    data.devReturnId
      ? db.devReturn.findFirst({ where: { ...scope, id: data.devReturnId }, select: { memberId: true, centralId: true } })
      : null,
    data.oneOnOneId
      ? db.oneOnOne.findFirst({ where: { ...scope, id: data.oneOnOneId, ...visibilityFilter(ctx) }, select: { memberId: true } })
      : null,
    data.feedbackId
      ? db.feedback.findFirst({ where: { ...scope, id: data.feedbackId, ...visibilityFilter(ctx) }, select: { memberId: true } })
      : null,
  ])
  const wanted = [data.memberId, data.centralId, ...WATCH_LINKS.map((k) => data[k])]
  if (wanted.some((id, i) => id && !checks[i])) return null
  const [member, central, agreement, , validation, devReturn, oneOnOne, feedback] = checks
  return {
    memberId:
      (member && !member.managerUserId ? member.id : null) ??
      (agreement && !agreement.member.managerUserId ? agreement.memberId : null) ??
      validation?.memberId ?? devReturn?.memberId ?? oneOnOne?.memberId ?? feedback?.memberId ?? null,
    centralId: central?.id ?? agreement?.centralId ?? validation?.centralId ?? devReturn?.centralId ?? null,
  }
}

/* ───────────────────────────── Lista /watch ───────────────────────────── */

export interface WatchLinkView {
  kind: "agreement" | "daily" | "validation" | "devReturn" | "oneOnOne" | "feedback"
  label: string
  href: string
}

export interface WatchTicketView {
  id: string
  kind: WatchTicketKind
  ref: string
  url: string | null
}

export interface WatchRow {
  id: string
  title: string
  context: string | null
  heat: WatchHeat
  status: WatchStatus
  origin: WatchOrigin
  visibility: Visibility
  member: { id: string; preferredName: string } | null
  central: { id: string; name: string } | null
  link: WatchLinkView | null
  createdAt: Date
  lastReviewedAt: Date
  heatChangedAt: Date
  reviewCount: number
  resolvedAt: Date | null
  resolutionNote: string | null
  updatedAt: Date
  review: ReviewState
  /** C22: prazo para resolver (nulo = sem prazo) e a urgência derivada (prazo + revisão). */
  dueDate: Date | null
  urgency: WatchUrgency
  /** Dias em fogo alto sem mudar de grau, quando passou do limiar. */
  coldHighDays: number | null
  /** C26: GUT (1 a 5 cada), a nota G×U×T e o grau que o GUT sugere quando discorda do atual. */
  gut: Gut | null
  gutScore: number | null
  gutSuggestion: WatchHeat | null
  /** C26: precisa de decisão gerencial desde quando (nulo = não precisa). */
  needsDecisionAt: Date | null
  /** C26: posição no grau (1 = o primeiro da lista), só nas ativas; null fora delas. */
  rank: number | null
  /** C27: chamados do Desk ligados (internos primeiro). */
  tickets: WatchTicketView[]
  /** Combinados que tratam a observação (C7), contando o de origem; e quantos estão abertos. */
  agreementCount: number
  openAgreementCount: number
}

const rowSelect = {
  id: true,
  title: true,
  context: true,
  heat: true,
  status: true,
  origin: true,
  visibility: true,
  createdAt: true,
  lastReviewedAt: true,
  heatChangedAt: true,
  dueDate: true,
  gutGravity: true,
  gutUrgency: true,
  gutTrend: true,
  needsDecisionAt: true,
  reviewCount: true,
  resolvedAt: true,
  resolutionNote: true,
  updatedAt: true,
  member: { select: { id: true, preferredName: true } },
  central: { select: { id: true, name: true } },
  agreement: { select: { id: true, title: true } },
  daily: { select: { id: true, date: true } },
  priorityValidation: { select: { id: true, ticketRef: true, deletedAt: true } },
  devReturn: { select: { id: true, ticketRef: true, deletedAt: true } },
  oneOnOne: { select: { id: true, date: true, memberId: true, visibility: true, deletedAt: true } },
  feedback: { select: { id: true, date: true, memberId: true, visibility: true, deletedAt: true } },
  // C27: chamados do Desk, internos primeiro, na ordem em que foram ligados.
  tickets: { orderBy: [{ kind: "asc" }, { createdAt: "asc" }], select: { id: true, kind: true, ticketRef: true, ticketUrl: true } },
  // C7: combinados ligados (o de origem vem em `agreement`).
  agreements: { where: { deletedAt: null }, select: { id: true, status: true } },
} satisfies Prisma.WatchItemSelect

type RawRow = Prisma.WatchItemGetPayload<{ select: typeof rowSelect }>

function dm(d: Date): string {
  return `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}`
}

/** O registro de origem como link — só o que quem consulta pode ver (1:1 e feedback privados somem para o VIEWER). */
function linkOf(r: RawRow, ctx: TeamContext): WatchLinkView | null {
  const canSee = (v: Visibility) => ctx.level === "MANAGER" || v === "SHARED"
  if (r.agreement) return { kind: "agreement", label: r.agreement.title, href: `/agreements/${r.agreement.id}` }
  if (r.priorityValidation && !r.priorityValidation.deletedAt && hasModule(ctx, MODULES.PRIORITY_VALIDATION)) {
    return { kind: "validation", label: r.priorityValidation.ticketRef, href: `/priority-validations?period=custom&from=01-01-2000&to=31-12-2099` }
  }
  if (r.devReturn && !r.devReturn.deletedAt && hasModule(ctx, MODULES.DEV_RETURNS)) {
    return { kind: "devReturn", label: r.devReturn.ticketRef, href: `/dev-returns?period=custom&from=01-01-2000&to=31-12-2099` }
  }
  if (r.oneOnOne && !r.oneOnOne.deletedAt && canSee(r.oneOnOne.visibility)) {
    return { kind: "oneOnOne", label: dm(r.oneOnOne.date), href: `/team/${r.oneOnOne.memberId}/records?period=all&open=oneOnOne:${r.oneOnOne.id}` }
  }
  if (r.feedback && !r.feedback.deletedAt && canSee(r.feedback.visibility)) {
    return { kind: "feedback", label: dm(r.feedback.date), href: `/team/${r.feedback.memberId}/records?period=all&open=feedback:${r.feedback.id}` }
  }
  if (r.daily) return { kind: "daily", label: dm(r.daily.date), href: `/dailies/${r.daily.id}` }
  return null
}

function toRow(r: RawRow, ctx: TeamContext, now: Date, t: AlertThresholds): WatchRow {
  return {
    id: r.id,
    title: r.title,
    context: r.context,
    heat: r.heat,
    status: r.status,
    origin: r.origin,
    visibility: r.visibility,
    member: r.member,
    central: r.central,
    createdAt: r.createdAt,
    lastReviewedAt: r.lastReviewedAt,
    heatChangedAt: r.heatChangedAt,
    reviewCount: r.reviewCount,
    resolvedAt: r.resolvedAt,
    resolutionNote: r.resolutionNote,
    updatedAt: r.updatedAt,
    link: linkOf(r, ctx),
    review: reviewState(r, now, t),
    dueDate: r.dueDate,
    // Só observação ativa tem urgência; resolvida e arquivada ficam "em dia".
    urgency: r.status === "ACTIVE" ? watchUrgency(r, now, t) : { rank: 3, severity: "neutral", strong: false, daysToDue: null },
    coldHighDays: coldHighDays(r, now, t),
    ...gutFields(r),
    needsDecisionAt: r.needsDecisionAt,
    rank: null,
    tickets: r.tickets.map((t) => ({ id: t.id, kind: t.kind, ref: t.ticketRef, url: t.ticketUrl })),
    ...agreementCounts(r),
  }
}

function gutFields(r: RawRow): Pick<WatchRow, "gut" | "gutScore" | "gutSuggestion"> {
  const gut = gutOf(r)
  const score = gutScore(gut)
  return { gut, gutScore: score, gutSuggestion: r.status === "ACTIVE" ? gutSuggestion(r.heat, score) : null }
}



/** Combinados da observação: os ligados mais o de origem (sem contar duas vezes). */
function agreementCounts(r: RawRow): { agreementCount: number; openAgreementCount: number } {
  const linked = r.agreements.filter((a) => a.id !== r.agreement?.id)
  const open = linked.filter((a) => a.status === "OPEN" || a.status === "IN_PROGRESS").length
  return { agreementCount: linked.length + (r.agreement ? 1 : 0), openAgreementCount: open }
}

function filterWhere(filters: Pick<WatchFilters, "heat" | "memberId" | "central" | "origin">): Prisma.WatchItemWhereInput {
  return {
    ...(filters.heat ? { heat: filters.heat } : {}),
    ...(filters.memberId ? { memberId: filters.memberId } : {}),
    ...(filters.central ? { centralId: filters.central === "none" ? null : filters.central } : {}),
    ...(filters.origin ? { origin: filters.origin } : {}),
  }
}

export type WatchCounts = Record<WatchTab, number>

/**
 * A lista da aba e as contagens de todas as abas (uma consulta). Ativas e
 * "sem revisão": por grau (alto primeiro) e, dentro, o mais esquecido no topo;
 * resolvidas e arquivadas: mais recentes primeiro.
 */
export async function listWatchItems(ctx: TeamContext, filters: WatchFilters, t: AlertThresholds, now = new Date()) {
  const rows = await db.watchItem.findMany({
    where: { ...scopeWhere(ctx), ...filterWhere(filters), ...visibilityFilter(ctx) },
    select: rowSelect,
  })
  const all = rows.map((r) => toRow(r, ctx, now, t))
  const inTab = (r: WatchRow, tab: WatchTab) =>
    tab === "all"
      ? true
      : tab === "active"
        ? r.status === "ACTIVE"
        : tab === "unreviewed"
          ? r.status === "ACTIVE" && r.review.status !== "ok"
          : tab === "resolved"
            ? r.status === "RESOLVED"
            : r.status === "ARCHIVED"
  const counts = Object.fromEntries((["active", "unreviewed", "resolved", "archived", "all"] as const).map((tab) => [tab, all.filter((r) => inTab(r, tab)).length])) as WatchCounts
  const list = all.filter((r) => inTab(r, filters.tab))
  if (filters.tab === "resolved" || filters.tab === "archived") list.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
  else {
    // C26: ativas pelo grau e, dentro dele, pelo GUT (empate: urgência, C22); as outras no fim.
    const active = rankActive(list.filter((r) => r.status === "ACTIVE"))
    const rest = list.filter((r) => r.status !== "ACTIVE").sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
    return { rows: [...active, ...rest], counts }
  }
  return { rows: list, counts }
}

export interface WatchAgreement {
  id: string
  title: string
  status: AgreementStatus
  dueDate: Date
  member: string
  open: boolean
  deadline: DeadlineSeverity
  /** O combinado de onde a observação nasceu. */
  origin: boolean
}

export interface WatchDetail extends WatchRow {
  createdBy: string
  reviews: { id: string; reviewedAt: Date; note: string | null; heatBefore: WatchHeat; heatAfter: WatchHeat; gutBefore: number | null; gutAfter: number | null; author: string }[]
  /** C7: combinados que tratam a observação — abertos primeiro, por prazo. */
  agreements: WatchAgreement[]
}

/** Uma observação com o histórico completo de revisões, em ordem cronológica. */
export async function getWatchItem(ctx: TeamContext, id: string, t: AlertThresholds, now = new Date()): Promise<WatchDetail | null> {
  const r = await db.watchItem.findFirst({
    where: { id, ...scopeWhere(ctx), ...visibilityFilter(ctx) },
    select: {
      ...rowSelect,
      createdBy: { select: { name: true } },
      reviews: {
        orderBy: { reviewedAt: "asc" },
        select: { id: true, reviewedAt: true, note: true, heatBefore: true, heatAfter: true, gutBefore: true, gutAfter: true, author: { select: { name: true } } },
      },
    },
  })
  if (!r) return null
  const { createdBy, reviews, ...raw } = r
  const originId = raw.agreement?.id ?? null
  const today = todayBusinessDate()
  const rows = await db.agreement.findMany({
    where: { ...teamScope(ctx), deletedAt: null, OR: [{ watchItemId: id }, ...(originId ? [{ id: originId }] : [])] },
    select: { id: true, title: true, status: true, dueDate: true, member: { select: { preferredName: true } } },
  })
  const agreements = rows
    .map((a) => {
      const open = a.status === "OPEN" || a.status === "IN_PROGRESS"
      return {
        id: a.id,
        title: a.title,
        status: a.status,
        dueDate: a.dueDate,
        member: a.member.preferredName,
        open,
        deadline: open ? deadlineSeverity(a.dueDate, { today }) : deadlineSeverity(a.dueDate, { today, resolved: true }),
        origin: a.id === originId,
      }
    })
    .sort((a, b) => Number(b.open) - Number(a.open) || a.dueDate.getTime() - b.dueDate.getTime())
  return {
    ...toRow(raw, ctx, now, t),
    createdBy: createdBy.name,
    reviews: reviews.map(({ author, ...rv }) => ({ ...rv, author: author.name })),
    agreements,
  }
}

/** Observações ATIVAS por registro de origem, para o estado do WatchButton nas listas. */
export async function activeWatchByLink(ctx: TeamContext, key: Exclude<WatchLinkKey, "dailyId">, ids: string[]): Promise<Record<string, { id: string; heat: WatchHeat }>> {
  if (ids.length === 0) return {}
  const rows = await db.watchItem.findMany({
    where: { [key]: { in: ids }, ...scopeWhere(ctx), status: "ACTIVE", ...visibilityFilter(ctx) },
    select: { id: true, heat: true, agreementId: true, priorityValidationId: true, devReturnId: true, oneOnOneId: true, feedbackId: true },
  })
  return Object.fromEntries(rows.flatMap((r) => (r[key] ? [[r[key]!, { id: r.id, heat: r.heat }]] : [])))
}

/** Bloco do perfil: as ativas da pessoa, do fogo alto ao baixo, o mais esquecido primeiro. */
export async function memberWatchItems(ctx: TeamContext, memberId: string, t: AlertThresholds, now = new Date()) {
  const rows = await db.watchItem.findMany({
    where: { memberId, status: "ACTIVE", ...scopeWhere(ctx), ...visibilityFilter(ctx) },
    select: rowSelect,
  })
  return rows.map((r) => toRow(r, ctx, now, t)).sort(compareWatch)
}

/** Pessoas e centrais para os filtros de /watch. */
export async function watchFilterOptions(ctx: TeamContext) {
  const [members, centrals] = await Promise.all([
    db.teamMember.findMany({ where: { ...teamScope(ctx), status: { not: "INACTIVE" } }, orderBy: { preferredName: "asc" }, select: { id: true, preferredName: true } }),
    hasModule(ctx, MODULES.CENTRALS)
      ? db.central.findMany({ where: teamScope(ctx), orderBy: { name: "asc" }, select: { id: true, name: true, isActive: true } })
      : Promise.resolve([]),
  ])
  return { members, centrals }
}

/**
 * Bloco "Em observação" do PDF da daily: as ATIVAS que quem gera pode ler
 * (VIEWER só SHARED), com os vínculos que apontam redundância com a daily.
 */
export async function activeWatchForReport(ctx: TeamContext, t: AlertThresholds, now = new Date()): Promise<DailyReportWatch[]> {
  const rows = await db.watchItem.findMany({
    where: { ...scopeWhere(ctx), status: "ACTIVE", ...visibilityFilter(ctx) },
    select: {
      title: true,
      context: true,
      heat: true,
      status: true,
      visibility: true,
      lastReviewedAt: true,
      heatChangedAt: true,
      dueDate: true,
      agreementId: true,
      dailyId: true,
      member: { select: { id: true, preferredName: true } },
      central: { select: { name: true } },
    },
  })
  return rows.sort(compareWatch).map((r) => {
    const review = reviewState(r, now, t)
    return {
      title: r.title,
      context: r.context,
      heat: r.heat,
      visibility: r.visibility,
      member: r.member,
      central: r.central,
      agreementId: r.agreementId,
      dailyId: r.dailyId,
      lastReviewedAt: r.lastReviewedAt,
      unreviewedDays: review.status === "ok" ? null : review.daysSinceReview,
      coldHighDays: coldHighDays(r, now, t),
      dueDate: r.dueDate,
      urgency: watchUrgency(r, now, t),
    }
  })
}

/**
 * C26 — relatório de exceção para a gerência (decisão do usuário em 25/11/2026): as
 * repriorizações do dia (observação que mudou de fogo ou de GUT; chamado com prioridade
 * alterada ou devolvido, com o módulo) e os temas ativos, por fogo e, dentro dele, pelo GUT.
 * Mesma regra de visibilidade da tela (D34): o gestor lê as privadas, o VIEWER só as
 * compartilhadas — o PDF avisa quando leva privada.
 */
export async function getWatchReport(ctx: TeamContext, t: AlertThresholds, date: Date, now = new Date()): Promise<WatchReportInput> {
  const range = businessRangeInstants(date, date)
  const filters: WatchFilters = { tab: "active", heat: null, memberId: null, central: null, origin: null }
  const withValidations = hasModule(ctx, MODULES.PRIORITY_VALIDATION)
  const [{ rows }, reviews, lastNotes, validations, team] = await Promise.all([
    listWatchItems(ctx, filters, t, now),
    db.watchReview.findMany({
      where: {
        ...teamScope(ctx),
        reviewedAt: range,
        watchItem: { ...scopeWhere(ctx), ...visibilityFilter(ctx) },
      },
      orderBy: { reviewedAt: "asc" },
      select: {
        reviewedAt: true,
        note: true,
        heatBefore: true,
        heatAfter: true,
        gutBefore: true,
        gutAfter: true,
        author: { select: { name: true } },
        watchItem: { select: { id: true, title: true, heat: true, visibility: true } },
      },
    }),
    // A última atualização em texto de cada observação ativa (o "como está").
    db.watchReview.findMany({
      where: { ...teamScope(ctx), note: { not: null }, watchItem: { ...scopeWhere(ctx), status: "ACTIVE", ...visibilityFilter(ctx) } },
      orderBy: { reviewedAt: "desc" },
      distinct: ["watchItemId"],
      select: { watchItemId: true, note: true, reviewedAt: true },
    }),
    withValidations
      ? db.priorityValidation.findMany({
          where: { ...teamScope(ctx), deletedAt: null, validatedAt: range, outcome: { not: "MAINTAINED" } },
          orderBy: { validatedAt: "asc" },
          select: {
            ticketRef: true,
            outcome: true,
            reasonOther: true,
            note: true,
            member: { select: { preferredName: true } },
            central: { select: { name: true } },
            analystPriority: { select: { label: true } },
            supervisorPriority: { select: { label: true } },
            reason: { select: { label: true } },
          },
        })
      : Promise.resolve(null),
    db.team.findFirst({ where: { id: ctx.teamId }, select: { name: true } }),
  ])
  const notes = new Map(lastNotes.map((n) => [n.watchItemId, { note: n.note!, at: n.reviewedAt }]))
  return {
    teamName: team?.name ?? "",
    date,
    items: rows.map((r) => ({
      id: r.id,
      title: r.title,
      context: r.context,
      heat: r.heat,
      rank: r.rank,
      visibility: r.visibility,
      subject: r.member?.preferredName ?? r.central?.name ?? null,
      central: r.member && r.central ? r.central.name : null,
      gut: r.gut,
      gutScore: r.gutScore,
      gutSuggestion: r.gutSuggestion,
      dueDate: r.dueDate,
      urgency: r.urgency,
      openAgreements: r.openAgreementCount,
      needsDecisionAt: r.needsDecisionAt,
      tickets: r.tickets.map((t) => ({ kind: t.kind, ref: t.ref })),
      lastUpdate: notes.get(r.id) ?? null,
    })),
    watchChanges: reviews
      .filter((rv) => rv.heatBefore !== rv.heatAfter || rv.gutBefore !== rv.gutAfter)
      .map((rv) => ({
        title: rv.watchItem.title,
        heat: rv.watchItem.heat,
        visibility: rv.watchItem.visibility,
        heatBefore: rv.heatBefore,
        heatAfter: rv.heatAfter,
        gutBefore: rv.gutBefore,
        gutAfter: rv.gutAfter,
        note: rv.note,
        author: rv.author.name,
        at: rv.reviewedAt,
      })),
    ticketChanges: validations?.map((v) => ({
      ticketRef: v.ticketRef,
      outcome: v.outcome,
      member: v.member.preferredName,
      central: v.central?.name ?? null,
      from: v.analystPriority.label,
      to: v.supervisorPriority?.label ?? null,
      reason: v.reasonOther?.trim() || v.reason?.label || null,
      note: v.note,
    })) ?? null,
  }
}
