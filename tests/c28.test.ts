/**
 * C28 — contexto no combinado feito, motivos de impeditivo do Suporte e combinados criados
 * antes da daily no resumo do dia. Estrutura e PDF (sem banco, dados fictícios).
 */
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, test } from "node:test"

import { buildDailyPdf, type DailyReportInput } from "../src/lib/daily-report.ts"

const ROOT = join(import.meta.dirname, "..")
const read = (...p: string[]) => readFileSync(join(ROOT, ...p), "utf8")
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`)

describe("C28 — combinado feito com contexto", () => {
  test("a linha Feito da revisão mostra a central e o porquê", () => {
    const row = read("src", "components", "dailies", "review-row.tsx")
    const done = row.slice(row.indexOf('if (state.outcome === "DONE")'), row.indexOf("const open ="))
    assert.match(done, /item\.centralName/)
    assert.match(done, /<Context item=\{item\} showCase=\{showCase\} \/>/)
  })

  test("o PDF leva a central do combinado revisado, também quando feito", () => {
    const daily: DailyReportInput = {
      id: "d1",
      date: day("2026-11-26"),
      teamName: "Time Exemplo",
      author: "Gestor Exemplo",
      summary: null,
      decisions: null,
      present: [{ memberId: "m1", name: "Ana", note: null, blocker: null }],
      absent: [],
      reviewed: [
        {
          agreementId: "a1",
          memberId: "m1",
          name: "Ana",
          title: "Reunião de alinhamento",
          outcome: "DONE",
          blockerText: null,
          reason: null,
          newDueDate: null,
          replacement: null,
          central: "CentralFicticia",
          why: null,
        },
      ],
      created: [],
    } as DailyReportInput
    const text = new TextDecoder("latin1").decode(buildDailyPdf(daily, []))
    assert.ok(text.includes("(CentralFicticia) Tj"))
  })
})

describe("C28 — combinados criados antes da daily", () => {
  test("entram no resumo do dia (tela, WhatsApp e PDF), menos os revisados nela", () => {
    const q = read("src", "server", "queries", "dailies.ts")
    const body = q.slice(q.indexOf("async function lateAgreementsByDaily"), q.indexOf("function toDetail"))
    assert.match(body, /const \{ gte, lt \} = businessRangeInstants\(d\.date, d\.date\)/, "janela = o dia inteiro")
    assert.match(body, /d\.createdAt >= gte && d\.createdAt < lt/, "daily retroativa não recebe nada")
    assert.match(body, /owner\.daily\.checkins\.some\(\(c\) => c\.agreement\.id === a\.id\)\) continue/, "revisado nela não repete")
    assert.match(q, /addedBefore: a\.createdAt < daily\.createdAt/)
  })
})

describe("C28 — motivos de impeditivo do Suporte", () => {
  const sql = read("prisma", "migrations", "20261126130000_suporte_blocker_reasons", "migration.sql")

  test("só no Suporte, os quatro motivos novos, todos externos", () => {
    assert.match(sql, /WHERE "slug" = 'suporte'/)
    for (const label of ["Aguardando publicação", "Aguardando fornecedor", "Aguardando desenvolvimento", "Aguardando outra área"]) {
      assert.ok(sql.includes(`'${label}'`), label)
    }
    assert.match(sql, /'EXTERNAL'/)
  })

  test("nada apagado: Dependência de terceiro só é desativado; idempotente", () => {
    assert.doesNotMatch(sql, /\bDELETE\b|\bTRUNCATE\b|\bDROP\b/)
    assert.match(sql, /SET "isActive" = false\s+WHERE "teamId" = t\."id" AND lower\("label"\) = lower\('Dependência de terceiro'\)/)
    assert.match(sql, /IF NOT EXISTS \(SELECT 1 FROM "BlockerReason" WHERE "teamId" = t\."id" AND lower\("label"\) = lower\(lbl\)\)/)
  })
})
