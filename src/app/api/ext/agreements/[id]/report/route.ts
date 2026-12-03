import { managerReportOwn } from "@/server/extension-manager"
import { memberReport } from "@/server/extension-member"
import { fromCore, handleExtension, readBody } from "@/server/extension-route"

export const dynamic = "force-dynamic"

type Params = { params: Promise<{ id: string }> }

/**
 * C30: "Parcial" ou "Não feito", com o impeditivo (obrigatório), o motivo e o prazo sugerido.
 * C32: "Não necessário" (com o módulo), só com o porquê.
 * É relato: a próxima daily captura e decide (o prazo só muda lá — D12).
 */
export async function POST(request: Request, { params }: Params) {
  const { id } = await params
  return handleExtension(request, async (s) => {
    const body = await readBody(request)
    const input = { outcome: body.outcome, blockerText: body.blockerText, blockerReasonId: body.blockerReasonId, suggestedDueDate: body.suggestedDueDate }
    return fromCore(s.kind === "member" ? await memberReport(s.ctx, id, input) : await managerReportOwn(s.ctx, id, input))
  })
}
