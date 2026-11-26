import type { ValidationOutcome, WatchHeat } from "@prisma/client"

import { centralSlug } from "./centrals.ts"
import { formatDate, formatDateTime, formatDayMonth, formatTime } from "./dates.ts"
import type { Gut } from "./gut.ts"
import { enumLabel, fill, labels, plural } from "./labels.ts"
import { PdfDocument, type PdfRun } from "./pdf.ts"
import { dueLabel, WATCH_HEATS, type WatchUrgency } from "./watch.ts"

/**
 * C26 — relatório de exceção para a gerência (decisão do usuário em 25/11/2026): "repriorizações
 * realizadas e temas que exigem atenção ou decisão gerencial". Uma página de leitura rápida:
 *
 * 1. Repriorizações do dia — observações que mudaram de fogo ou de GUT (com o porquê) e, com o
 *    módulo de validação, os chamados com prioridade alterada ou devolvidos.
 * 2. Temas em atenção — as observações ativas por fogo e, dentro dele, pelo GUT (1º, 2º…), com a
 *    nota G×U×T, o prazo, o contexto e a última atualização.
 *
 * Como o PDF da daily, leva as observações que quem gera pode ler (o gestor, inclusive as
 * privadas) e avisa no topo. Nunca vai para o WhatsApp (D25). Função pura: a consulta é
 * `getWatchReport` (src/server/queries/watch.ts).
 */

export interface WatchReportInput {
  teamName: string
  date: Date
  items: {
    id: string
    title: string
    context: string | null
    heat: WatchHeat
    rank: number | null
    visibility: "PRIVATE" | "SHARED"
    /** Pessoa (ou, sem pessoa, a central) de quem é o tema. */
    subject: string | null
    /** Central, quando o tema também tem pessoa. */
    central: string | null
    gut: Gut | null
    gutScore: number | null
    gutSuggestion: WatchHeat | null
    dueDate: Date | null
    urgency: WatchUrgency
    openAgreements: number
    /** Precisa de decisão gerencial desde quando (nulo = não precisa). */
    needsDecisionAt: Date | null
    /** C27: chamados do Desk ligados (interno e do cliente). */
    tickets: { kind: "INTERNAL" | "CLIENT"; ref: string }[]
    lastUpdate: { note: string; at: Date } | null
  }[]
  watchChanges: {
    title: string
    heat: WatchHeat
    visibility: "PRIVATE" | "SHARED"
    heatBefore: WatchHeat
    heatAfter: WatchHeat
    gutBefore: number | null
    gutAfter: number | null
    note: string | null
    author: string
    at: Date
  }[]
  /** null sem o módulo de validação de prioridade. */
  ticketChanges:
    | {
        ticketRef: string
        outcome: ValidationOutcome
        member: string
        central: string | null
        from: string
        to: string | null
        reason: string | null
        note: string | null
      }[]
    | null
}

const R = labels.watch.report
const CONTEXT_MAX = 220
const NOTE_MAX = 220

/** Cores da escala (tokens do DESIGN.md), as mesmas do PDF da daily. */
const URGENCY_COLOR: Record<WatchUrgency["rank"], readonly [number, number, number] | undefined> = {
  0: [0xa3 / 255, 0x3a / 255, 0x32 / 255],
  1: [0x9e / 255, 0x4f / 255, 0x14 / 255],
  2: [0x94 / 255, 0x65 / 255, 0x0c / 255],
  3: undefined,
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim()
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat
}

const heatName = (heat: WatchHeat) => labels.watch.heat[heat]

/** observacoes-<time>-DD-MM-AAAA.pdf */
export function watchReportFilename(date: Date, teamName?: string): string {
  const team = teamName ? `${centralSlug(teamName)}-` : ""
  return `observacoes-${team}${formatDate(date, "business").replaceAll("/", "-")}.pdf`
}

