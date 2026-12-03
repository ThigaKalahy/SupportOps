import { redirect } from "next/navigation"
import { cache } from "react"

import { accountTier, tierPassesAllowlist } from "./account-tier"
import { auth } from "./auth"
import { db } from "./db"

/**
 * Sessão autenticada (quem é). O QUE a pessoa pode ver vem de dois gates
 * independentes (D29): escopo de time em src/server/scope.ts (TeamAccess,
 * revalidado a cada requisição) e visibilidade em src/server/visibility.ts.
 * `User.role` é obsoleto e não participa de autorização nenhuma.
 */

export { ForbiddenError } from "./scope"

export interface SessionUser {
  id: string
  email: string
  name: string
  organizationId: string
}

/**
 * Usuário da sessão, ou null. A cada requisição: conta ativa (`isActive`) e a
 * allowlist (`tierPassesAllowlist`) — ALLOWED_EMAILS vale só para o administrador da
 * plataforma; gestor, leitor e colaborador dependem do acesso ao time, revogável na tela.
 */
export const getCurrentUser = cache(async (): Promise<SessionUser | null> => {
  const session = await auth()
  const user = session?.user
  if (!user?.id || !user.email || !user.organizationId) return null
  const row = await db.user.findUnique({ where: { id: user.id }, select: { isActive: true, isPlatformAdmin: true } })
  if (!row?.isActive) return null
  if (!tierPassesAllowlist(await accountTier(user.id, row.isPlatformAdmin), user.email)) return null
  return {
    id: user.id,
    email: user.email,
    name: user.name ?? user.email,
    organizationId: user.organizationId,
  }
})

/** Exige sessão válida; sem ela, manda para /login. Só para o que não é dado de time (o shell). */
export async function requireUser(): Promise<SessionUser> {
  const user = await getCurrentUser()
  if (!user) redirect("/login")
  return user
}
