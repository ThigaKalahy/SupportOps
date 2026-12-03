/**
 * C30 — extensão do Chrome: os combinados de cada pessoa no ícone e num clique. Estrutura,
 * regras puras e o código da extensão (sem banco, sem rede).
 */
import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, test } from "node:test"

import { fromExtension } from "../src/server/extension-route.ts"
import { countsOf, type ExtensionAgreement } from "../src/server/extension-types.ts"

const ROOT = join(import.meta.dirname, "..")
const read = (...p: string[]) => readFileSync(join(ROOT, ...p), "utf8")
const SITE = "https://managerops-omega.vercel.app"

describe("C30 — a porta da extensão", () => {
  test("só aceita pedido da extensão: cabeçalho próprio e Origin da extensão ou do site", () => {
    const h = (entries: Record<string, string>) => new Headers(entries)
    assert.equal(fromExtension(h({}), SITE), false, "sem o cabeçalho")
    assert.equal(fromExtension(h({ "x-manager-ops-extension": "1" }), SITE), true)
    assert.equal(fromExtension(h({ "x-manager-ops-extension": "1", origin: "chrome-extension://abc" }), SITE), true)
    assert.equal(fromExtension(h({ "x-manager-ops-extension": "1", origin: SITE }), SITE), true)
    assert.equal(fromExtension(h({ "x-manager-ops-extension": "1", origin: "https://outro-site.com" }), SITE), false, "outro site")
  })

  test("toda rota de /api/ext passa pela casca e não toca banco nem contexto direto", () => {
    const dir = join(ROOT, "src", "app", "api", "ext")
    const routes = (readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith("route.ts")).map((f) => join(dir, f))
    assert.ok(routes.length >= 3)
    for (const file of routes) {
      const source = readFileSync(file, "utf8")
      for (const m of source.matchAll(/export async function (GET|POST|PATCH|DELETE|PUT)\(/g)) {
        const open = source.indexOf("{", m.index! + m[0].length)
        const next = source.indexOf("\nexport ", open)
        assert.ok(source.slice(open, next === -1 ? undefined : next).includes("handleExtension("), `${file}:${m[1]}`)
      }
      assert.doesNotMatch(source, /@\/server\/db|requireTeamContext\(|teamContextFor\(|memberContextFor\(/)
    }
  })

  test("a casca confere a sessão do site e nunca cai num time padrão", () => {
    const src = read("src", "server", "extension-route.ts")
    assert.match(src, /const user = await getCurrentUser\(\)/)
    assert.match(src, /all\.length === 1 \? surfaceIn\(userId, all\[0\]!\) : null/)
    assert.match(read("src", "middleware.ts"), /api\/ext\|/)
  })

  test("lado do colaborador: só o namespace do portal (D38)", () => {
    const src = read("src", "server", "extension-member.ts")
    const imports = [...src.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]!)
    const allowed = ["./db.ts", "./extension-types.ts", "./member-agreements.ts", "./member-portal.ts", "./member-scope.ts", "./queries/member-portal.ts"]
    assert.deepEqual(imports.filter((s) => !s.startsWith("../lib/") && !allowed.includes(s)), [])
  })

  test("lado do gestor: só conclui o combinado que está com ele", () => {
    const src = read("src", "server", "extension-manager.ts")
    const body = src.slice(src.indexOf("export async function managerCompleteOwn"))
    assert.ok(body.indexOf("notYours") < body.indexOf("completeAgreementRecord("))
    assert.match(body, /memberId: mine\.memberId/)
  })

  test("Parcial / Não feito: relato (a daily decide); o do gestor só no combinado dele, fora da daily", () => {
    const src = read("src", "server", "extension-manager.ts")
    const body = src.slice(src.indexOf("export async function managerReportOwn"), src.indexOf("export async function managerUndoReport"))
    assert.match(body, /selfReportSchema\.safeParse/, "mesmo schema do portal (impeditivo obrigatório)")
    assert.match(body, /data\.outcome === "DONE"/, "o Feito do gestor conclui por outra porta")
    assert.ok(body.indexOf("ownAgreement(ctx") < body.indexOf("$transaction("), "só o combinado dele")
    assert.ok(body.indexOf("dailyLocked(ctx, tx)") < body.indexOf("agreementSelfReport.create"), "travamento conferido na transação, antes de escrever")
    assert.doesNotMatch(body, /dueDate:/, "o prazo não muda fora da daily (D12)")
    assert.match(read("src", "server", "extension-member.ts"), /upsertSelfReportCore\(ctx, \{ agreementId, \.\.\.input \}\)/)
  })

  test("próximo passo: núcleo do portal para o colaborador; do gestor, só a partir do combinado dele", () => {
    assert.match(read("src", "server", "extension-member.ts"), /createNextStep\(ctx,/)
    const src = read("src", "server", "extension-manager.ts")
    const body = src.slice(src.indexOf("export async function managerNextStep"))
    assert.ok(body.indexOf("notYours") < body.indexOf("createAgreementRecord("))
    assert.match(body, /status === "ACTIVE"/, "observação herdada só se continua ativa")
    assert.match(body, /findWatchForWrite\(ctx,/, "pela query da observação (visibilidade)")
  })

  test("o número do ícone conta vencidos e de hoje, fora os já relatados como feitos", () => {
    const a = (over: Partial<ExtensionAgreement>): ExtensionAgreement => ({
      id: "x", title: "t", central: null, due: "01/12/2026", dueLabel: "", tone: "neutral", overdue: false, today: false, reported: null, blocker: null, ...over,
    })
    assert.deepEqual(countsOf([a({ overdue: true }), a({ today: true }), a({ today: true, reported: "DONE" }), a({ overdue: true, reported: "PARTIAL" }), a({})]), { overdue: 2, today: 1 })
  })
})

describe("C30 — a extensão", () => {
  const files = ["background.js", "shared.js", "popup.js", "options.js", "strings.js", "popup.html", "options.html"].map((f) => [f, read("extension", f)] as const)

  test("nada de caixa nativa, notificação do sistema, HTML montado de texto ou eval", () => {
    for (const [name, src] of files) {
      assert.doesNotMatch(src, /\balert\(|\bconfirm\(|\bprompt\(|new Notification|chrome\.notifications|innerHTML|outerHTML|insertAdjacentHTML|\beval\(|new Function/, name)
    }
  })

  test("permissões mínimas: alarmes, armazenamento e só o próprio servidor", () => {
    const manifest = JSON.parse(read("extension", "manifest.json")) as { permissions: string[]; host_permissions: string[]; manifest_version: number }
    assert.equal(manifest.manifest_version, 3)
    assert.deepEqual(manifest.permissions.sort(), ["alarms", "storage"])
    assert.deepEqual(manifest.host_permissions, [`${SITE}/*`, "http://localhost:3000/*"])
  })

  test("pt-BR, barra de rolagem discreta e o cabeçalho que o servidor exige", () => {
    assert.match(read("extension", "popup.html"), /<html lang="pt-BR">/)
    assert.match(read("extension", "popup.css"), /scrollbar-width: thin/)
    assert.match(read("extension", "shared.js"), /"x-manager-ops-extension": "1"/)
  })

  test("Enter no título não grava o combinado nem o próximo passo (vai para o prazo)", () => {
    const matches = read("extension", "popup.js").match(/if \(event\.key === "Enter"\) \{\s*event\.preventDefault\(\)\s*due\.focus\(\)/g) ?? []
    assert.equal(matches.length, 2)
  })

  test("Feito, Parcial e Não feito na linha; Parcial e Não feito pedem o impeditivo", () => {
    const popup = read("extension", "popup.js")
    assert.match(popup, /\["DONE", \(\) => T\.done\][\s\S]*\["PARTIAL", \(\) => T\.partial\][\s\S]*\["NOT_DONE", \(\) => T\.notDone\]/)
    assert.match(popup, /\/report`/)
    assert.match(popup, /\/next`/)
    assert.match(popup, /text\.value\.trim\(\)\.length < 3/)
  })
})
