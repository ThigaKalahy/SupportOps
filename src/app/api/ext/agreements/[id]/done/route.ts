import { labels } from "@/lib/labels"
import { managerCompleteOwn } from "@/server/extension-manager"
import { memberReportDone, memberUndoReport } from "@/server/extension-member"
import { fromCore, handleExtension, reply } from "@/server/extension-route"

export const dynamic = "force-dynamic"

type Params = { params: Promise<{ id: string }> }

/** C30: "Feito". O colaborador relata (a daily confirma); o gestor conclui o combinado dele. */
export async function POST(request: Request, { params }: Params) {
  const { id } = await params
  return handleExtension(request, async (s) => fromCore(s.kind === "member" ? await memberReportDone(s.ctx, id) : await managerCompleteOwn(s.ctx, id)))
}

/** C30: desfazer o relato (só o colaborador; a conclusão do gestor não se desfaz por aqui). */
export async function DELETE(request: Request, { params }: Params) {
  const { id } = await params
  return handleExtension(request, async (s) => (s.kind === "member" ? fromCore(await memberUndoReport(s.ctx, id)) : reply(405, { error: labels.extension.refused })))
}
