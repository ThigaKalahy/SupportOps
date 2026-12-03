import type { NextAuthConfig } from "next-auth"

import { routeRequest, SURFACE_COOKIE } from "../lib/portal-routing.ts"

import { isAllowedEmail } from "./allowlist.ts"

/**
 * Configuração LEVE do Auth.js: é o que o middleware importa, e o middleware
 * roda no Edge. Aqui não entra Prisma, bcrypt nem provider — importar Prisma
 * no middleware quebra o build na Vercel. O provider Credentials fica em
 * src/server/auth.ts (runtime Node).
 */

const SEVEN_DAYS = 7 * 24 * 60 * 60

export const authConfig = {
  pages: { signIn: "/login" },
  // Credentials exige sessão JWT. Renovada por atividade a cada hora.
  session: { strategy: "jwt", maxAge: SEVEN_DAYS, updateAge: 60 * 60 },
  providers: [],
  callbacks: {
    /**
     * Middleware: tudo exige sessão, exceto /login. ALLOWED_EMAILS vale só para o
     * administrador da plataforma (revisto em 02/12/2026) e é conferida de novo a cada
     * requisição — tirar o e-mail da lista derruba a sessão dele na hora. Token antigo,
     * sem a marca `platformAdmin`, continua exigindo a lista (salvo colaborador). O
     * servidor confere de novo pelo banco (`tierPassesAllowlist`), com TeamAccess.
     * Também roteia entre o portal (/me) e as telas do gestor — conveniência; cada
     * rota revalida no servidor (src/lib/portal-routing.ts).
     */
    authorized({ auth, request }) {
      const memberOnly = auth?.user?.memberOnly === true
      const needsList = !memberOnly && auth?.user?.platformAdmin !== false
      const loggedIn = Boolean(auth?.user?.email) && (!needsList || isAllowedEmail(auth?.user?.email))
      const decision = routeRequest({
        pathname: request.nextUrl.pathname,
        loggedIn,
        memberOnly,
        surface: request.cookies.get(SURFACE_COOKIE)?.value,
      })
      if (decision.kind === "allow") return true
      if (decision.kind === "login") return false
      return Response.redirect(new URL(decision.to, request.nextUrl))
    },
    /**
     * O token leva só QUEM é (id e organização). O que a pessoa pode ver NÃO vai no
     * token: o time e o nível vêm de TeamAccess, revalidados a cada requisição (D30).
     */
    jwt({ token, user }) {
      if (user) {
        token.uid = user.id
        token.organizationId = user.organizationId
        token.memberOnly = user.memberOnly === true
        token.platformAdmin = user.platformAdmin === true
      }
      return token
    },
    session({ session, token }) {
      // O token chega tipado como registro genérico: valida o formato ao copiar.
      if (typeof token.uid === "string") session.user.id = token.uid
      if (typeof token.organizationId === "string") session.user.organizationId = token.organizationId
      session.user.memberOnly = token.memberOnly === true
      // Sem a marca (token anterior a 02/12/2026): indefinido, e o middleware exige a lista.
      if (typeof token.platformAdmin === "boolean") session.user.platformAdmin = token.platformAdmin
      return session
    },
  },
} satisfies NextAuthConfig
