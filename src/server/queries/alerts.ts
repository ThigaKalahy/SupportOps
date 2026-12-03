import type { MemberStatus } from "@prisma/client"

import { COUNTS_FOR_ADHERENCE, trendWindows } from "../../lib/adherence.ts"
import { lockCutoff } from "../../lib/daily-lock.ts"
import type { AlertThresholds } from "../../lib/alert-thresholds.ts"
import { DEV_RETURN_ALERTS } from "../../lib/dev-returns.ts"
import { feedbackFollowUp } from "../../lib/follow-up.ts"
import { MODULES } from "../../lib/modules.ts"

import { db } from "../db.ts"
import { hasModule, teamScope, type TeamContext } from "../scope.ts"
import { visibilityFilter } from "../visibility.ts"

import { getReadinessRows, type ReadinessRow } from "./development.ts"
import { vacationCovering } from "../../lib/vacations.ts"

/**
 * Fatos do motor de alertas (src/server/alerts.ts), lidos de uma vez para o
 * time inteiro — nada de N+1 por pessoa. Toda leitura de 1:1, feedback e
 * timeline passa por visibilityFilter: para o VIEWER, só o que é
 * compartilhado conta (um 1:1 privado não "resolve" um alerta que ele vê).
 */

export interface AlertMember {
  id: string
  preferredName: string
  fullName: string
  status: MemberStatus
  joinedAt: Date
  seniorityKey: string
  seniorityLabel: string
  lastOneOnOne: Date | null
  /** Último registro de qualquer tipo na timeline (visível para quem consulta). */
  lastRecordAt: Date | null
}

export interface AlertAgreement {
  id: string
  memberId: string
  title: string
  dueDate: Date
  reschedules: number
}

export interface AlertPlan {
  id: string
  memberId: string
  objective: string
  startedAt: Date
  lastReviewedAt: Date | null
}

export interface AlertFollowUp {
  id: string
  memberId: string
  behavior: string
  followUpAt: Date
}

export interface AlertWindows {
  current: { due: number; onTime: number }
  previous: { due: number; onTime: number }
}

export interface AlertFacts {
  members: AlertMember[]
  /** Abertos que vencem até hoje + dueSoonDays, ou com reagendamentos de crônico. */
  agreements: AlertAgreement[]
  plans: AlertPlan[]
  /** Follow-ups de feedback vencidos e ainda pendentes (sem 1:1 ou feedback na data ou depois). */
  followUps: AlertFollowUp[]
  adherence: Map<string, AlertWindows>
  /** Data da daily mais recente do time (null se nunca houve). */
  lastDaily: Date | null
  /** Prontidão (P14) — o alerta informativo usa só quem já atende a TODA a próxima senioridade. */
  readiness: ReadinessRow[]
  /** Devoluções do desenvolvimento (P20): as da janela de recorrência e todas ainda sem reenvio. */
  devReturns: AlertDevReturn[]
  /** Observações ATIVAS visíveis para quem consulta (P21; VIEWER só SHARED — D25). */
  watchItems: AlertWatchItem[]
  /** P26: o que vem do portal do colaborador. Opcional para os fatos montados à mão nos testes. */
  memberPortal?: AlertMemberPortal
}

export interface AlertMemberPortal {
  /** Propostas PENDING e quantas dailies registradas passaram por elas desde que foram feitas. */
  proposals: { id: string; memberId: string; title: string; createdAt: Date; dailiesSince: number }[]
  /** Dailies abertas (DRAFT) há mais de 4 horas — já não travam o portal. */
  staleDrafts: { id: string; date: Date; openedAt: Date }[]
  /** Desfechos registrados diferentes do relato, por pessoa, nos últimos 60 dias (só para o gestor). */
  diverged: Map<string, number>
}

/** P26: janela do alerta de relato ajustado. */
export const DIVERGED_WINDOW_DAYS = 60

export interface AlertWatchItem {
  id: string
  memberId: string | null
  title: string
  heat: "HIGH" | "MEDIUM" | "LOW"
  createdAt: Date
  lastReviewedAt: Date
  heatChangedAt: Date
  reviewCount: number
  /** C22: prazo para resolver (nulo = sem prazo). */
  dueDate?: Date | null
}

export interface AlertDevReturn {
  id: string
  memberId: string
  ticketRef: string
  /** Datas de negócio. */
  returnedAt: Date
  resolvedAt: Date | null
  reasonId: string
  reasonLabel: string
  category: "ANALYST" | "PROCESS"
}

const OPEN = ["OPEN", "IN_PROGRESS"] as const

/** Follow-ups mais antigos que isso não viram alerta: já viraram outra conversa (ou nenhuma). */
const FOLLOW_UP_HORIZON_DAYS = 120

function addDays(date: Date, days: number): Date {
  const d = new Date(date)
  d.setUTCDate(d.getUTCDate() + days)
  return d
}

