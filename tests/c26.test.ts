/**
 * C26 — GUT nas observações, relatório de exceção para a gerência e calendário na daily do
 * gestor. Regras puras e estrutura (sem banco, dados fictícios).
 */
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, test } from "node:test"

import { gutHeat, gutOf, gutScore, gutSuggestion, rankActive } from "../src/lib/gut.ts"
import { gutWatchSchema } from "../src/lib/validators/watch.ts"
import { buildWatchReportPdf, watchReportFilename, type WatchReportInput } from "../src/lib/watch-report.ts"
import type { WatchHeat, WatchUrgency } from "../src/lib/watch.ts"

const ROOT = join(import.meta.dirname, "..")
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`)
const calm: WatchUrgency = { rank: 3, severity: "neutral", strong: false, daysToDue: null }

describe("C26 — GUT", () => {
  test("nota G×U×T, só com as três", () => {
    assert.deepEqual(gutOf({ gutGravity: 4, gutUrgency: 5, gutTrend: 3 }), { gravity: 4, urgency: 5, trend: 3 })
    assert.equal(gutOf({ gutGravity: 4, gutUrgency: null, gutTrend: 3 }), null)
    assert.equal(gutScore({ gravity: 4, urgency: 5, trend: 3 }), 60)
    assert.equal(gutScore(null), null)
  })

  test("fogo indicado pela nota: 64+ alto, 27+ médio, abaixo baixo; sugere só quando discorda", () => {
    assert.equal(gutHeat(64), "HIGH")
    assert.equal(gutHeat(63), "MEDIUM")
    assert.equal(gutHeat(27), "MEDIUM")
    assert.equal(gutHeat(26), "LOW")
    assert.equal(gutSuggestion("HIGH", 18), "LOW")
    assert.equal(gutSuggestion("HIGH", 80), null)
    assert.equal(gutSuggestion("HIGH", null), null, "sem GUT, sem sugestão")
  })

  test("dentro do fogo, maior GUT primeiro; sem GUT depois; posição por fogo", () => {
    const row = (id: string, heat: WatchHeat, gutScore: number | null, reviewed = "2026-11-20") => ({
      id,
      heat,
      gutScore,
      lastReviewedAt: day(reviewed),
      urgency: calm,
      rank: null as number | null,
    })
    const ranked = rankActive([row("a", "HIGH", 27), row("b", "MEDIUM", 100), row("c", "HIGH", null), row("d", "HIGH", 80), row("e", "MEDIUM", null)])
    assert.deepEqual(
      ranked.map((r) => `${r.id}:${r.rank}`),
      ["d:1", "a:2", "c:3", "b:1", "e:2"],
      "o fogo continua mandando: GUT 100 em médio não passa à frente do alto",
    )
  })

  test("o schema aceita 1 a 5 nas três, ou tirar", () => {
    assert.ok(gutWatchSchema.safeParse({ id: "w", gravity: 5, urgency: 1, trend: 3 }).success)
    assert.ok(gutWatchSchema.safeParse({ id: "w", clear: true }).success)
    assert.equal(gutWatchSchema.safeParse({ id: "w", gravity: 6, urgency: 1, trend: 3 }).success, false)
    assert.equal(gutWatchSchema.safeParse({ id: "w", gravity: 3, urgency: 1 }).success, false)
  })

  test("o banco garante as três ou nenhuma, de 1 a 5, sem tocar dado", () => {
    const sql = readFileSync(join(ROOT, "prisma", "migrations", "20261125120000_watch_gut", "migration.sql"), "utf8")
    assert.match(sql, /"gutGravity" BETWEEN 1 AND 5 AND "gutUrgency" BETWEEN 1 AND 5 AND "gutTrend" BETWEEN 1 AND 5/)
    assert.doesNotMatch(sql, /^\s*(UPDATE|DELETE|INSERT)\b/m)
  })

  test("decisão tomada exige o texto e entra no histórico", () => {
    const core = readFileSync(join(ROOT, "src", "server", "watch.ts"), "utf8")
    const body = core.slice(core.indexOf("export async function setWatchDecisionRecord"))
    assert.match(body, /if \(!data\.needed\) \{\s*await tx\.watchReview\.create/)
    assert.match(body, /audit\(ctx, "decision"/)
  })

  test("mudar o GUT entra no histórico como repriorização e é auditado", () => {
    const core = readFileSync(join(ROOT, "src", "server", "watch.ts"), "utf8")
    const body = core.slice(core.indexOf("export async function setWatchGutRecord"))
    assert.match(body, /watchReview\.create\([\s\S]*gutBefore: before,[\s\S]*gutAfter: after/)
    assert.match(body, /audit\(ctx, "gut"/)
    assert.match(body, /requireManager\(ctx\)/)
  })
})

describe("C26 — relatório de exceção para a gerência", () => {
  const report: WatchReportInput = {
    teamName: "Time Exemplo",
    date: day("2026-11-25"),
    items: [
      {
        id: "w1",
        title: "Integração fiscal parada no cliente Fictício",
        context: "Cliente aguardando retorno há três dias.",
        heat: "HIGH",
        rank: 1,
        visibility: "PRIVATE",
        subject: "Ana",
        central: "Central Exemplo",
        gut: { gravity: 5, urgency: 4, trend: 4 },
        gutScore: 80,
        gutSuggestion: null,
        dueDate: day("2026-11-24"),
        urgency: { rank: 0, severity: "overdue", strong: false, daysToDue: -1 },
        openAgreements: 2,
        needsDecisionAt: new Date("2026-11-20T12:00:00Z"),
        tickets: [{ kind: "INTERNAL", ref: "4321" }, { kind: "CLIENT", ref: "98765" }],
        lastUpdate: { note: "Escalado para o fornecedor.", at: new Date("2026-11-24T15:00:00Z") },
      },
      {
        id: "w2",
        title: "Relatório lento",
        context: null,
        heat: "HIGH",
        rank: 2,
        visibility: "SHARED",
        subject: null,
        central: null,
        gut: { gravity: 2, urgency: 2, trend: 2 },
        gutScore: 8,
        gutSuggestion: "LOW",
        dueDate: null,
        urgency: calm,
        openAgreements: 0,
        needsDecisionAt: null,
        tickets: [],
        lastUpdate: null,
      },
    ],
    watchChanges: [
      {
        title: "Relatório lento",
        heat: "HIGH",
        visibility: "SHARED",
        heatBefore: "HIGH",
        heatAfter: "HIGH",
        gutBefore: null,
        gutAfter: 8,
        note: "Só afeta um usuário.",
        author: "Gestor Exemplo",
        at: new Date("2026-11-25T13:00:00Z"),
      },
    ],
    ticketChanges: [{ ticketRef: "12345", outcome: "RAISED", member: "Bruno", central: null, from: "Baixa", to: "Alta", reason: "Impacto subestimado", note: null }],
  }

  test("gera um PDF válido, com nome em DD-MM-AAAA", () => {
    const bytes = buildWatchReportPdf(report, "Gestor Exemplo", new Date("2026-11-25T18:00:00Z"))
    const text = new TextDecoder("latin1").decode(bytes)
    assert.ok(text.startsWith("%PDF-"))
    // O gerador escreve palavra por palavra: "GUT 80 (G5 · U4 · T4)".
    for (const word of ["(GUT) Tj", "(80) Tj", String.raw`(\(G5) Tj`, "(T4\\)) Tj"]) assert.ok(text.includes(word), `nota com o detalhamento: ${word}`)
    assert.match(text, /Reprioriza/)
    assert.ok(text.includes("(privadas.) Tj"), "avisa quando leva observação privada")
    assert.ok(text.includes("(Precisam) Tj") && text.includes("(desde) Tj"), "bloco de decisão gerencial, com desde quando")
    assert.equal(watchReportFilename(report.date, report.teamName), "observacoes-time-exemplo-25-11-2026.pdf")
  })

  test("sem módulo de validação, a parte de chamados não existe; o WhatsApp nunca lê", () => {
    const bytes = buildWatchReportPdf({ ...report, ticketChanges: null }, "Gestor Exemplo")
    assert.doesNotMatch(Buffer.from(bytes).toString("latin1"), /Chamados com prioridade/)
    assert.doesNotMatch(readFileSync(join(ROOT, "src", "server", "whatsapp.ts"), "utf8"), /watch-report|getWatchReport/)
  })

  test("a exportação é auditada e a consulta respeita a visibilidade", () => {
    const actions = readFileSync(join(ROOT, "src", "actions", "watch.ts"), "utf8")
    assert.match(actions, /action: "watch\.export\.pdf"/)
    const q = readFileSync(join(ROOT, "src", "server", "queries", "watch.ts"), "utf8")
    const body = q.slice(q.indexOf("export async function getWatchReport"))
    assert.equal(body.match(/visibilityFilter\(ctx\)/g)?.length, 2)
    assert.match(body, /hasModule\(ctx, MODULES\.PRIORITY_VALIDATION\)/)
  })
})

describe("C26 — calendário na daily do gestor", () => {
  test("os prazos da daily se digitam ou se escolhem no calendário", () => {
    const form = readFileSync(join(ROOT, "src", "components", "dailies", "daily-form.tsx"), "utf8")
    const row = readFileSync(join(ROOT, "src", "components", "dailies", "review-row.tsx"), "utf8")
    assert.equal(row.match(/<DateInputPicker/g)?.length, 3, "reagendar, substituir e próximo passo")
    assert.equal(form.match(/<DateInputPicker/g)?.length, 2, "combinados de hoje e propostas")
    assert.doesNotMatch(row, /maskDateInput/)
  })
})
