import { isAllowedEmail } from "./allowlist.ts"
import { db } from "./db.ts"

/**
 * Allowlist (P25, revista em 02/12/2026 por decisão do usuário): ALLOWED_EMAILS vale só
 * para o ADMINISTRADOR DA PLATAFORMA.
 *
 * - "admin": `isPlatformAdmin`. Só entra com o e-mail em ALLOWED_EMAILS — a conta que
 *   concede acessos continua exigindo deploy, e a variável continua sendo o kill switch dela.
 * - "privileged": nível MANAGER/VIEWER em algum time ativo. Dispensa a lista: o acesso ao
 *   time já é um ato do administrador (Configurações › Times e acessos ou `team:access`),
 *   auditado e conferido a cada requisição (D30). Revogar o acesso derruba na hora.
 * - "member": o único nível é MEMBER. Dispensa a lista; depende de `User.isActive`,
 *   TeamAccess válido e da pessoa ativa ligada à conta (conferida pelo contexto do portal).
 * - "none": sem acesso válido a time nenhum. Só entra com o e-mail na lista (cai no aviso
 *   de sem acesso); fora dela é recusado.
 */
export type AccountTier = "admin" | "privileged" | "member" | "none"

export async function accountTier(userId: string, isPlatformAdmin: boolean): Promise<AccountTier> {
  if (isPlatformAdmin) return "admin"
  const levels = await db.teamAccess.findMany({
    where: { userId, revokedAt: null, team: { isActive: true } },
    select: { level: true },
  })
  if (levels.some((a) => a.level !== "MEMBER")) return "privileged"
  return levels.length ? "member" : "none"
}

/** A regra da lista, pura: administrador e conta sem acesso precisam do e-mail nela. */
export function tierPassesAllowlist(tier: AccountTier, email: string | null | undefined): boolean {
  return tier === "privileged" || tier === "member" || isAllowedEmail(email)
}

/** Atalho para quem tem só o id: lê `isPlatformAdmin` e aplica a regra. */
export async function passesAllowlist(userId: string, email: string | null | undefined): Promise<boolean> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { isPlatformAdmin: true } })
  if (!user) return false
  return tierPassesAllowlist(await accountTier(userId, user.isPlatformAdmin), email)
}
