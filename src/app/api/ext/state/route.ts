import { managerExtensionState } from "@/server/extension-manager"
import { memberExtensionState } from "@/server/extension-member"
import { handleExtension, reply } from "@/server/extension-route"

export const dynamic = "force-dynamic"

/** C30: o que a extensão mostra (e o número do ícone). */
export async function GET(request: Request) {
  return handleExtension(request, async (s) => reply(200, s.kind === "member" ? await memberExtensionState(s.ctx) : await managerExtensionState(s.ctx)))
}
