/**
 * C33 — o gestor gera uma senha nova para a pessoa do time (conta só de portal).
 * Estrutura (sem banco): quem pode, o que grava, o que nunca sai.
 */
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, test } from "node:test"

const ROOT = join(import.meta.dirname, "..")
const read = (...p: string[]) => readFileSync(join(ROOT, ...p), "utf8")

describe("C33 — senha nova pelo gestor", () => {
  const query = read("src", "server", "queries", "members.ts")
  const target = query.slice(query.indexOf("export async function passwordResetTarget"))
  const core = read("src", "server", "members.ts")
  const reset = core.slice(core.indexOf("export async function resetMemberPasswordRecord"))

  test("só a pessoa ativa do time, com login só de portal (nunca gestor, leitor ou administrador)", () => {
    assert.match(target, /\.\.\.teamScope\(ctx\), id: memberId, deletedAt: null/)
    assert.match(target, /isPlatformAdmin/)
    assert.match(target, /level: "MEMBER", revokedAt: null/)
    assert.match(target, /accountTier\(user\.id, false\)\) !== "member"/)
    assert.match(target, /organizationId !== ctx\.organizationId/)
  })

  test("só o gestor; senha aleatória, só o hash, conta desbloqueada, auditoria sem a senha", () => {
    assert.ok(reset.indexOf("requireManager(ctx)") < reset.indexOf("passwordResetTarget("))
    assert.match(reset, /generatePassword\(\)/)
    assert.match(reset, /passwordHash, passwordUpdatedAt: new Date\(\), failedLoginAttempts: 0, lockedUntil: null/)
    const audit = reset.slice(reset.indexOf("writeAudit("), reset.indexOf("auditOf(ctx, tx)"))
    assert.match(audit, /action: "user\.password\.reset"/)
    assert.doesNotMatch(audit, /password[,:]|passwordHash/, "nem a senha nem o hash no log")
  })

  test("a tela: só para quem escreve, só quando a conta permite, em modal do app", () => {
    const layout = read("src", "app", "(app)", "team", "[memberId]", "layout.tsx")
    assert.match(layout, /writable\s*\n?\s*\? await Promise\.all\(\[[^\]]*passwordResetTarget\(ctx, profile\.id\)/)
    assert.match(layout, /canResetPassword=\{resetTarget !== null\}/)
    const dialog = read("src", "components", "member", "reset-password-dialog.tsx")
    assert.doesNotMatch(dialog, /\b(alert|confirm|prompt)\(/)
    assert.match(dialog, /variant="destructive"/)
  })
})
