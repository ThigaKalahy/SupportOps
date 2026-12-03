/**
 * C32 — desfecho "Não necessário" (pedido do Treinamento, decisão do usuário em 03/12/2026):
 * fora da conta do cumprimento, porquê obrigatório, gestor/scrum master/portal/extensão,
 * só com o módulo AGREEMENT_NOT_NEEDED. Regras puras e estrutura (sem banco).
 */
import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, test } from "node:test"

import { computeAdherence, COUNTS_FOR_ADHERENCE, isDue, type AdherenceAgreement } from "../src/lib/adherence.ts"
import { MODULES } from "../src/lib/modules.ts"
import { dailySchema } from "../src/lib/validators/daily.ts"
import { selfReportSchema } from "../src/lib/validators/member-portal.ts"
import { countsOf } from "../src/server/extension-types.ts"
import { buildDailyWhatsApp } from "../src/server/whatsapp.ts"

const ROOT = join(import.meta.dirname, "..")
const read = (...p: string[]) => readFileSync(join(ROOT, ...p), "utf8")
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d))

describe("C32 — cumprimento", () => {
  const today = utc(2026, 12, 3)
  const period = { from: utc(2026, 11, 1), to: today }
  const base = { originalDueDate: utc(2026, 11, 20), completedAt: null, reschedules: 0, lastBlockerCategory: null } as const
  const list: AdherenceAgreement[] = [
    { ...base, id: "a", status: "DONE", completedAt: utc(2026, 11, 20) },
    { ...base, id: "b", status: "CANCELLED" },
    { ...base, id: "c", status: "CANCELLED", notNeeded: true },
  ]

  test("não necessário sai do total; cancelado comum continua contando", () => {
    const result = computeAdherence(list, period, today)
    assert.equal(result.totalDue, 2)
    assert.equal(result.notNeeded, 1)
    assert.equal(isDue(list[2]!, today), false)
  })

  test("o filtro do Prisma exclui CANCELLED com checkin NOT_NEEDED", () => {
    assert.deepEqual(COUNTS_FOR_ADHERENCE, { NOT: { status: "CANCELLED", checkins: { some: { outcome: "NOT_NEEDED" } } } })
    for (const file of ["today.ts", "alerts.ts"]) assert.match(read("src", "server", "queries", file), /\.\.\.COUNTS_FOR_ADHERENCE/, file)
    assert.match(read("src", "server", "queries", "members.ts"), /"outcome" = 'NOT_NEEDED'/)
    assert.match(read("src", "server", "queries", "adherence.ts"), /notNeeded:/)
  })
})

describe("C32 — validação", () => {
  const base = { date: "03/12/2026", summary: "", decisions: "", participants: [], newAgreements: [] }
  const review = (blockerText: string) => ({
    agreementId: "a1",
    outcome: "NOT_NEEDED",
    blockerText,
    blockerReasonId: "",
    action: "reschedule",
    newDueDate: "",
    replacementTitle: "",
    replacementDueDate: "",
  })

  test("na daily, exige o porquê e dispensa prazo e motivo", () => {
    assert.ok(dailySchema.safeParse({ ...base, reviews: [review("O cliente desistiu do treinamento")] }).success)
    assert.equal(dailySchema.safeParse({ ...base, reviews: [review("")] }).success, false)
  })

  test("não se passa para outra pessoa", () => {
    const transfer = { agreementId: "a1", memberId: "m2", reason: "Ela conhece o cliente" }
    assert.equal(dailySchema.safeParse({ ...base, reviews: [review("Não precisa mais")], transfers: [transfer] }).success, false)
  })

  test("no relato (portal e extensão), exige o porquê", () => {
    assert.ok(selfReportSchema.safeParse({ agreementId: "a1", outcome: "NOT_NEEDED", blockerText: "Treinamento remarcado pelo cliente" }).success)
    assert.equal(selfReportSchema.safeParse({ agreementId: "a1", outcome: "NOT_NEEDED", blockerText: "" }).success, false)
  })
})

describe("C32 — módulo e gravação", () => {
  test("o servidor confere o módulo na daily, no portal e no gestor da extensão", () => {
    assert.equal(MODULES.AGREEMENT_NOT_NEEDED, "AGREEMENT_NOT_NEEDED")
    assert.match(read("src", "server", "dailies.ts"), /AGREEMENT_NOT_NEEDED/)
    assert.match(read("src", "server", "member-portal.ts"), /AGREEMENT_NOT_NEEDED/)
    assert.match(read("src", "server", "extension-manager.ts"), /notNeeded && !hasModule\(ctx, MODULES\.AGREEMENT_NOT_NEEDED\)/)
  })

  test("na daily, encerra como cancelado com o porquê e grava o checkin", () => {
    const src = read("src", "server", "dailies.ts")
    const branch = src.slice(src.indexOf('if (review.outcome === "NOT_NEEDED")'))
    assert.match(branch.slice(0, 1500), /status: "CANCELLED"/)
    assert.match(branch.slice(0, 1500), /notNeeded/)
  })

  test("a migration é aditiva e liga o módulo só no Treinamento", () => {
    const dir = join(ROOT, "prisma", "migrations")
    const name = readdirSync(dir).find((d) => d.endsWith("_not_needed_outcome"))
    assert.ok(name)
    const sql = readFileSync(join(dir, name, "migration.sql"), "utf8")
    assert.match(sql, /ADD VALUE IF NOT EXISTS 'NOT_NEEDED'/)
    assert.match(sql, /"slug" = 'treinamento'/)
    assert.doesNotMatch(sql, /\b(DROP|DELETE|TRUNCATE|UPDATE)\b/i)
  })
})

describe("C32 — saídas", () => {
  test("o número da extensão não conta o relatado como não necessário", () => {
    const a = { id: "a", title: "x", dueLabel: "", tone: "overdue", central: null, blocker: null, overdue: true, today: false }
    assert.deepEqual(countsOf([{ ...a, reported: "NOT_NEEDED" }, { ...a, id: "b", reported: null }] as never), { overdue: 1, today: 0 })
  })

  test("o WhatsApp diz que não é mais necessário, sem impeditivo", () => {
    assert.match(read("src", "server", "whatsapp.ts"), /NOT_NEEDED/)
    assert.equal(typeof buildDailyWhatsApp, "function")
  })

  test("a extensão só mostra o botão com o módulo e manda só o porquê", () => {
    const popup = read("extension", "popup.js")
    assert.match(popup, /state\.notNeeded \? \[\.\.\.OUTCOMES, NOT_NEEDED\] : OUTCOMES/)
    assert.match(popup, /notNeeded \? \{ outcome, blockerText: text\.value \}/)
  })
})
