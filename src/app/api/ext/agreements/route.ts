import { managerCreateOwn } from "@/server/extension-manager"
import { memberCreateAgreement } from "@/server/extension-member"
import { fromCore, handleExtension, readBody } from "@/server/extension-route"

export const dynamic = "force-dynamic"

/** C30: combinado novo da própria pessoa (ou do gestor), com título e prazo. */
export async function POST(request: Request) {
  return handleExtension(request, async (s) => {
    const body = await readBody(request)
    const input = { title: body.title, dueDate: body.dueDate }
    return fromCore(s.kind === "member" ? await memberCreateAgreement(s.ctx, input) : await managerCreateOwn(s.ctx, input))
  })
}
