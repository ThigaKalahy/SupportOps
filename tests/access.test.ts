/** Níveis de acesso ao time e allowlist (sem banco). */
import assert from "node:assert/strict"
import { describe, test } from "node:test"

import { tierPassesAllowlist } from "../src/server/account-tier.ts"
import { isAllowedEmail } from "../src/server/allowlist.ts"
import { authConfig } from "../src/server/auth.config.ts"
import { canWrite, requireManager, teamScope } from "../src/server/scope.ts"
import { visibilityFilter } from "../src/server/visibility.ts"

describe("níveis de acesso ao time (P22, D34)", () => {
  test("VIEWER só enxerga SHARED; MANAGER sem filtro de visibilidade", () => {
    assert.deepEqual(visibilityFilter({ level: "VIEWER" }), { visibility: "SHARED" })
    assert.deepEqual(visibilityFilter({ level: "MANAGER" }), {})
  })

  test("só MANAGER escreve; VIEWER recebe erro, não silêncio", () => {
    assert.equal(canWrite({ level: "MANAGER" }), true)
    assert.equal(canWrite({ level: "VIEWER" }), false)
    assert.doesNotThrow(() => requireManager({ level: "MANAGER" }))
    assert.throws(() => requireManager({ level: "VIEWER" }), { name: "ForbiddenError" })
  })

  test("o escopo é sempre o teamId do contexto, nunca a organização (D36)", () => {
    assert.deepEqual(teamScope({ teamId: "t1" }), { teamId: "t1" })
  })
})

describe("allowlist (kill switch)", () => {
  test("lida a cada chamada: tirar o e-mail da variável revoga na hora", () => {
    const original = process.env.ALLOWED_EMAILS
    process.env.ALLOWED_EMAILS = " Gestor@Exemplo.com , diretoria@exemplo.com "
    assert.equal(isAllowedEmail("gestor@exemplo.com"), true)
    assert.equal(isAllowedEmail("DIRETORIA@exemplo.com"), true)
    process.env.ALLOWED_EMAILS = "diretoria@exemplo.com"
    assert.equal(isAllowedEmail("gestor@exemplo.com"), false)
    assert.equal(isAllowedEmail(null), false)
    process.env.ALLOWED_EMAILS = original
  })
})

describe("allowlist só do administrador da plataforma (02/12/2026)", () => {
  const withList = (value: string, run: () => void) => {
    const original = process.env.ALLOWED_EMAILS
    process.env.ALLOWED_EMAILS = value
    try {
      run()
    } finally {
      process.env.ALLOWED_EMAILS = original
    }
  }

  test("gestor, leitor e colaborador entram pelo acesso ao time; administrador e conta sem acesso precisam da lista", () => {
    withList("admin@exemplo.com", () => {
      assert.equal(tierPassesAllowlist("privileged", "gestor@exemplo.com"), true)
      assert.equal(tierPassesAllowlist("member", "pessoa@exemplo.com"), true)
      assert.equal(tierPassesAllowlist("admin", "outro-admin@exemplo.com"), false)
      assert.equal(tierPassesAllowlist("admin", "Admin@Exemplo.com"), true)
      assert.equal(tierPassesAllowlist("none", "ninguem@exemplo.com"), false)
    })
  })

  test("middleware: só o token de administrador (ou o antigo, sem a marca) exige a lista", () => {
    const authorized = authConfig.callbacks!.authorized!
    const request = { nextUrl: new URL("https://exemplo.com/agreements"), cookies: { get: () => undefined } }
    const pass = (user: Record<string, unknown>) =>
      authorized({ auth: { user: { email: "gestor@exemplo.com", ...user }, expires: "" }, request } as never)
    withList("admin@exemplo.com", () => {
      assert.equal(pass({ platformAdmin: false, memberOnly: false }), true, "gestor fora da lista")
      assert.equal(pass({ platformAdmin: true, memberOnly: false }), false, "administrador fora da lista")
      assert.equal(pass({ memberOnly: false }), false, "token antigo, sem a marca")
    })
    withList("gestor@exemplo.com", () => {
      assert.equal(pass({ platformAdmin: true, memberOnly: false }), true, "administrador na lista")
    })
  })
})
