import { z } from "zod"

import { labels } from "../labels.ts"
import { parseDisplayDate, todayBusinessDate } from "../dates.ts"
import { WATCH_HEATS, WATCH_ORIGINS } from "../watch.ts"

import { optionalText } from "./fields.ts"

/**
 * Em observação (P21). Só título e grau são obrigatórios; todos os vínculos
 * são opcionais (D24). Resolver exige texto (D27); revisar também, desde o C5
 * (decisão do usuário em 13/10/2026: a nota de cada revisão é o histórico da
 * evolução do tema). Antes: revisar não exigia (exigir texto
 * faria parar de revisar).
 */

const v = labels.validation
const W = labels.watch

const link = z.string().max(40).default("")

/**
 * C22: prazo para resolver, "DD/MM/AAAA". Ausente = o servidor sugere pelo grau; vazio = sem
 * prazo. Nunca no passado (o banco leva sábado, domingo e feriado para o próximo dia útil).
 */
const dueDate = z
  .string()
  .trim()
  .max(10)
  .optional()
  .refine((value) => !value || parseDisplayDate(value) !== null, v.date)
  .refine((value) => !value || (parseDisplayDate(value) ?? todayBusinessDate()) >= todayBusinessDate(), W.due.pastNotAllowed)

export const createWatchSchema = z.object({
  title: z.string().trim().min(1, W.validation.title).max(160, v.tooLong),
  heat: z.enum(WATCH_HEATS),
  context: optionalText(1000).default(""),
  dueDate,
  origin: z.enum(WATCH_ORIGINS),
  memberId: link,
  centralId: link,
  agreementId: link,
  dailyId: link,
  priorityValidationId: link,
  devReturnId: link,
  oneOnOneId: link,
  feedbackId: link,
})

export type CreateWatchInput = z.input<typeof createWatchSchema>

export const watchRefSchema = z.object({ id: z.string().min(1) })

export const reviewWatchSchema = z.object({
  id: z.string().min(1),
  note: z.string().trim().min(3, W.reviewForm.required).max(1000, v.tooLong),
})

export const heatWatchSchema = z.object({ id: z.string().min(1), direction: z.enum(["up", "down"]) })

/** C26: marcar "precisa de decisão gerencial", ou registrar a decisão tomada (texto obrigatório). */
export const decisionWatchSchema = z.union([
  z.object({ id: z.string().min(1), needed: z.literal(true) }),
  z.object({ id: z.string().min(1), needed: z.literal(false), note: z.string().trim().min(3, W.decision.required).max(1000, v.tooLong) }),
])

/** C26: GUT de 1 a 5 em cada dimensão, ou `clear` para tirar; o porquê é opcional. */
const gutValue = z.coerce.number().int().min(1).max(5)
export const gutWatchSchema = z.union([
  z.object({ id: z.string().min(1), clear: z.literal(true) }),
  z.object({
    id: z.string().min(1),
    gravity: gutValue,
    urgency: gutValue,
    trend: gutValue,
    note: z.string().trim().max(500, v.tooLong).optional().default(""),
  }),
])

export const resolveWatchSchema = z.object({
  id: z.string().min(1),
  note: z.string().trim().min(3, W.resolveForm.required).max(1000, v.tooLong),
})

/** Editar o texto de uma observação ativa (C4): título e contexto. Grau, vínculos e visibilidade têm ações próprias. */
export const editWatchSchema = z.object({
  id: z.string().min(1),
  title: z.string().trim().min(1, W.validation.title).max(160, v.tooLong),
  context: optionalText(1000).default(""),
  /** Central/cliente (C7): ausente = não mexe; "" = tira; id = troca. */
  centralId: z.string().max(40).optional(),
  /** C22: ausente = não mexe; "" = tira o prazo. Estender exige `dueReason`. */
  dueDate,
  dueReason: z.string().trim().max(300, v.tooLong).default(""),
})

/** C27: chamado do Desk ligado à observação — o link colado ou o número. */
export const WATCH_TICKET_KINDS = ["INTERNAL", "CLIENT"] as const
export const addWatchTicketSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(WATCH_TICKET_KINDS),
  value: z.string().trim().min(1, W.tickets.invalid).max(500, v.tooLong),
})
export const removeWatchTicketSchema = z.object({ ticketId: z.string().min(1).max(40) })

export const visibilityWatchSchema = z.object({ id: z.string().min(1), visibility: z.enum(["PRIVATE", "SHARED"]) })

/** Observações criadas num formulário ainda não salvo (daily, 1:1, feedback, combinado): ligadas ao salvar. */
export const pendingWatchIds = z.array(z.string().min(1).max(40)).max(50).default([])

/** Os ids pendentes que vieram junto do input de um formulário (fora do schema dele); inválido vira lista vazia. */
export function pendingWatchIdsOf(input: unknown): string[] {
  if (typeof input !== "object" || input === null || !("watchIds" in input)) return []
  const parsed = pendingWatchIds.safeParse((input as { watchIds: unknown }).watchIds)
  return parsed.success ? parsed.data : []
}
