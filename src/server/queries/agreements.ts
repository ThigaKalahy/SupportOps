import type { AgreementOrigin, AgreementPriority, AgreementStatus, CheckinOutcome, BlockerCategory } from "@prisma/client"

import {
  createdSince,
  DUE_SOON_DAYS,
  type AgreementFilters,
  type AgreementView,
} from "../../lib/agreement-filters.ts"
import { centralWhere } from "../../lib/centrals.ts"
import { businessDaysBetween, todayBusinessDate } from "../../lib/dates.ts"
import { labels } from "../../lib/labels.ts"
import { withManagerSeats } from "../../lib/manager-seats.ts"
import { deadlineSeverity, type DeadlineSeverity } from "../../lib/severity.ts"
import { db } from "../db.ts"
import { MODULES } from "../../lib/modules.ts"
import { hasModule, teamScope, type TeamContext } from "../scope.ts"
import { visibilityFilter } from "../visibility.ts"

/**
 * Leituras de combinados. Combinado não tem visibilidade própria (não é
 * registro privado), mas segue o escopo de time (teamScope, D30).
 *
 * A central busca os combinados que passam pelos filtros (menos a aba) em UMA
 * consulta e reparte em memória: assim cada aba mostra a sua contagem sem
 * consultas extras. O volume é de dezenas por mês — não justifica paginação.
 */

export interface AgreementRow {
  id: string
  title: string
  member: { id: string; preferredName: string; fullName: string; seniorityLabel: string }
  origin: AgreementOrigin
  createdAt: Date
  originalDueDate: Date
  dueDate: Date
  priority: AgreementPriority
  status: AgreementStatus
  completedAt: Date | null
  /** Central de atendimento (P19); null = sem central informada. */
  central: { id: string; name: string } | null
  /** Quantas vezes o prazo foi movido (checkins com novo prazo). */
  reschedules: number
  open: boolean
  /** Severidade do prazo; combinado encerrado é "resolved". */
  deadline: DeadlineSeverity
}

export type AgreementCounts = Record<AgreementView, number>

function inView(row: AgreementRow, view: AgreementView): boolean {
  const days = row.deadline.daysUntilDue
  if (view === "all") return true
  if (view === "done") return row.status === "DONE"
  if (!row.open) return false
  if (view === "open") return true
  if (view === "overdue") return days !== null && days < 0
  return days !== null && days >= 0 && days <= DUE_SOON_DAYS
}

/**
 * Ordem padrão: abertos primeiro, por prazo (vencidos, depois vencendo, depois
 * o resto); encerrados depois, do mais recente para o mais antigo.
 */
function compare(a: AgreementRow, b: AgreementRow): number {
  if (a.open !== b.open) return a.open ? -1 : 1
  if (a.open) return a.dueDate.getTime() - b.dueDate.getTime() || a.createdAt.getTime() - b.createdAt.getTime()
  const closedA = (a.completedAt ?? a.createdAt).getTime()
  const closedB = (b.completedAt ?? b.createdAt).getTime()
  return closedB - closedA
}