/** Fatos de UM time — o do contexto. O motor nunca olha mais de um time numa chamada. */
export async function getAlertFacts(ctx: TeamContext, today: Date, t: AlertThresholds): Promise<AlertFacts> {
  const scope = teamScope(ctx)
  // C25: lugar de gestor fica fora dos alertas (os combinados dele estão no bloco "Seus combinados").
  const people = { status: { not: "INACTIVE" as const }, managerUserId: null }
  const windows = trendWindows(today)

  const recurringFrom = addDays(today, -(DEV_RETURN_ALERTS.recurringWindowDays - 1))
  const [members, lastOneOnOnes, lastRecords, agreements, plans, feedbacks, conversations, adherenceRows, lastDaily, readiness, devReturns, watchItems] =
    await Promise.all([
      db.teamMember.findMany({
        where: { ...scope, ...people },
        orderBy: { preferredName: "asc" },
        select: {
          id: true,
          preferredName: true,
          fullName: true,
          status: true,
          joinedAt: true,
          seniority: { select: { key: true, label: true } },
          // C4: férias cobrindo hoje → tratado como afastado (derivado, D9).
          vacations: { where: vacationCovering(ctx.teamId, today), select: { id: true }, take: 1 },
        },
      }),
      db.oneOnOne.groupBy({ by: ["memberId"], where: { ...scope, member: people, ...visibilityFilter(ctx) }, _max: { date: true } }),
      db.timelineEvent.groupBy({ by: ["memberId"], where: { ...scope, member: people, ...visibilityFilter(ctx) }, _max: { occurredAt: true } }),
      db.agreement.findMany({
        where: { ...scope, member: people, status: { in: [...OPEN] } },
        select: {
          id: true,
          memberId: true,
          title: true,
          dueDate: true,
          _count: { select: { checkins: { where: { newDueDate: { not: null } } } } },
        },
        orderBy: { dueDate: "asc" },
      }),
      db.developmentPlan.findMany({
        where: { ...scope, member: people, status: "ACTIVE" },
        select: { id: true, memberId: true, objective: true, startedAt: true, lastReviewedAt: true },
      }),
      db.feedback.findMany({
        where: {
          ...scope,
          member: people,
          ...visibilityFilter(ctx),
          followUpAt: { lt: today, gte: addDays(today, -FOLLOW_UP_HORIZON_DAYS) },
        },
        select: { id: true, memberId: true, behavior: true, followUpAt: true },
      }),
      // Conversas que podem encerrar um follow-up (1:1 e feedback no horizonte), só as visíveis.
      Promise.all([
        db.oneOnOne.findMany({
          where: { ...scope, member: people, ...visibilityFilter(ctx), date: { gte: addDays(today, -FOLLOW_UP_HORIZON_DAYS) } },
          select: { id: true, memberId: true, date: true },
        }),
        db.feedback.findMany({
          where: { ...scope, member: people, ...visibilityFilter(ctx), date: { gte: addDays(today, -FOLLOW_UP_HORIZON_DAYS) } },
          select: { id: true, memberId: true, date: true },
        }),
      ]),
      db.agreement.findMany({
        // C32: "Não necessário" fica fora do cumprimento.
        where: { ...scope, member: people, originalDueDate: { gte: windows.previous.from, lte: windows.current.to }, ...COUNTS_FOR_ADHERENCE },
        select: { memberId: true, status: true, originalDueDate: true, completedAt: true },
      }),
      db.daily.findFirst({
        where: { ...scope, status: "CLOSED" },
        orderBy: { date: "desc" },
        select: { date: true },
      }),
      getReadinessRows(ctx),
      // Módulo de devoluções desligado (D32): os alertas dele não existem.
      !hasModule(ctx, MODULES.DEV_RETURNS) ? Promise.resolve([]) : db.devReturn.findMany({
        where: { ...scope, member: people, OR: [{ returnedAt: { gte: recurringFrom } }, { resolvedAt: null }] },
        select: {
          id: true,
          memberId: true,
          ticketRef: true,
          returnedAt: true,
          resolvedAt: true,
          reason: { select: { id: true, label: true, category: true } },
        },
      }),
      db.watchItem.findMany({
        where: {
          ...scope,
          status: "ACTIVE",
          OR: [{ memberId: null }, { member: people }],
          ...visibilityFilter(ctx),
        },
        select: { id: true, memberId: true, title: true, heat: true, createdAt: true, lastReviewedAt: true, heatChangedAt: true, reviewCount: true, dueDate: true },
      }),
    ])

  const oneOnOneBy = new Map(lastOneOnOnes.map((r) => [r.memberId, r._max.date]))
  const recordBy = new Map(lastRecords.map((r) => [r.memberId, r._max.occurredAt]))
  const dueSoonLimit = addDays(today, t.dueSoonDays)

  const [ones, fbs] = conversations
  const talks = new Map<string, { id: string; kind: "oneOnOne" | "feedback"; date: Date }[]>()
  for (const o of ones) talks.set(o.memberId, [...(talks.get(o.memberId) ?? []), { id: o.id, kind: "oneOnOne", date: o.date }])
  for (const f of fbs) talks.set(f.memberId, [...(talks.get(f.memberId) ?? []), { id: f.id, kind: "feedback", date: f.date }])

  // Mesmas regras de src/lib/adherence.ts (isDue/isOnTime) para as duas janelas da tendência.
  const adherence = new Map<string, AlertWindows>()
  for (const a of adherenceRows) {
    const open = a.status === "OPEN" || a.status === "IN_PROGRESS"
    if (open && a.originalDueDate.getTime() >= today.getTime()) continue
    const w = adherence.get(a.memberId) ?? { current: { due: 0, onTime: 0 }, previous: { due: 0, onTime: 0 } }
    const bucket = a.originalDueDate.getTime() >= windows.current.from.getTime() ? w.current : w.previous
    bucket.due++
    if (a.status === "DONE" && a.completedAt && a.completedAt.getTime() <= a.originalDueDate.getTime()) bucket.onTime++
    adherence.set(a.memberId, w)
  }

  return {
    members: members.map((m) => ({
      id: m.id,
      preferredName: m.preferredName,
      fullName: m.fullName,
      status: m.vacations.length > 0 ? ("ON_LEAVE" as const) : m.status,
      joinedAt: m.joinedAt,
      seniorityKey: m.seniority.key,
      seniorityLabel: m.seniority.label,
      lastOneOnOne: oneOnOneBy.get(m.id) ?? null,
      lastRecordAt: recordBy.get(m.id) ?? null,
    })),
    agreements: agreements
      .map((a) => ({ id: a.id, memberId: a.memberId, title: a.title, dueDate: a.dueDate, reschedules: a._count.checkins }))
      .filter((a) => a.dueDate.getTime() <= dueSoonLimit.getTime() || a.reschedules >= t.chronicReschedules),
    plans,
    followUps: feedbacks.flatMap((f) => {
      if (!f.followUpAt) return []
      const state = feedbackFollowUp({ id: f.id, followUpAt: f.followUpAt }, talks.get(f.memberId) ?? [], today)
      return state.status === "pending" ? [{ id: f.id, memberId: f.memberId, behavior: f.behavior, followUpAt: f.followUpAt }] : []
    }),
    adherence,
    lastDaily: lastDaily?.date ?? null,
    readiness: readiness.rows,
    devReturns: devReturns.map((r) => ({
      id: r.id,
      memberId: r.memberId,
      ticketRef: r.ticketRef,
      returnedAt: r.returnedAt,
      resolvedAt: r.resolvedAt,
      reasonId: r.reason.id,
      reasonLabel: r.reason.label,
      category: r.reason.category,
    })),
    watchItems,
    memberPortal: await getMemberPortalFacts(ctx, today),
  }
}

