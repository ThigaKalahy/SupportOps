"use client"

import * as React from "react"
import Link from "next/link"

import { DragIndicator, DueCell } from "@/components/agreements/agreements-table"
import { Button } from "@/components/ui/button"
import { CentralCombobox, type CentralOption } from "@/components/ui/CentralCombobox"
import { DateInputPicker } from "@/components/ui/date-picker-field"
import { Input } from "@/components/ui/input"
import { MetaLabel } from "@/components/ui/meta-label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { StatusPill } from "@/components/ui/status-pill"
import { formatDayMonth } from "@/lib/dates"
import { enumLabel, fill, labels } from "@/lib/labels"
import { cn } from "@/lib/utils"
import type { ReviewItem } from "@/server/queries/dailies"

const R = labels.dailies.review
const NO_REASON = "none"

export type Outcome = "DONE" | "PARTIAL" | "NOT_DONE" | "NOT_NEEDED"

export interface ReviewState {
  outcome: Outcome | null
  blockerText: string
  blockerReasonId: string
  action: "reschedule" | "replace"
  newDueDate: string
  replacementTitle: string
  replacementDueDate: string
  /** Feito + próximo passo (o caso seguiu por outro caminho). */
  nextOpen: boolean
  nextTitle: string
  nextNote: string
  nextDueDate: string
  /** Central do próximo passo (C12): começa com a do combinado feito. */
  nextCentralId: string
  /** C24: passar para outra pessoa do time (opcionais: rascunhos antigos não têm). */
  transferOpen?: boolean
  transferTo?: string
  transferReason?: string
}

/** Porquê e caso por trás do combinado, abaixo do título. */
function Context({ item, showCase }: { item: ReviewItem; showCase: boolean }) {
  const watch = showCase ? item.watch : null
  if (!item.why && !watch) return null
  return (
    <span className="flex flex-col gap-0.5 text-xs text-ink-secondary">
      {item.why ? <span>{fill(R.why, { text: item.why })}</span> : null}
      {watch ? (
        <Link href={`/watch?open=${watch.id}`} target="_blank" rel="noopener" className="w-fit hover:text-ink hover:underline">
          {fill(R.watching, { title: watch.title })}
        </Link>
      ) : null}
    </span>
  )
}

const BASE_OUTCOMES: { value: Outcome; label: string; key: string }[] = [
  { value: "DONE", label: R.done, key: "f" },
  { value: "PARTIAL", label: R.partial, key: "p" },
  { value: "NOT_DONE", label: R.notDone, key: "n" },
]
/** C32: quarto desfecho, só com o módulo AGREEMENT_NOT_NEEDED. */
const WITH_NOT_NEEDED = [...BASE_OUTCOMES, { value: "NOT_NEEDED" as const, label: R.notNeeded, key: "d" }]

const SELECTED: Record<Outcome, string> = {
  DONE: "border-calm bg-calm-wash text-calm",
  PARTIAL: "border-attention bg-attention-wash text-attention",
  NOT_DONE: "border-overdue bg-overdue-wash text-overdue",
  NOT_NEEDED: "border-line-strong bg-surface-sunken text-ink",
}

const REVIEWED_SEVERITY = { DONE: "calm", PARTIAL: "attention", NOT_DONE: "overdue", NOT_NEEDED: "neutral" } as const

function FieldError({ id, message }: { id: string; message?: string }) {
  return message ? (
    <p id={id} className="text-xs text-overdue">
      {message}
    </p>
  ) : null
}

/**
 * Revisão de um combinado na daily. Os três desfechos são um grupo com uma
 * só parada de Tab: setas movem, Enter/Espaço escolhe, e F / P / N escolhem
 * direto. "Feito" recolhe a linha e leva o foco ao próximo combinado.
 * "Parcial" e "Não feito" abrem, na própria linha, impeditivo (obrigatório),
 * motivo e a escolha entre reagendar (padrão: a data desta daily, D28) e substituir.
 */