export async function listAgreements(
  ctx: TeamContext,
  filters: AgreementFilters,
): Promise<{ rows: AgreementRow[]; counts: AgreementCounts }> {
  const since = createdSince(filters.created)
  const agreements = await db.agreement.findMany({
    where: {
      ...teamScope(ctx),
      ...(filters.seniority ? { member: { seniority: { key: filters.seniority } } } : {}),
      ...(filters.memberId ? { memberId: filters.memberId } : {}),
      ...(filters.origin ? { origin: filters.origin } : {}),
      ...(filters.priority ? { priority: filters.priority } : {}),
      ...centralWhere(filters.central),
      ...(since ? { createdAt: { gte: since } } : {}),
    },
    select: {
      id: true,
      title: true,
      origin: true,
      createdAt: true,
      originalDueDate: true,
      dueDate: true,
      priority: true,
      status: true,
      completedAt: true,
      central: { select: { id: true, name: true } },
      member: { select: { id: true, preferredName: true, fullName: true, managerUserId: true, seniority: { select: { label: true } } } },
      _count: { select: { checkins: { where: { newDueDate: { not: null } } } } },
    },
  })

  const today = todayBusinessDate()
  const all = agreements.map((a): AgreementRow => {
    const open = a.status === "OPEN" || a.status === "IN_PROGRESS"
    return {
      id: a.id,
      title: a.title,
      member: {
        id: a.member.id,
        preferredName: a.member.preferredName,
        fullName: a.member.fullName,
        // C25: gestor (lugar de gestor) aparece como "Gestor", sem senioridade.
        seniorityLabel: a.member.managerUserId ? labels.managerSeats.position : a.member.seniority.label,
      },
      origin: a.origin,
      createdAt: a.createdAt,
      originalDueDate: a.originalDueDate,
      dueDate: a.dueDate,
      priority: a.priority,
      status: a.status,
      completedAt: a.completedAt,
      central: a.central,
      reschedules: a._count.checkins,
      open,
      deadline: deadlineSeverity(a.dueDate, { resolved: !open, today }),
    }
  })

  const counts = Object.fromEntries(
    (["overdue", "due-soon", "open", "done", "all"] as const).map((view) => [view, all.filter((r) => inView(r, view)).length]),
  ) as AgreementCounts

  return { rows: all.filter((r) => inView(r, filters.view)).sort(compare), counts }
}

/**
 * Pessoas ativas para filtros e para o responsável do combinado. C25: com `managers`, também
 * os gestores do time (lugar de gestor, `isManager`), depois das pessoas — só onde se escolhe
 * ou filtra o responsável de um combinado.
 */
export async function listAgreementMembers(ctx: TeamContext, { managers = false }: { managers?: boolean } = {}) {
  const members = await db.teamMember.findMany({
    where: { ...teamScope(ctx), ...(managers ? withManagerSeats : {}), status: { not: "INACTIVE" } },
    orderBy: { preferredName: "asc" },
    select: { id: true, preferredName: true, managerUserId: true, seniority: { select: { key: true, label: true, order: true } } },
  })
  return members
    .map((m) => ({ id: m.id, preferredName: m.preferredName, seniorityKey: m.seniority.key, isManager: m.managerUserId !== null }))
    .sort((a, b) => Number(a.isManager) - Number(b.isManager))
}

export type AgreementMemberOption = Awaited<ReturnType<typeof listAgreementMembers>>[number]

export interface AgreementCheckinRow {
  id: string
  dailyDate: Date
  outcome: CheckinOutcome
  blockerText: string | null
  blockerReason: { label: string; category: BlockerCategory } | null
  newDueDate: Date | null
  author: string
}

