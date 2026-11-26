"use server"

import type { ActionResult } from "@/lib/validators/fields"
import { requireTeamContext, requireWriteContext } from "@/server/scope"
import { runAction } from "@/server/action-runner"
import { getThresholds } from "@/server/queries/thresholds"
import { getWatchItem, getWatchReport, type WatchDetail } from "@/server/queries/watch"
import { requireUser } from "@/server/access"
import { auditOf, writeAudit } from "@/server/audit"
import { todayBusinessDate } from "@/lib/dates"
import { labels } from "@/lib/labels"
import { buildWatchReportPdf, watchReportFilename } from "@/lib/watch-report"
import {
  addWatchTicketRecord,
  archiveWatchItemRecord,
  removeWatchTicketRecord,
  changeWatchHeatRecord,
  createWatchItemRecord,
  resolveWatchItemRecord,
  setWatchGutRecord,
  setWatchDecisionRecord,
  reviewWatchItemRecord,
  setWatchVisibilityRecord,
  updateWatchItemRecord,
} from "@/server/watch"

/**
 * Server Actions de "Em observação" (P21): requireWriteContext → núcleo em
 * src/server/watch.ts (zod + transação + auditoria + timeline só com pessoa).
 */

const PATHS: (string | [string, "layout"])[] = ["/watch", ["/", "layout"], ["/team", "layout"]]

/**
 * Criar não revalida: o WatchButton vive dentro de formulários (daily, 1:1,
 * validação) e revalidar a rota atual recarregaria as props deles no meio do
 * preenchimento. As páginas que listam observações são dinâmicas.
 */
export async function createWatch(input: unknown) {
  return runAction("watch", async () => createWatchItemRecord(await requireWriteContext(), input), [])
}

export async function reviewWatch(input: unknown): Promise<ActionResult> {
  return runAction("watch", async () => reviewWatchItemRecord(await requireWriteContext(), input), PATHS)
}

export async function changeWatchHeat(input: unknown) {
  return runAction("watch", async () => changeWatchHeatRecord(await requireWriteContext(), input), PATHS)
}

/** C26: precisa de decisão gerencial / decisão tomada. */
export async function setWatchDecision(input: unknown): Promise<ActionResult> {
  return runAction("watch", async () => setWatchDecisionRecord(await requireWriteContext(), input), PATHS)
}

/** C26: GUT da observação (ordena dentro do grau). */
export async function setWatchGut(input: unknown) {
  return runAction("watch", async () => setWatchGutRecord(await requireWriteContext(), input), PATHS)
}

/** C27: chamados do Desk (interno e do cliente) da observação. */
export async function addWatchTicket(input: unknown) {
  return runAction("watch", async () => addWatchTicketRecord(await requireWriteContext(), input), PATHS)
}

export async function removeWatchTicket(input: unknown): Promise<ActionResult> {
  return runAction("watch", async () => removeWatchTicketRecord(await requireWriteContext(), input), PATHS)
}

export async function resolveWatch(input: unknown): Promise<ActionResult> {
  return runAction("watch", async () => resolveWatchItemRecord(await requireWriteContext(), input), PATHS)
}

export async function archiveWatch(input: unknown): Promise<ActionResult> {
  return runAction("watch", async () => archiveWatchItemRecord(await requireWriteContext(), input), PATHS)
}

/** Editar título e contexto (C4). */
export async function updateWatch(input: unknown): Promise<ActionResult> {
  return runAction("watch", async () => updateWatchItemRecord(await requireWriteContext(), input), PATHS)
}

export async function setWatchVisibility(input: unknown): Promise<ActionResult> {
  return runAction("watch", async () => setWatchVisibilityRecord(await requireWriteContext(), input), PATHS)
}

/** Leitura: a observação com o histórico de revisões (painel lateral de /watch). */
export async function loadWatchItem(id: string): Promise<WatchDetail | null> {
  if (typeof id !== "string" || !id) return null
  const ctx = await requireTeamContext()
  return getWatchItem(ctx, id, await getThresholds(ctx))
}

export type WatchReportResult = { ok: true; filename: string; base64: string } | { ok: false; error: string }

/**
 * C26 — relatório de exceção para a gerência (PDF, leitura): repriorizações de hoje e os temas
 * ativos por fogo e GUT. Leva o que quem pede pode ler (o gestor, inclusive privadas); como sai
 * do sistema, a exportação é auditada.
 */
export async function exportWatchReport(): Promise<WatchReportResult> {
  const [ctx, user] = await Promise.all([requireTeamContext(), requireUser()])
  try {
    const report = await getWatchReport(ctx, await getThresholds(ctx), todayBusinessDate())
    const bytes = buildWatchReportPdf(report, user.name)
    await writeAudit(
      {
        action: "watch.export.pdf",
        entity: "WatchItem",
        entityId: ctx.teamId,
        after: {
          items: report.items.length,
          privateItems: report.items.filter((i) => i.visibility === "PRIVATE").length,
          watchChanges: report.watchChanges.length,
          ticketChanges: report.ticketChanges?.length ?? null,
        },
      },
      auditOf(ctx),
    )
    return { ok: true, filename: watchReportFilename(report.date, report.teamName), base64: Buffer.from(bytes).toString("base64") }
  } catch {
    return { ok: false, error: labels.watch.report.failed }
  }
}