function heading(doc: PdfDocument, text: string) {
  doc.ensure(56)
  doc.paragraph([{ text, font: "bold" }], { size: 12 })
  doc.rule()
  doc.space(4)
}

export function buildWatchReportPdf(report: WatchReportInput, author: string, generatedAt = new Date()): Uint8Array {
  const date = formatDate(report.date, "business")
  const title = fill(R.title, { team: report.teamName, date })
  const doc = new PdfDocument(title)

  // Cabeçalho
  doc.paragraph([{ text: title, font: "bold" }], { size: 18, after: 4 })
  const counts = WATCH_HEATS.map((h) => `${report.items.filter((i) => i.heat === h).length} ${heatName(h).toLowerCase()}`)
  const noGut = report.items.filter((i) => i.gutScore === null).length
  const meta = [fill(R.author, { name: author }), fill(R.counts, { counts: counts.join(" · ") })]
  if (noGut) meta.push(plural(R.noGut, noGut))
  doc.paragraph([{ text: meta.join(" · "), gray: 0.4 }], { size: 9 })
  if (report.items.some((i) => i.visibility === "PRIVATE") || report.watchChanges.some((c) => c.visibility === "PRIVATE")) {
    doc.paragraph([{ text: R.privateWarning, font: "italic", gray: 0.4 }], { size: 9 })
  }
  doc.space(14)

  // 1. Repriorizações do dia
  heading(doc, fill(R.changesTitle, { date: formatDayMonth(report.date, "business") }))
  const tickets = report.ticketChanges ?? []
  if (!report.watchChanges.length && !tickets.length) {
    doc.paragraph([{ text: R.changesEmpty, gray: 0.4 }], { after: 6 })
  }
  if (report.watchChanges.length) {
    doc.paragraph([{ text: R.watchChanges, font: "bold", gray: 0.25 }], { size: 9, after: 2 })
    for (const c of report.watchChanges) {
      const change =
        c.heatBefore !== c.heatAfter
          ? fill(R.heatChange, { before: heatName(c.heatBefore), after: heatName(c.heatAfter) })
          : fill(R.gutChange, { before: c.gutBefore ?? R.noGutShort, after: c.gutAfter ?? R.noGutShort })
      const runs: PdfRun[] = [{ text: c.title, font: "bold" }, { text: ` — ${change}` }]
      if (c.note?.trim()) runs.push({ text: `. ${clip(c.note, NOTE_MAX)}`, gray: 0.25 })
      runs.push({ text: ` · ${c.author}, ${formatTime(c.at)}`, gray: 0.45 })
      doc.paragraph(runs, { bullet: true, after: 2 })
    }
    doc.space(6)
  }
  if (tickets.length) {
    doc.paragraph([{ text: R.ticketChanges, font: "bold", gray: 0.25 }], { size: 9, after: 2 })
    for (const v of tickets) {
      const priority = v.to ? `${v.from} → ${v.to}` : v.from
      const runs: PdfRun[] = [
        { text: v.ticketRef, font: "bold" },
        { text: ` — ${enumLabel("validationOutcome", v.outcome)} (${priority}) — ${v.member}${v.central ? ` · ${v.central}` : ""}` },
      ]
      const why = [v.reason, v.note?.trim()].filter(Boolean).join(". ")
      if (why) runs.push({ text: `. ${clip(why, NOTE_MAX)}`, gray: 0.25 })
      doc.paragraph(runs, { bullet: true, after: 2 })
    }
    doc.space(6)
  }
  doc.space(8)

  // 2. Precisam de decisão gerencial; 3. Temas em atenção — por fogo e, dentro dele, pelo GUT.
  const decisions = report.items.filter((i) => i.needsDecisionAt)
  if (decisions.length) {
    heading(doc, `${R.decisionsTitle} (${decisions.length})`)
    doc.paragraph([{ text: R.decisionsSubtitle, gray: 0.4 }], { size: 9, after: 6 })
    itemsByHeat(doc, decisions)
    doc.space(8)
  }
  heading(doc, R.itemsTitle)
  doc.paragraph([{ text: R.itemsSubtitle, gray: 0.4 }], { size: 9, after: 6 })
  const rest = report.items.filter((i) => !i.needsDecisionAt)
  if (!rest.length) doc.paragraph([{ text: R.itemsEmpty, gray: 0.4 }])
  itemsByHeat(doc, rest)

  const footer = fill(R.footer, { date: formatDateTime(generatedAt) })
  return doc.toBytes((page, total) => [footer, fill(R.page, { page, total })])
}