/** Combinado com o histórico completo de revisões, em ordem cronológica. */
export async function getAgreementDetail(ctx: TeamContext, id: string) {
  const agreement = await db.agreement.findFirst({
    where: { ...teamScope(ctx), id },
    include: {
      member: { select: { id: true, preferredName: true, fullName: true, managerUserId: true } },
      author: { select: { name: true } },
      sourceDaily: { select: { id: true, date: true } },
      replaces: { select: { id: true, title: true, status: true } },
      replacedBy: { select: { id: true, title: true, status: true } },
      checkins: {
        orderBy: [{ daily: { date: "asc" } }, { createdAt: "asc" }],
        select: {
          id: true,
          outcome: true,
          blockerText: true,
          newDueDate: true,
          daily: { select: { date: true } },
          blockerReason: { select: { label: true, category: true } },
          author: { select: { name: true } },
        },
      },
      // C4: trocas de responsável, em ordem.
      transfers: {
        where: teamScope(ctx),
        orderBy: { transferredAt: "asc" },
        select: {
          id: true,
          reason: true,
          transferredAt: true,
          fromMember: { select: { preferredName: true } },
          toMember: { select: { preferredName: true } },
          author: { select: { name: true } },
        },
      },
    },
  })
  if (!agreement) return null
  // O caso por trás: a observação ligada (C7) ou a que nasceu deste combinado.
  const watch = !hasModule(ctx, MODULES.AGREEMENT_WHY) ? null : await db.watchItem.findFirst({
    where: {
      ...teamScope(ctx),
      deletedAt: null,
      ...visibilityFilter(ctx),
      OR: [...(agreement.watchItemId ? [{ id: agreement.watchItemId }] : []), { agreementId: agreement.id }],
    },
    orderBy: [{ status: "asc" }, { createdAt: "desc" }],
    select: { id: true, title: true, status: true },
  })
  const open = agreement.status === "OPEN" || agreement.status === "IN_PROGRESS"
  const today = todayBusinessDate()
  const checkins: AgreementCheckinRow[] = agreement.checkins.map((c) => ({
    id: c.id,
    dailyDate: c.daily.date,
    outcome: c.outcome,
    blockerText: c.blockerText,
    blockerReason: c.blockerReason,
    newDueDate: c.newDueDate,
    author: c.author.name,
  }))
  return {
    id: agreement.id,
    title: agreement.title,
    description: agreement.description,
    member: agreement.member,
    centralId: agreement.centralId,
    watch,
    origin: agreement.origin,
    sourceDaily: agreement.sourceDaily,
    createdAt: agreement.createdAt,
    originalDueDate: agreement.originalDueDate,
    dueDate: agreement.dueDate,
    priority: agreement.priority,
    status: agreement.status,
    completedAt: agreement.completedAt,
    outcome: agreement.outcome,
    author: agreement.author.name,
    replaces: agreement.replaces,
    replacedBy: agreement.replacedBy,
    open,
    deadline: deadlineSeverity(agreement.dueDate, { resolved: !open, today }),
    /** Dias entre o prazo original e o atual (arrasto acumulado). */
    slipDays: businessDaysBetween(agreement.originalDueDate, agreement.dueDate),
    reschedules: checkins.filter((c) => c.newDueDate !== null).length,
    checkins,
    transfers: agreement.transfers.map((t) => ({
      id: t.id,
      at: t.transferredAt,
      from: t.fromMember.preferredName,
      to: t.toMember.preferredName,
      reason: t.reason,
      author: t.author.name,
    })),
  }
}

export type AgreementDetail = NonNullable<Awaited<ReturnType<typeof getAgreementDetail>>>

export const MY_AGREEMENTS_LIMIT = 8

/**
 * C25 — "Seus combinados" na home do gestor: os combinados em aberto de quem está logado, no
 * time ativo. O responsável é o lugar de gestor dele (`managerUserId`) ou, quando o gestor
 * também é pessoa do time, a própria pessoa (`userId`). Sem nenhum dos dois, null (o bloco
 * não aparece). Prazo mais próximo primeiro, com a severidade graduada.
 */
export async function getMyAgreements(ctx: TeamContext, today = todayBusinessDate(), limit = MY_AGREEMENTS_LIMIT) {
  const owner = await db.teamMember.findFirst({
    where: { ...teamScope(ctx), ...withManagerSeats, status: { not: "INACTIVE" }, OR: [{ managerUserId: ctx.userId }, { userId: ctx.userId }] },
    // Pessoa do time vem antes do lugar de gestor (quem é as duas coisas recebe como pessoa).
    orderBy: { managerUserId: { sort: "asc", nulls: "first" } },
    select: { id: true, userId: true, status: true },
  })
  if (!owner) return null
  const where = { ...teamScope(ctx), memberId: owner.id, status: { in: ["OPEN" as const, "IN_PROGRESS" as const] } }
  const [rows, total] = await Promise.all([
    db.agreement.findMany({
      where,
      orderBy: [{ dueDate: "asc" }, { createdAt: "asc" }],
      take: limit,
      select: { id: true, title: true, dueDate: true, central: { select: { name: true } } },
    }),
    db.agreement.count({ where }),
  ])
  return {
    memberId: owner.id,
    /** C27: o gestor é pessoa ATIVA do time — tem a pré-daily (/me) como os demais. */
    preDaily: owner.userId === ctx.userId && owner.status === "ACTIVE",
    total,
    rows: rows.map((a) => ({
      id: a.id,
      title: a.title,
      dueDate: a.dueDate,
      central: a.central?.name ?? null,
      open: true,
      deadline: deadlineSeverity(a.dueDate, { resolved: false, today }),
    })),
  }
}

export type MyAgreements = NonNullable<Awaited<ReturnType<typeof getMyAgreements>>>
