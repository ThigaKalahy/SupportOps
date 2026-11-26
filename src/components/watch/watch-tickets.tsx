"use client"

import * as React from "react"
import { XIcon } from "lucide-react"

import { addWatchTicket, removeWatchTicket } from "@/actions/watch"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { MetaLabel } from "@/components/ui/meta-label"
import { useToast } from "@/components/ui/toast"
import { fill, labels } from "@/lib/labels"
import { WATCH_TICKET_KINDS } from "@/lib/validators/watch"
import type { WatchTicketView } from "@/server/queries/watch"

const T = labels.watch.tickets

/** Número do chamado: link para o Desk quando foi colado o link; senão, só o número. */
function TicketRef({ ticket, className }: { ticket: WatchTicketView; className?: string }) {
  return ticket.url ? (
    <a href={ticket.url} target="_blank" rel="noreferrer noopener" className={className ?? "font-mono hover:underline"} title={fill(T.open, { ref: ticket.ref })}>
      {ticket.ref}
    </a>
  ) : (
    <span className={className ?? "font-mono"}>{ticket.ref}</span>
  )
}

/** C27 — na linha de /watch: "DESK INTERNO 48213 · DESK CLIENTE 91877", só quando há. */
export function WatchTicketTags({ tickets }: { tickets: WatchTicketView[] }) {
  if (!tickets.length) return null
  return (
    <>
      {WATCH_TICKET_KINDS.map((kind) => {
        const group = tickets.filter((t) => t.kind === kind)
        if (!group.length) return null
        return (
          <MetaLabel key={kind} className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
            <span>{T.kinds[kind]}</span>
            {group.map((t) => (
              <TicketRef key={t.id} ticket={t} className="text-ink hover:underline" />
            ))}
          </MetaLabel>
        )
      })}
    </>
  )
}

/**
 * C27 — "Chamados no Desk" no painel da observação: internos e do cliente, cada grupo com a
 * lista, tirar (×) e um campo para colar o link ou digitar o número (Enter adiciona). Opcional;
 * quem só lê vê a lista, sem controle.
 */
export function WatchTicketsSection({
  watchItemId,
  tickets,
  editable,
  onChanged,
}: {
  watchItemId: string
  tickets: WatchTicketView[]
  editable: boolean
  onChanged: () => void
}) {
  if (!editable && !tickets.length) return null
  return (
    <div className="flex flex-col gap-2">
      <MetaLabel>{T.title}</MetaLabel>
      {editable ? <p className="text-xs text-ink-secondary">{T.hint}</p> : null}
      <div className="grid gap-3 sm:grid-cols-2">
        {WATCH_TICKET_KINDS.map((kind) => (
          <TicketGroup
            key={kind}
            kind={kind}
            watchItemId={watchItemId}
            tickets={tickets.filter((t) => t.kind === kind)}
            editable={editable}
            onChanged={onChanged}
          />
        ))}
      </div>
    </div>
  )
}

function TicketGroup({
  kind,
  watchItemId,
  tickets,
  editable,
  onChanged,
}: {
  kind: (typeof WATCH_TICKET_KINDS)[number]
  watchItemId: string
  tickets: WatchTicketView[]
  editable: boolean
  onChanged: () => void
}) {
  const toast = useToast()
  const [value, setValue] = React.useState("")
  const [error, setError] = React.useState<string | null>(null)
  const [pending, startTransition] = React.useTransition()
  const inputId = `watch-ticket-${kind}`

  function add() {
    if (!value.trim()) return
    setError(null)
    startTransition(async () => {
      const result = await addWatchTicket({ id: watchItemId, kind, value })
      if (!result.ok) return setError(result.fieldErrors?.value ?? result.error ?? labels.validation.generic)
      setValue("")
      toast.show(fill(T.added, { ref: result.ref ?? "" }), { tone: "calm" })
      onChanged()
    })
  }

  function remove(ticketId: string) {
    setError(null)
    startTransition(async () => {
      const result = await removeWatchTicket({ ticketId })
      if (!result.ok) return setError(result.error ?? labels.validation.generic)
      toast.show(T.removed, { tone: "calm" })
      onChanged()
    })
  }

  return (
    <div className="flex flex-col gap-1.5 rounded-lg border border-line px-3 py-2">
      <label htmlFor={inputId} className="text-sm font-medium text-ink">
        {T.kinds[kind]}
      </label>
      {tickets.length ? (
        <ul className="flex flex-col gap-1">
          {tickets.map((t) => (
            <li key={t.id} className="flex items-center justify-between gap-2 text-sm text-ink">
              <TicketRef ticket={t} />
              {editable ? (
                <Button size="icon-sm" variant="ghost" disabled={pending} aria-label={fill(T.remove, { ref: t.ref })} title={fill(T.remove, { ref: t.ref })} onClick={() => remove(t.id)}>
                  <XIcon />
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-ink-secondary">{T.empty}</p>
      )}
      {editable ? (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            add()
          }}
        >
          <Input
            id={inputId}
            value={value}
            maxLength={500}
            autoComplete="off"
            placeholder={T.placeholder}
            aria-invalid={error ? true : undefined}
            onChange={(e) => setValue(e.target.value)}
          />
          <Button type="submit" size="sm" variant="secondary" loading={pending} disabled={!value.trim()}>
            {T.add}
          </Button>
        </form>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-overdue">
          {error}
        </p>
      ) : null}
    </div>
  )
}
