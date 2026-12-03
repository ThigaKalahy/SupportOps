"use server"

import type { ActionResult } from "@/lib/validators/member"
import { labels } from "@/lib/labels"
import { requireWriteContext, ScopeError } from "@/server/scope"
import { memberIdOf, runAction } from "@/server/action-runner"
import {
  createMemberRecord,
  deactivateMemberRecord,
  reactivateMemberRecord,
  resetMemberPasswordRecord,
  updateManagerSummaryRecord,
  updateMemberRecord,
} from "@/server/members"

/**
 * Server Actions de pessoas do time: requireWriteContext → núcleo em
 * src/server/members.ts (zod + transação + MemberChange + timeline + auditoria)
 * → revalidatePath.
 */

export async function createMember(input: unknown): Promise<ActionResult> {
  return runAction("members", async () => createMemberRecord(await requireWriteContext(), input), ["/team"])
}

export async function updateMember(input: unknown): Promise<ActionResult> {
  const id = memberIdOf(input, "id")
  return runAction("members", async () => updateMemberRecord(await requireWriteContext(), input), ["/team", [`/team/${id}`, "layout"]])
}

export async function deactivateMember(input: unknown): Promise<ActionResult> {
  const id = memberIdOf(input, "id")
  return runAction("members", async () => deactivateMemberRecord(await requireWriteContext(), input), ["/team", [`/team/${id}`, "layout"]])
}

export async function updateManagerSummary(input: unknown): Promise<ActionResult> {
  const id = memberIdOf(input, "id")
  return runAction("members", async () => updateManagerSummaryRecord(await requireWriteContext(), input), [`/team/${id}`])
}

export async function reactivateMember(input: unknown): Promise<ActionResult> {
  const id = memberIdOf(input, "id")
  return runAction("members", async () => reactivateMemberRecord(await requireWriteContext(), input), ["/team", [`/team/${id}`, "layout"]])
}

/**
 * C33: senha nova para a pessoa do time (conta de portal). Sem `runAction`: a resposta leva a
 * senha, mostrada uma vez no modal; nada a revalidar (nenhuma tela mostra a senha).
 */
export async function resetMemberPassword(input: unknown) {
  try {
    return await resetMemberPasswordRecord(await requireWriteContext(), input)
  } catch (error) {
    if (error instanceof ScopeError) return { ok: false as const, error: error.message }
    console.error("[members] falha ao gerar senha", error)
    return { ok: false as const, error: labels.validation.generic }
  }
}
