import { managerNextStep } from "@/server/extension-manager"
import { memberNextStep } from "@/server/extension-member"
import { fromCore, handleExtension, readBody } from "@/server/extension-route"

export const dynamic = "force-dynamic"

type Params = { params: Promise<{ id: string }> }

/** C30: próximo passo depois do Feito — combinado novo da mesma pessoa, com o cliente herdado. */
export async function POST(request: Request, { params }: Params) {
  const { id } = await params
  return handleExtension(request, async (s) => {
    const body = await readBody(request)
    const input = { title: body.title, dueDate: body.dueDate }
    return fromCore(s.kind === "member" ? await memberNextStep(s.ctx, id, input) : await managerNextStep(s.ctx, id, input))
  })
}
