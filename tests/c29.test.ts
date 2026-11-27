/**
 * C29 — o colaborador corrige o próprio combinado criado no portal (título e cliente).
 * Estrutura e schema (sem banco).
 */
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, test } from "node:test"

import { editOwnAgreementSchema } from "../src/lib/validators/member-portal.ts"

const ROOT = join(import.meta.dirname, "..")
const read = (...p: string[]) => readFileSync(join(ROOT, ...p), "utf8")

describe("C29 — corrigir o próprio combinado no portal", () => {
  test("o schema aceita título e cliente, e não tem prazo", () => {
    const ok = editOwnAgreementSchema.safeParse({ agreementId: "a1", title: "  Ligar para o cliente  ", centralId: "" })
    assert.ok(ok.success)
    assert.equal(ok.data.title, "Ligar para o cliente")
    assert.equal(editOwnAgreementSchema.safeParse({ agreementId: "a1", title: "ab" }).success, false)
    assert.ok(!("dueDate" in editOwnAgreementSchema.shape))
  })

  test("só o combinado aberto da própria pessoa, nascido no portal, depois do travamento", () => {
    const src = read("src", "server", "member-agreements.ts")
    const body = src.slice(src.indexOf("export async function updateOwnAgreement"))
    assert.match(body, /\.\.\.memberOwnScope\(ctx\), id: agreementId, origin: "MEMBER"/)
    assert.ok(body.indexOf("getDailyLock(") < body.indexOf("agreement.updateMany("), "travamento antes de gravar")
    assert.match(body, /data: \{ title, centralId \}/, "nem prazo, nem prioridade, nem status")
    assert.match(body, /syncTimelineContent\(tx, \{ teamId: ctx\.teamId \}, \{ kind: "agreement", id: own\.id \}, \{ title \}, "AGREEMENT"\)/)
    assert.match(body, /action: "member\.agreement\.update"/)
  })

  test("o portal mostra Editar só no combinado criado nele", () => {
    assert.match(read("src", "server", "queries", "member-portal.ts"), /editable: a\.origin === "MEMBER"/)
    assert.match(read("src", "components", "member-portal", "portal-live.tsx"), /agreement\.editable \? <EditOwn/)
  })
})