export function ReviewRow({
  item,
  state,
  onChange,
  reasons,
  errors,
  groupRef,
  onDone,
  watch,
  transferTargets,
  minDate,
  centrals,
  showCase = false,
  notNeeded = false,
  report,
}: {
  /** C32: o time usa o desfecho "Não necessário". */
  notNeeded?: boolean
  /** P26: o relato da pessoa — linha de contexto e o "voltar ao relato" quando o gestor mudou algo. */
  report?: { line: string; changed: boolean; restoreLabel: string; restore: () => void }
  /** Módulo do porquê ligado: a linha "Em observação" aparece abaixo do título. */
  showCase?: boolean
  /** C12: centrais do time para o próximo passo; null com o módulo desligado. */
  centrals?: { options: CentralOption[]; onCreate: (option: CentralOption) => void } | null
  item: ReviewItem
  state: ReviewState
  onChange: (patch: Partial<ReviewState>) => void
  reasons: { id: string; label: string }[]
  /** Erros por campo (blockerText, newDueDate, replacementTitle, replacementDueDate, next*). */
  errors: Record<string, string | undefined>
  /** Grupo de desfechos, para o formulário mover o foco entre linhas. */
  groupRef: (el: HTMLDivElement | null) => void
  /** Chamado depois de "Feito", para o foco seguir para a próxima linha. */
  onDone: () => void
  /** P21: "Colocar em observação", mostrado só em Parcial / Não feito (o momento de maior valor). */
  watch?: (blockerText: string) => React.ReactNode
  /** C24: pessoas do time que podem receber o combinado (sem o dono). Vazio: a opção não aparece. */
  transferTargets?: { id: string; name: string }[]
  /** C26: o calendário não oferece dia antes da daily. */
  minDate?: Date
}) {
  const blockerRef = React.useRef<HTMLInputElement>(null)
  const nextRef = React.useRef<HTMLInputElement>(null)
  const [focusIndex, setFocusIndex] = React.useState(0)
  const buttons = React.useRef<(HTMLButtonElement | null)[]>([])
  const idBase = `review-${item.id}`
  const OUTCOMES = notNeeded ? WITH_NOT_NEEDED : BASE_OUTCOMES

  function choose(outcome: Outcome) {
    // C21: clicar de novo no desfecho escolhido desmarca — o combinado volta a ficar sem desfecho.
    if (state.outcome === outcome) return onChange({ outcome: null, nextOpen: false })
    onChange({ outcome })
    if (outcome === "DONE") onDone()
    else requestAnimationFrame(() => blockerRef.current?.focus())
  }

  function onGroupKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.ctrlKey || event.metaKey || event.altKey) return
    const shortcut = OUTCOMES.find((o) => o.key === event.key.toLowerCase())
    if (shortcut) {
      event.preventDefault()
      choose(shortcut.value)
      return
    }
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault()
      const next = (focusIndex + (event.key === "ArrowRight" ? 1 : OUTCOMES.length - 1)) % OUTCOMES.length
      setFocusIndex(next)
      buttons.current[next]?.focus()
    }
  }

  if (item.reviewed) {
    const r = item.reviewed
    const detail = [
      r.blockerText,
      r.newDueDate ? fill(labels.dailies.edit.newDue, { date: formatDayMonth(r.newDueDate, "business") }) : null,
      r.replacement ? fill(labels.dailies.edit.replacedBy, { title: r.replacement }) : null,
    ].filter(Boolean)
    return (
      <li className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-3 py-1.5 last:border-b-0">
        <StatusPill severity={REVIEWED_SEVERITY[r.outcome]} label={enumLabel("checkinOutcome", r.outcome)} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-sm text-ink-secondary">{item.title}</span>
          {item.centralName ? <span className="text-xs text-ink-secondary">{item.centralName}</span> : null}
        </span>
        {detail.length ? <span className="text-xs text-ink-secondary">{detail.join(" · ")}</span> : null}
        <MetaLabel>{labels.dailies.edit.reviewedHere}</MetaLabel>
      </li>
    )
  }

  const reportLine = report ? (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <MetaLabel>{report.line}</MetaLabel>
      {report.changed ? (
        <button type="button" className="text-xs text-ink-secondary underline-offset-2 hover:text-ink hover:underline" onClick={report.restore}>
          {report.restoreLabel}
        </button>
      ) : null}
    </span>
  ) : null

  if (state.outcome === "DONE") {
    return (
      <li className={cn("flex flex-col gap-2 border-b border-line px-3 py-1.5 last:border-b-0", state.nextOpen && "bg-surface-sunken/60 pb-3")}>
        {reportLine}
        <div className="flex min-h-10 items-center gap-3">
          <StatusPill severity="calm" label={R.done} />
          {/* C28: feito também mostra a central e o porquê — o gestor revisa o contexto do que fechou. */}
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="truncate text-sm text-ink-secondary line-through decoration-line-strong">{item.title}</span>
            {item.centralName ? <span className="text-xs text-ink-secondary">{item.centralName}</span> : null}
            <Context item={item} showCase={showCase} />
          </span>
          {state.nextOpen ? null : (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                onChange({ nextOpen: true })
                requestAnimationFrame(() => nextRef.current?.focus())
              }}
            >
              {R.nextStep}
            </Button>
          )}
          <Button type="button" variant="ghost" size="sm" onClick={() => onChange({ outcome: null, nextOpen: false })}>
            {R.undo}
          </Button>
        </div>
        {state.nextOpen ? (
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap gap-2">
              <div className="flex min-w-48 flex-1 flex-col gap-1">
                <Input
                  ref={nextRef}
                  aria-label={R.nextTitle}
                  value={state.nextTitle}
                  maxLength={160}
                  autoComplete="off"
                  placeholder={R.nextTitle}
                  className="h-8"
                  aria-invalid={Boolean(errors.nextTitle)}
                  onChange={(e) => onChange({ nextTitle: e.target.value })}
                />
                <FieldError id={`${idBase}-ntitle-error`} message={errors.nextTitle} />
              </div>
              {centrals ? (
                <div className="flex w-full flex-col gap-1 sm:w-48">
                  <CentralCombobox
                    aria-label={labels.centrals.field}
                    options={centrals.options}
                    value={state.nextCentralId || null}
                    onValueChange={(id) => onChange({ nextCentralId: id ?? "" })}
                    onCreate={centrals.onCreate}
                    inputClassName="h-8"
                  />
                </div>
              ) : null}
              <div className="flex flex-col gap-1">
                <DateInputPicker
                  aria-label={R.nextDueDate}
                  value={state.nextDueDate}
                  min={minDate}
                  invalid={Boolean(errors.nextDueDate)}
                  onChange={(v) => onChange({ nextDueDate: v })}
                />
                <FieldError id={`${idBase}-ndue-error`} message={errors.nextDueDate} />
              </div>
            </div>
            <div className="flex flex-col gap-1">
              <Input
                aria-label={R.nextNote}
                value={state.nextNote}
                maxLength={300}
                autoComplete="off"
                placeholder={R.nextNotePlaceholder}
                className="h-8"
                aria-invalid={Boolean(errors.nextNote)}
                onChange={(e) => onChange({ nextNote: e.target.value })}
              />
              <FieldError id={`${idBase}-nnote-error`} message={errors.nextNote} />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-ink-secondary">{item.watch ? fill(R.nextNoteWatch, { title: item.watch.title }) : null}</p>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => onChange({ nextOpen: false, nextTitle: "", nextNote: "" })}
              >
                {R.nextStepRemove}
              </Button>
            </div>
          </div>
        ) : null}
      </li>
    )
  }

  // C32: não necessário — encerra o combinado; só o porquê, sem reagendar, substituir nem trocar.
  if (state.outcome === "NOT_NEEDED") {
    return (
      <li className="flex flex-col gap-2 border-b border-line bg-surface-sunken/60 px-3 py-2 last:border-b-0">
        {reportLine}
        <div className="flex min-h-10 items-center gap-3">
          <StatusPill severity="neutral" label={R.notNeeded} />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="truncate text-sm text-ink-secondary line-through decoration-line-strong">{item.title}</span>
            {item.centralName ? <span className="text-xs text-ink-secondary">{item.centralName}</span> : null}
          </span>
          <Button type="button" variant="ghost" size="sm" onClick={() => onChange({ outcome: null })}>
            {R.undo}
          </Button>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={`${idBase}-not-needed`} className="sr-only">
            {R.notNeededReason}
          </label>
          <Input
            ref={blockerRef}
            id={`${idBase}-not-needed`}
            value={state.blockerText}
            maxLength={300}
            autoComplete="off"
            placeholder={R.notNeededPlaceholder}
            aria-invalid={Boolean(errors.blockerText)}
            aria-describedby={errors.blockerText ? `${idBase}-blocker-error` : `${idBase}-not-needed-hint`}
            aria-required
            className="h-8"
            onChange={(e) => onChange({ blockerText: e.target.value })}
          />
          <FieldError id={`${idBase}-blocker-error`} message={errors.blockerText} />
          <p id={`${idBase}-not-needed-hint`} className="text-xs text-ink-secondary">
            {R.notNeededHint}
          </p>
        </div>
      </li>
    )
  }

  const open = state.outcome === "PARTIAL" || state.outcome === "NOT_DONE"

  return (
    <li className={cn("flex flex-col gap-3 border-b border-line px-3 py-3 last:border-b-0", open && "bg-surface-sunken/60")}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex min-w-0 items-center gap-1">
            <span className="text-sm font-medium text-ink">{item.title}</span>
            {open && watch ? watch(state.blockerText) : null}
          </span>
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {item.centralName ? <span className="text-xs text-ink-secondary">{item.centralName}</span> : null}
            <DueCell row={{ dueDate: item.dueDate, open: true, deadline: item.deadline }} />
            {/* Arrasto visível na linha, sem depender de hover: 3+ vira selo vermelho "arrastado Nx". */}
            {item.reschedules > 0 ? <DragIndicator reschedules={item.reschedules} /> : null}
            {item.fromPreviousDaily ? <MetaLabel>{R.fromPreviousDaily}</MetaLabel> : null}
          </span>
          <Context item={item} showCase={showCase} />
          {reportLine}
        </div>
        <div
          ref={groupRef}
          role="group"
          aria-label={`${R.outcomes}: ${item.title}`}
          aria-describedby="review-key-hint"
          onKeyDown={onGroupKeyDown}
          className="flex shrink-0 gap-1.5"
        >
          {OUTCOMES.map((o, i) => (
            <button
              key={o.value}
              ref={(el) => {
                buttons.current[i] = el
              }}
              type="button"
              tabIndex={i === focusIndex ? 0 : -1}
              aria-pressed={state.outcome === o.value}
              onFocus={() => setFocusIndex(i)}
              onClick={() => choose(o.value)}
              className={cn(
                "inline-flex h-9 min-w-24 items-center justify-center rounded-sm border px-4 text-sm font-medium transition-colors",
                state.outcome === o.value ? SELECTED[o.value] : "border-line bg-surface text-ink hover:bg-surface-sunken",
              )}
            >
              {o.label}
            </button>
          ))}
        </div>
      </div>

      {open ? (
        <div className="flex flex-col gap-3">
          <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_220px]">
            <div className="flex flex-col gap-1">
              <label htmlFor={`${idBase}-blocker`} className="sr-only">
                {R.blocker}
              </label>
              <Input
                ref={blockerRef}
                id={`${idBase}-blocker`}
                value={state.blockerText}
                maxLength={300}
                autoComplete="off"
                placeholder={R.blockerPlaceholder}
                aria-invalid={Boolean(errors.blockerText)}
                aria-describedby={errors.blockerText ? `${idBase}-blocker-error` : undefined}
                aria-required
                onChange={(e) => onChange({ blockerText: e.target.value })}
              />
              <FieldError id={`${idBase}-blocker-error`} message={errors.blockerText} />
            </div>
            <Select
              value={state.blockerReasonId || NO_REASON}
              onValueChange={(v) => onChange({ blockerReasonId: v === NO_REASON ? "" : v })}
            >
              <SelectTrigger aria-label={R.reason} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_REASON}>{R.reasonNone}</SelectItem>
                {reasons.map((r) => (
                  <SelectItem key={r.id} value={r.id}>
                    {r.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <fieldset className="flex flex-wrap items-start gap-x-4 gap-y-2">
            <legend className="sr-only">{R.action}</legend>
            {(["reschedule", "replace"] as const).map((action) => (
              <label key={action} className="flex h-8 items-center gap-2 text-sm text-ink">
                <input
                  type="radio"
                  name={`${idBase}-action`}
                  value={action}
                  checked={state.action === action}
                  onChange={() => onChange({ action })}
                  className="size-4 accent-[var(--accent)]"
                />
                {action === "reschedule" ? R.reschedule : R.replace}
              </label>
            ))}
            {state.action === "reschedule" ? (
              <div className="flex flex-col gap-1">
                <DateInputPicker
                  aria-label={R.newDueDate}
                  value={state.newDueDate}
                  min={minDate}
                  invalid={Boolean(errors.newDueDate)}
                  onChange={(v) => onChange({ newDueDate: v })}
                />
                <FieldError id={`${idBase}-due-error`} message={errors.newDueDate} />
              </div>
            ) : (
              <div className="flex min-w-0 flex-1 flex-wrap gap-2">
                <div className="flex min-w-48 flex-1 flex-col gap-1">
                  <Input
                    aria-label={R.replacementTitle}
                    value={state.replacementTitle}
                    maxLength={160}
                    autoComplete="off"
                    placeholder={R.replacementTitle}
                    className="h-8"
                    aria-invalid={Boolean(errors.replacementTitle)}
                    onChange={(e) => onChange({ replacementTitle: e.target.value })}
                  />
                  <FieldError id={`${idBase}-rtitle-error`} message={errors.replacementTitle} />
                </div>
                <div className="flex flex-col gap-1">
                  <DateInputPicker
                    aria-label={R.replacementDueDate}
                    value={state.replacementDueDate}
                    min={minDate}
                    invalid={Boolean(errors.replacementDueDate)}
                    onChange={(v) => onChange({ replacementDueDate: v })}
                  />
                  <FieldError id={`${idBase}-rdue-error`} message={errors.replacementDueDate} />
                </div>
              </div>
            )}
          </fieldset>
        </div>
      ) : null}
      <TransferControl item={item} state={state} onChange={onChange} targets={transferTargets} errors={errors} idBase={idBase} />
    </li>
  )
}

/**
 * C24 — passar o combinado para outra pessoa, na própria linha da revisão. Vale sem desfecho e
 * com Parcial/Não feito reagendado; some com Feito e com Substituir. Grava ao salvar a daily,
 * com o motivo (o mesmo registro da tela do combinado).
 */
function TransferControl({
  item,
  state,
  onChange,
  targets = [],
  errors,
  idBase,
}: {
  item: ReviewItem
  state: ReviewState
  onChange: (patch: Partial<ReviewState>) => void
  targets?: { id: string; name: string }[]
  errors: Record<string, string | undefined>
  idBase: string
}) {
  if (targets.length === 0 || state.outcome === "DONE" || state.outcome === "NOT_NEEDED" || (state.outcome && state.action === "replace")) return null
  if (!state.transferOpen) {
    return (
      <div className="pl-0 sm:pl-1">
        <button
          type="button"
          tabIndex={-1}
          className="text-xs text-ink-secondary underline-offset-2 hover:text-ink hover:underline"
          onClick={() => onChange({ transferOpen: true })}
        >
          {R.transfer}
        </button>
      </div>
    )
  }
  const name = targets.find((t) => t.id === state.transferTo)?.name
  return (
    <div className="flex flex-col gap-2 rounded-sm border border-line bg-surface-sunken/60 p-2">
      <div className="flex flex-wrap items-start gap-2">
        <div className="flex flex-col gap-1">
          <Select value={state.transferTo ?? ""} onValueChange={(v) => onChange({ transferTo: v })}>
            <SelectTrigger aria-label={`${R.transferTo}: ${item.title}`} className="h-8 w-48" aria-invalid={Boolean(errors.transferTo)}>
              <SelectValue placeholder={R.transferChoose} />
            </SelectTrigger>
            <SelectContent>
              {targets.map((t) => (
                <SelectItem key={t.id} value={t.id}>
                  {t.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <FieldError id={`${idBase}-tto-error`} message={errors.transferTo} />
        </div>
        <div className="flex min-w-48 flex-1 flex-col gap-1">
          <Input
            aria-label={R.transferReason}
            value={state.transferReason ?? ""}
            maxLength={300}
            autoComplete="off"
            placeholder={R.transferReasonPlaceholder}
            className="h-8"
            aria-invalid={Boolean(errors.transferReason)}
            onChange={(e) => onChange({ transferReason: e.target.value })}
          />
          <FieldError id={`${idBase}-treason-error`} message={errors.transferReason} />
        </div>
        <Button type="button" size="sm" variant="secondary" onClick={() => onChange({ transferOpen: false, transferTo: "", transferReason: "" })}>
          {R.transferCancel}
        </Button>
      </div>
      {name ? <p className="text-xs text-ink-secondary">{fill(R.transferring, { name })}</p> : null}
    </div>
  )
}
