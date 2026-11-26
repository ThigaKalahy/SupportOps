/**
 * C27 — chamados do Desk nas observações e a pré-daily do gestor que também é pessoa do time.
 * Regras puras e estrutura (sem banco, dados fictícios).
 */
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, test } from "node:test"

import { addWatchTicketSchema } from "../src/lib/validators/watch.ts"
import { buildWatchReportPdf, type WatchReportInput } from "../src/lib/watch-report.ts"
import { parseTicketInput } from "../src/lib/watch-tickets.ts"

const ROOT = join(import.meta.dirname, "..")
const read = (...p: string[]) => readFileSync(join(ROOT, ...p), "utf8")
const PATTERN = { id: "p1", regex: String.raw`desk\.exemplo/chamado/(\d+)`, captureGroup: 1 }

describe("C27 — chamados do Desk na observação", () => {
  test("link pelo padrão do time; sem padrão, o último número do link; o link fica guardado", () => {
    assert.deepEqual(parseTicketInput("https://desk.exemplo/chamado/48213?aba=2", [PATTERN]), { ref: "48213", url: "https://desk.exemplo/chamado/48213?aba=2" })
    assert.deepEqual(parseTicketInput("https://outro.exemplo/t/2026/991877", []), { ref: "991877", url: "https://outro.exemplo/t/2026/991877" })
    assert.equal(parseTicketInput("https://outro.exemplo/fila/aberta", []), null, "link sem número: pede o número")
  })

  test("número digitado, com ou sem #; texto solto é recusado", () => {
    assert.deepEqual(parseTicketInput(" #12345 ", []), { ref: "12345", url: null })
    assert.deepEqual(parseTicketInput("INT-778", []), { ref: "INT-778", url: null })
    assert.equal(parseTicketInput("chamado do cliente", []), null)
    assert.equal(parseTicketInput("   ", []), null)
  })

  test("tipo interno ou cliente, obrigatório", () => {
    assert.ok(addWatchTicketSchema.safeParse({ id: "w", kind: "CLIENT", value: "1" }).success)
    assert.equal(addWatchTicketSchema.safeParse({ id: "w", kind: "OUTRO", value: "1" }).success, false)
    assert.equal(addWatchTicketSchema.safeParse({ id: "w", kind: "INTERNAL", value: "" }).success, false)
  })

  test("gravação: só gestor, só observação ativa e legível, sem repetir, auditada, sem timeline", () => {
    const core = read("src", "server", "watch.ts")
    const add = core.slice(core.indexOf("export async function addWatchTicketRecord"), core.indexOf("export async function removeWatchTicketRecord"))
    assert.match(add, /requireManager\(ctx\)/)
    assert.match(add, /findOwned\(ctx, parsed\.data\.id\)/)
    assert.match(add, /item\.status !== "ACTIVE"/)
    assert.match(add, /watchTicket\.findFirst\(\{\s*where: \{ \.\.\.teamScope\(ctx\)/)
    assert.match(add, /audit\(ctx, "ticket\.add"/)
    assert.doesNotMatch(add, /timeline|watchReview/i)
    const remove = core.slice(core.indexOf("export async function removeWatchTicketRecord"))
    assert.match(remove, /findOwned\(ctx, ticket\.watchItemId\)/, "tirar também confere a visibilidade da observação")
    assert.match(remove, /audit\(ctx, "ticket\.remove"/)
  })

  test("a migration só cria a tabela nova (D23)", () => {
    const sql = read("prisma", "migrations", "20261126120000_watch_tickets", "migration.sql")
    assert.match(sql, /CREATE TABLE "WatchTicket"/)
    assert.doesNotMatch(sql, /ALTER TABLE "(?!WatchTicket")/, "nenhuma tabela existente muda")
    assert.doesNotMatch(sql, /^\s*(UPDATE|DELETE|INSERT|DROP)\b/m)
  })

  test("o relatório para a gerência leva os chamados por tipo; o WhatsApp nunca", () => {
    const report: WatchReportInput = {
      teamName: "Time Exemplo",
      date: new Date("2026-11-26T00:00:00Z"),
      items: [
        {
          id: "w1",
          title: "Tema fictício",
          context: null,
          heat: "HIGH",
          rank: 1,
          visibility: "SHARED",
          subject: null,
          central: null,
          gut: null,
          gutScore: null,
          gutSuggestion: null,
          dueDate: null,
          urgency: { rank: 3, severity: "neutral", strong: false, daysToDue: null },
          openAgreements: 0,
          needsDecisionAt: null,
          tickets: [{ kind: "INTERNAL", ref: "4321" }, { kind: "CLIENT", ref: "98765" }],
          lastUpdate: null,
        },
      ],
      watchChanges: [],
      ticketChanges: null,
    }
    const text = Buffer.from(buildWatchReportPdf(report, "Gestor Exemplo")).toString("latin1")
    for (const word of ["(interno:) Tj", "(4321) Tj", "(cliente:) Tj", "(98765) Tj"]) assert.ok(text.includes(word), word)
    assert.doesNotMatch(read("src", "server", "whatsapp.ts"), /watchTicket|WatchTicket/)
  })
})

describe("C27 — pré-daily do gestor que também é pessoa do time", () => {
  test("o portal aceita qualquer nível, mas só com a pessoa ATIVA ligada à conta", () => {
    const scope = read("src", "server", "member-scope.ts")
    const fn = scope.slice(scope.indexOf("export async function memberContextFor"), scope.indexOf("export async function memberTeamIds"))
    assert.match(fn, /where: \{ userId, teamId, deletedAt: null, status: "ACTIVE" \}/)
    assert.match(fn, /alsoManager: access\.level !== "MEMBER"/)
    // A resolução sem cookie continua só para quem é colaborador (o gestor entra por escolha).
    assert.match(scope.slice(scope.indexOf("export async function memberTeamIds")), /level: "MEMBER"/)
  })

  test("trocar de tela confere o acesso da tela pedida no time ativo", () => {
    const action = read("src", "actions", "team-selection.ts")
    const fn = action.slice(action.indexOf("export async function switchSurface"))
    assert.match(fn, /if \(wanted === "member"\) await memberContextFor\(user\.id, teamId\)\s*else await teamContextFor\(user\.id, teamId\)/)
    assert.match(fn, /store\.set\(SURFACE_COOKIE, wanted/)
  })

  test("o botão só aparece para quem é pessoa ativa do time; no portal, a volta só para quem é gestor", () => {
    assert.match(read("src", "server", "queries", "agreements.ts"), /preDaily: owner\.userId === ctx\.userId && owner\.status === "ACTIVE"/)
    assert.match(read("src", "components", "today", "my-agreements.tsx"), /data\.preDaily \?/)
    assert.match(read("src", "app", "(member)", "me", "page.tsx"), /alsoManager \?/)
  })
})
