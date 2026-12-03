import { z } from "zod"

import { parseDisplayDate, todayBusinessDate } from "../dates.ts"
import { labels } from "../labels.ts"

/**
 * Escrita do colaborador (P26). O MESMO schema valida o portal (cliente) e a action.
 * Datas em "DD/MM/AAAA". O colaborador relata os próprios combinados e cria novos (C14);
 * desde o C24, passa o próprio combinado para alguém do time, com o motivo; desde o C29,
 * corrige o título e o cliente do combinado que ELA criou no portal. Nunca muda prazo nem
 * status de combinado existente.
 */

const v = labels.validation
const M = labels.memberPortal.validation

export const SELF_REPORT_OUTCOMES = ["DONE", "PARTIAL", "NOT_DONE", "NOT_NEEDED"] as const

const optionalDate = z
  .string()
  .trim()
  .default("")
  .refine((value) => value === "" || parseDisplayDate(value) !== null, v.date)

export const selfReportSchema = z
  .object({
    agreementId: z.string().min(1).max(40),
    outcome: z.enum(SELF_REPORT_OUTCOMES),
    blockerText: z.string().trim().max(300, v.tooLong).default(""),
    blockerReasonId: z.string().max(40).default(""),
    suggestedDueDate: optionalDate,
  })
  .superRefine((data, ctx) => {
    if (data.outcome !== "DONE" && data.blockerText.length < 3) {
      // C32: no "Não necessário", o texto é o porquê de não precisar mais.
      ctx.addIssue({ code: "custom", path: ["blockerText"], message: data.outcome === "NOT_NEEDED" ? M.notNeededRequired : M.blockerRequired })
    }
  })

export type SelfReportInput = z.input<typeof selfReportSchema>

/**
 * C14: combinado criado pelo próprio colaborador. Prazo vazio = hoje (D28); nunca no
 * passado. Sem prioridade e sem responsável: é sempre dele, e a prioridade é do gestor.
 */
export const ownAgreementSchema = z.object({
  title: z.string().trim().min(3, v.tooShort).max(160, v.tooLong),
  dueDate: optionalDate.refine((value) => {
    if (!value) return true
    const date = parseDisplayDate(value)
    return date !== null && date >= todayBusinessDate()
  }, M.dueInPast),
  /** Cliente (central, P19): opcional; "" = sem. Só com o módulo ligado no time. */
  centralId: z.string().max(40).default(""),
})

export type OwnAgreementInput = z.input<typeof ownAgreementSchema>

/** C16: próximo passo depois de um Feito — herda do combinado de origem; a central é trocável. */
export const nextStepSchema = ownAgreementSchema.extend({ agreementId: z.string().min(1).max(40) })

/** C29: corrigir o próprio combinado criado no portal — o que vai fazer e o cliente. Prazo não. */
export const editOwnAgreementSchema = z.object({
  agreementId: z.string().min(1).max(40),
  title: z.string().trim().min(3, v.tooShort).max(160, v.tooLong),
  centralId: z.string().max(40).default(""),
})

/** C16: central pelo nome digitado (a existente pelo nome normalizado, ou uma nova). */
export const ownCentralSchema = z.object({ name: z.string().max(240) })

export const idSchema = z.string().min(1).max(40)

/**
 * C19 — a daily conduzida pelo scrum master no portal (D46). Só o que o papel alcança:
 * desfecho (Feito — com próximo passo, C20 —, Parcial, Não feito com impeditivo, motivo e
 * novo prazo), quem faltou e os combinados de hoje. Sem nota, observação, substituição,
 * resumo ou decisões — isso fica com o gestor. As regras de data e impeditivo são as da daily.
 */
export const conductDailySchema = z.object({
  draftId: z.string().min(1).max(40),
  reviews: z
    .array(
      z.object({
        agreementId: z.string().min(1).max(40),
        outcome: z.enum(SELF_REPORT_OUTCOMES),
        blockerText: z.string().trim().max(300, v.tooLong).default(""),
        blockerReasonId: z.string().max(40).default(""),
        newDueDate: z.string().trim().max(10).default(""),
        // C20: próximo passo depois de um Feito (as regras são as da daily: título, o que mudou e prazo).
        nextTitle: z.string().trim().max(160, v.tooLong).default(""),
        nextNote: z.string().trim().max(300, v.tooLong).default(""),
        nextDueDate: z.string().trim().max(10).default(""),
        nextCentralId: z.string().max(40).default(""),
      }),
    )
    .max(300),
  absent: z.array(z.string().min(1).max(40)).max(200).default([]),
  /** C24: passar combinados para outra pessoa do time (motivo obrigatório; as regras da daily). */
  transfers: z
    .array(
      z.object({
        agreementId: z.string().min(1).max(40),
        memberId: z.string().min(1).max(40),
        reason: z.string().trim().min(3, labels.dailies.validation.transferReasonRequired).max(300, v.tooLong),
      }),
    )
    .max(100)
    .default([]),
  newAgreements: z
    .array(
      z.object({
        memberId: z.string().max(40),
        centralId: z.string().max(40).default(""),
        title: z.string().trim().max(160, v.tooLong),
        why: z.string().trim().max(300, v.tooLong).default(""),
        dueDate: z.string().trim().max(10),
      }),
    )
    .max(50)
    .default([]),
})

export type ConductDailyInput = z.infer<typeof conductDailySchema>

/** C24: o colaborador passa o próprio combinado para alguém do time, com o motivo (registrado). */
export const transferOwnSchema = z.object({
  agreementId: z.string().min(1).max(40),
  memberId: z.string().min(1).max(40),
  reason: z.string().trim().min(3, labels.dailies.validation.transferReasonRequired).max(300, v.tooLong),
})
