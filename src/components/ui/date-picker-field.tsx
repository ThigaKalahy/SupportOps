"use client"

import * as React from "react"
import { CalendarIcon } from "lucide-react"

import { Calendar } from "@/components/ui/calendar"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { isBusinessDay, maskDateInput, parseDisplayDate, todayBusinessDate } from "@/lib/dates"
import { labels } from "@/lib/labels"
import { cn } from "@/lib/utils"

const pad = (n: number) => String(n).padStart(2, "0")

/** Data de negócio (meia-noite UTC) → Date local do mesmo dia, como o DayPicker espera. */
function toLocal(date: Date): Date {
  return new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
}

/** Date local do DayPicker → "DD/MM/AAAA". */
function toText(date: Date): string {
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()}`
}

/**
 * Campo de data com calendário (C17): um botão com a data em DD/MM/AAAA que abre o
 * calendário em pt-BR. O valor é o texto "DD/MM/AAAA" (o mesmo dos schemas). Alvo de
 * toque de 44px; `min` esconde os dias antes dele; `optional` mostra "Limpar". Prazo é
 * sempre dia útil (C20): sábado, domingo e feriado nacional não se escolhem.
 */
export function DatePickerField({
  value,
  onChange,
  min,
  optional = false,
  placeholder,
  className,
  "aria-label": ariaLabel,
}: {
  value: string
  onChange: (value: string) => void
  /** Data de negócio mínima (ex.: hoje — prazo não fica no passado). */
  min?: Date
  optional?: boolean
  placeholder?: string
  className?: string
  "aria-label": string
}) {
  const [open, setOpen] = React.useState(false)
  const parsed = parseDisplayDate(value)
  const selected = parsed ? toLocal(parsed) : undefined
  const today = toLocal(todayBusinessDate())
  const minLocal = min ? toLocal(min) : undefined
  // O DayPicker entrega Date local; a regra de dia útil lê a data de negócio (meia-noite UTC).
  const notBusiness = (day: Date) => !isBusinessDay(new Date(Date.UTC(day.getFullYear(), day.getMonth(), day.getDate())))

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={value ? `${ariaLabel}: ${value}` : ariaLabel}
          className={cn(
            "inline-flex min-h-11 w-full items-center gap-2 rounded-sm border border-line bg-surface px-3 text-left text-sm",
            value ? "font-mono text-ink" : "text-ink-secondary",
            className,
          )}
        >
          <CalendarIcon className="size-4 shrink-0 text-ink-secondary" aria-hidden />
          <span className="truncate">{value || placeholder || ariaLabel}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto p-0">
        <Calendar
          mode="single"
          selected={selected}
          defaultMonth={selected ?? today}
          today={today}
          disabled={minLocal ? [{ before: minLocal }, notBusiness] : notBusiness}
          onSelect={(date) => {
            if (!date) return
            onChange(toText(date))
            setOpen(false)
          }}
        />
        {optional && value ? (
          <div className="border-t border-line p-2">
            <button
              type="button"
              className="min-h-11 w-full rounded-sm text-sm text-ink-secondary hover:bg-surface-sunken hover:text-ink"
              onClick={() => {
                onChange("")
                setOpen(false)
              }}
            >
              {labels.common.clear}
            </button>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}

/**
 * C26 — campo de data digitável COM calendário, para formulários de teclado (daily do
 * gestor): digita-se "DD/MM/AAAA" com a máscara de sempre, ou abre-se o calendário pelo
 * ícone ao lado (fora da ordem do Tab, para não acrescentar parada no fluxo da daily).
 * Mesmas regras do DatePickerField: dia útil e `min`.
 */
export function DateInputPicker({
  value,
  onChange,
  min,
  className,
  invalid,
  onKeyDown,
  "aria-label": ariaLabel,
}: {
  value: string
  onChange: (value: string) => void
  min?: Date
  className?: string
  invalid?: boolean
  onKeyDown?: React.KeyboardEventHandler<HTMLInputElement>
  "aria-label": string
}) {
  const [open, setOpen] = React.useState(false)
  const parsed = parseDisplayDate(value)
  const selected = parsed ? toLocal(parsed) : undefined
  const today = toLocal(todayBusinessDate())
  const minLocal = min ? toLocal(min) : undefined
  const notBusiness = (day: Date) => !isBusinessDay(new Date(Date.UTC(day.getFullYear(), day.getMonth(), day.getDate())))

  return (
    <div className={cn("flex items-center gap-1", className)}>
      <input
        aria-label={ariaLabel}
        value={value}
        inputMode="numeric"
        autoComplete="off"
        placeholder={labels.forms.datePlaceholder}
        aria-invalid={invalid || undefined}
        className="h-8 w-28 min-w-0 rounded-sm border border-line bg-surface px-2 font-mono text-sm text-ink placeholder:text-ink-tertiary aria-[invalid=true]:border-overdue"
        onChange={(e) => onChange(maskDateInput(e.target.value))}
        onKeyDown={onKeyDown}
      />
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            tabIndex={-1}
            aria-label={`${labels.forms.openCalendar}: ${ariaLabel}`}
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-sm text-ink-secondary hover:bg-surface-sunken hover:text-ink"
          >
            <CalendarIcon className="size-4" aria-hidden />
          </button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-auto p-0">
          <Calendar
            mode="single"
            selected={selected}
            defaultMonth={selected ?? minLocal ?? today}
            today={today}
            disabled={minLocal ? [{ before: minLocal }, notBusiness] : notBusiness}
            onSelect={(date) => {
              if (!date) return
              onChange(toText(date))
              setOpen(false)
            }}
          />
        </PopoverContent>
      </Popover>
    </div>
  )
}
