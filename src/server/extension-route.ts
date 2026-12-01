import { labels } from "../lib/labels.ts"

import { MemberAccessError, memberContextFor, memberTeamIds, type MemberContext } from "./member-scope.ts"
import { accessibleTeamIds, ScopeError, teamContextFor, TeamAccessError, type TeamContext } from "./scope.ts"

/**
 * C30 — casca das rotas da extensão do Chrome (src/app/api/ext/). D8 revista em 01/12/2026, por
 * decisão do usuário: a extensão não chama Server Action, então entra por esta porta estreita.
 *
 * - QUEM: a sessão do próprio site (o cookie do login no mesmo Chrome), conferida a cada
 *   chamada como nas telas — conta ativa e a allowlist em dois níveis (`getCurrentUser`). A
 *   extensão nunca vê nem guarda senha ou token.
 * - DE ONDE: só da extensão. Exige o cabeçalho `x-manager-ops-extension` (página de outro site
 *   não consegue mandá-lo sem pré-verificação, que esta rota não libera) e recusa `Origin` que
 *   não seja `chrome-extension://` ou o próprio site. O cookie do login é SameSite=Lax: outro
 *   site não o envia num POST.
 * - O QUÊ: o time ativo do site (cookie `active-team`, reconfirmado contra o TeamAccess) e a
 *   tela que a conta tem nele — gestor (`teamContextFor`) ou colaborador (`memberContextFor`).
 *   Nunca cai num padrão (D30): sem time resolvível, 409 "escolha o time".
 */

const ACTIVE_TEAM_COOKIE = "active-team"
export const EXTENSION_HEADER = "x-manager-ops-extension"

export type ExtensionSurface = { kind: "manager"; ctx: TeamContext } | { kind: "member"; ctx: MemberContext }
export type ExtensionResponse = { status: number; body: unknown }

export const reply = (status: number, body: unknown): ExtensionResponse => ({ status, body })

/** Resultado de um núcleo → resposta. */
export function fromCore(result: { ok: boolean; error?: string; fieldErrors?: Record<string, string> }): ExtensionResponse {
  if (result.ok) return reply(200, { ok: true })
  return reply(422, { error: result.error, fieldErrors: result.fieldErrors })
}

/** O pedido veio da extensão? (regra pura, testada) */
export function fromExtension(headers: Headers, siteOrigin: string): boolean {
  if (headers.get(EXTENSION_HEADER) !== "1") return false
  const origin = headers.get("origin")
  return origin === null || origin.startsWith("chrome-extension://") || origin === siteOrigin
}

/** Na conta, a tela que ela tem neste time: gestor primeiro (como na home), senão a pessoa. */
async function surfaceIn(userId: string, teamId: string): Promise<ExtensionSurface | null> {
  try {
    const ctx = await teamContextFor(userId, teamId)
    if (ctx.level === "MANAGER") return { kind: "manager", ctx }
    // Leitor: se também é pessoa do time, os combinados dele; senão, só leitura.
    try {
      return { kind: "member", ctx: await memberContextFor(userId, teamId) }
    } catch (error) {
      if (!(error instanceof MemberAccessError)) throw error
      return { kind: "manager", ctx }
    }
  } catch (error) {
    if (!(error instanceof TeamAccessError)) throw error
  }
  try {
    return { kind: "member", ctx: await memberContextFor(userId, teamId) }
  } catch (error) {
    if (error instanceof MemberAccessError) return null
    throw error
  }
}

async function resolveSurface(userId: string): Promise<ExtensionSurface | null> {
  const { cookies } = await import("next/headers")
  const requested = (await cookies()).get(ACTIVE_TEAM_COOKIE)?.value
  if (requested) {
    const surface = await surfaceIn(userId, requested)
    if (surface) return surface
    // Cookie de time sem acesso: ignorado, nunca vira padrão.
  }
  const [teams, memberTeams] = await Promise.all([accessibleTeamIds(userId), memberTeamIds(userId)])
  const all = [...new Set([...teams, ...memberTeams])]
  return all.length === 1 ? surfaceIn(userId, all[0]!) : null
}

export async function handleExtension(request: Request, run: (surface: ExtensionSurface) => Promise<ExtensionResponse>): Promise<Response> {
  const respond = (r: ExtensionResponse) => Response.json(r.body, { status: r.status, headers: { "cache-control": "no-store" } })
  if (!fromExtension(request.headers, new URL(request.url).origin)) return respond(reply(403, { error: labels.extension.refused }))
  // Importação dinâmica: este arquivo também é carregado pelos testes em Node puro.
  const { getCurrentUser } = await import("./access")
  const user = await getCurrentUser()
  if (!user) return respond(reply(401, { error: labels.extension.signedOut, signedOut: true }))
  try {
    const surface = await resolveSurface(user.id)
    if (!surface) return respond(reply(409, { error: labels.extension.chooseTeam }))
    return respond(await run(surface))
  } catch (error) {
    if (error instanceof ScopeError || error instanceof MemberAccessError) return respond(reply(403, { error: error.message }))
    console.error("[extensão] falha", error)
    return respond(reply(500, { error: labels.extension.failed }))
  }
}

/** Corpo JSON, ou objeto vazio. */
export async function readBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await request.json()
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}