/**
 * P26 — fatos do portal do colaborador para o motor de alertas. O ajuste de relato só
 * é lido para quem gerencia o time: é assunto de 1:1, não de placar.
 */
async function getMemberPortalFacts(ctx: TeamContext, today: Date): Promise<AlertMemberPortal> {
  const scope = teamScope(ctx)
  const since = new Date(today)
  since.setUTCDate(since.getUTCDate() - DIVERGED_WINDOW_DAYS)
  const [proposals, closedDailies, staleDrafts, diverged] = await Promise.all([
    db.memberProposal.findMany({
      where: { ...scope, status: "PENDING", member: { deletedAt: null } },
      select: { id: true, memberId: true, title: true, createdAt: true },
    }),
    db.daily.findMany({ where: { ...scope, status: "CLOSED" }, orderBy: { createdAt: "desc" }, take: 60, select: { createdAt: true } }),
    db.daily.findMany({
      where: { ...scope, status: "DRAFT", openedAt: { lt: lockCutoff() } },
      select: { id: true, date: true, openedAt: true },
    }),
    ctx.level === "MANAGER"
      ? db.agreementCheckin.findMany({
          where: { ...scope, divergedFromSelfReport: true, daily: { date: { gte: since, lte: today } } },
          select: { agreement: { select: { memberId: true } } },
        })
      : Promise.resolve([]),
  ])
  const divergedBy = new Map<string, number>()
  for (const c of diverged) divergedBy.set(c.agreement.memberId, (divergedBy.get(c.agreement.memberId) ?? 0) + 1)
  return {
    proposals: proposals.map((p) => ({ ...p, dailiesSince: closedDailies.filter((d) => d.createdAt > p.createdAt).length })),
    staleDrafts: staleDrafts.flatMap((d) => (d.openedAt ? [{ id: d.id, date: d.date, openedAt: d.openedAt }] : [])),
    diverged: divergedBy,
  }
}
