import { managerCompleteOwn, managerUndoReport } from "@/server/extension-manager"
import { memberReportDone, memberUndoReport } from "@/server/extension-member"
import { fromCore, handleExtension } from "@/server/extension-route"

export const dynamic = "force-dynamic"

type Params = { params: Promise<{ id: string }> }

/** C30: "Feito". O colaborador relata (a daily confirma); o gestor conclui o combinado dele. */
export async function POST(request: Request, { params }: Params) {
  const { id } = await params
  return handleExtension(request, async (s) => fromCore(s.kind === "member" ? await memberReportDone(s.ctx, id) : await managerCompleteOwn(s.ctx, id)))
}

/** C30: desfazer o relato pendente (qualquer desfecho, antes de a daily capturar). A conclusão do gestor não se desfaz. */
export async function DELETE(request: Request, { params }: Params) {
  const { id } = await params
  return handleExtension(request, async (s) => fromCore(s.kind === "member" ? await memberUndoReport(s.ctx, id) : await managerUndoReport(s.ctx, id)))
}