type ReportItem = WatchReportInput["items"][number]

function itemsByHeat(doc: PdfDocument, items: ReportItem[]) {
  for (const heat of WATCH_HEATS) {
    const group = items.filter((i) => i.heat === heat)
    if (!group.length) continue
    doc.ensure(40)
    doc.paragraph([{ text: `${heatName(heat)} (${group.length})`, font: "bold" }], { size: 11, after: 4 })
    for (const item of group) {
      doc.ensure(40)
      const color = URGENCY_COLOR[item.urgency.rank]
      const head: PdfRun[] = [{ text: item.rank ? `${item.rank}º  ` : "", font: "bold", gray: 0.4 }, { text: item.title, font: "bold" }]
      if (item.subject) head.push({ text: ` — ${item.subject}${item.central ? ` · ${item.central}` : ""}`, gray: 0.3 })
      doc.paragraph(head, { after: 1 })

      const facts: PdfRun[] = []
      facts.push(
        item.gut && item.gutScore !== null
          ? { text: fill(R.gut, { score: item.gutScore, g: item.gut.gravity, u: item.gut.urgency, t: item.gut.trend }), font: "bold" }
          : { text: R.noGutShort, gray: 0.45 },
      )
      if (item.dueDate && item.urgency.daysToDue !== null) {
        facts.push({
          text: ` · ${fill(R.due, { date: formatDayMonth(item.dueDate, "business"), when: dueLabel(item.urgency.daysToDue) })}`,
          font: "bold",
          ...(color ? { color } : { gray: 0.35 }),
        })
      }
      if (item.openAgreements) facts.push({ text: ` · ${plural(R.openAgreements, item.openAgreements)}`, gray: 0.35 })
      if (item.needsDecisionAt) facts.push({ text: ` · ${fill(R.waitingSince, { date: formatDayMonth(item.needsDecisionAt) })}`, font: "bold", gray: 0.2 })
      if (item.gutSuggestion) facts.push({ text: ` · ${fill(R.suggests, { heat: heatName(item.gutSuggestion).toLowerCase() })}`, font: "italic", gray: 0.35 })
      doc.paragraph(facts, { size: 9, after: 1 })

      // C27: chamados do Desk, por tipo ("Desk interno: 1234, 5678 · Desk cliente: 999").
      const desk = (["INTERNAL", "CLIENT"] as const)
        .map((kind) => ({ kind, refs: item.tickets.filter((t) => t.kind === kind).map((t) => t.ref) }))
        .filter((g) => g.refs.length)
        .map((g) => fill(labels.watch.tickets.report, { kind: labels.watch.tickets.kinds[g.kind], refs: g.refs.join(", ") }))
      if (desk.length) doc.paragraph([{ text: desk.join(" · "), gray: 0.3 }], { size: 9, after: 1 })
      if (item.context?.trim()) doc.paragraph([{ text: clip(item.context, CONTEXT_MAX), gray: 0.25 }], { size: 9, after: 1 })
      if (item.lastUpdate) {
        doc.paragraph(
          [
            { text: fill(R.lastUpdate, { date: formatDayMonth(item.lastUpdate.at) }), font: "italic", gray: 0.4 },
            { text: ` ${clip(item.lastUpdate.note, NOTE_MAX)}`, gray: 0.25 },
          ],
          { size: 9, after: 1 },
        )
      }
      doc.space(6)
    }
    doc.space(4)
  }
}
