"use client"

import * as React from "react"

import { setWatchGut } from "@/actions/watch"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { useToast } from "@/components/ui/toast"
import { GUT_DIMENSIONS, GUT_VALUES, gutHeat, type Gut, type GutDimension } from "@/lib/gut"
import { fill, labels } from "@/lib/labels"
import { cn } from "@/lib/utils"

const G = labels.watch.gut

/**
 * C26 — GUT de uma observação: "GUT 64" (ou "Dar GUT") abre um popover com Gravidade,
 * Urgência e Tendência de 1 a 5, a nota G×U×T ao vivo e o fogo que ela indicaria. Salvar
 * entra no histórico como repriorização. Quem só lê vê a nota, sem controle.
 */
export function GutButton({
  id,
  title,
  gut,
  score,
  canWrite,
}: {
  id: string
  title: string
  gut: Gut | null
  score: number | null
  canWrite: boolean
}) {
  const toast = useToast()
  const [open, setOpen] = React.useState(false)
  const [draft, setDraft] = React.useState<Partial<Gut>>(gut ?? {})
  const [note, setNote] = React.useState("")
  const [error, setError] = React.useState<string | null>(null)
  const [pending, startTransition] = React.useTransition()

  const label = score === null ? G.none : fill(G.button, { score })
  if (!canWrite) return score === null ? null : <span className="font-mono">{label}</span>

  const complete = draft.gravity && draft.urgency && draft.trend
  const live = complete ? draft.gravity! * draft.urgency! * draft.trend! : null

  function save(clear = false) {
    if (!clear && !complete) return setError(G.incomplete)
    setError(null)
    startTransition(async () => {
      const result = await setWatchGut(clear ? { id, clear: true } : { id, ...draft, note })
      if (!result.ok) return setError(result.error ?? labels.validation.generic)
      setOpen(false)
      setNote("")
      toast.show(clear ? G.cleared : G.saved, { tone: "calm" })
    })
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        setError(null)
        if (next) setDraft(gut ?? {})
      }}
    >
      <PopoverTrigger asChild>
        <Button size="sm" variant="ghost" className={cn("font-mono", score === null && "text-ink-secondary")}>
          {label}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[22rem]">
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault()
            save()
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault()
              save()
            }
          }}
        >
          <div className="flex flex-col gap-1">
            <p className="truncate text-sm font-medium text-ink">{fill(G.title, { title })}</p>
            <p className="text-xs text-ink-secondary">{G.direction}</p>
          </div>
          {GUT_DIMENSIONS.map((dim) => (
            <GutScale key={dim} dim={dim} value={draft[dim]} onChange={(v) => setDraft((d) => ({ ...d, [dim]: v }))} />
          ))}
          <p className="text-sm text-ink" aria-live="polite">
            {live === null ? (
              <span className="text-ink-secondary">{G.incomplete}</span>
            ) : (
              <>
                <span className="font-mono font-medium">{fill(G.score, { score: live })}</span>{" "}
                <span className="text-ink-secondary">{fill(G.suggestsHeat, { heat: labels.watch.heat[gutHeat(live)].toLowerCase() })}</span>
              </>
            )}
          </p>
          <label className="flex flex-col gap-1.5 text-sm font-medium text-ink">
            {G.note}
            <Input value={note} maxLength={500} autoComplete="off" placeholder={G.notePlaceholder} onChange={(e) => setNote(e.target.value)} />
          </label>
          {error ? (
            <p role="alert" className="text-xs text-overdue">
              {error}
            </p>
          ) : null}
          <div className="flex items-center justify-between gap-2">
            {gut ? (
              <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => save(true)}>
                {G.clear}
              </Button>
            ) : (
              <span />
            )}
            <div className="flex gap-2">
              <Button type="button" size="sm" variant="secondary" disabled={pending} onClick={() => setOpen(false)}>
                {G.cancel}
              </Button>
              <Button type="submit" size="sm" loading={pending}>
                {G.save}
              </Button>
            </div>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  )
}

/** Uma dimensão: cinco botões de 1 a 5, com o significado do escolhido logo abaixo. */
export function GutScale({ dim, value, onChange }: { dim: GutDimension; value: number | undefined; onChange: (value: number) => void }) {
  const D = G.dimensions[dim]
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="flex items-baseline gap-2 text-sm font-medium text-ink">
        {D.label} <span className="text-xs font-normal text-ink-secondary">{D.hint}</span>
      </legend>
      <div className="flex gap-1">
        {GUT_VALUES.map((v) => (
          <button
            key={v}
            type="button"
            aria-pressed={value === v}
            aria-label={`${D.label} ${v}: ${D.levels[v - 1]}`}
            title={D.levels[v - 1]}
            onClick={() => onChange(v)}
            className={cn(
              "h-8 flex-1 rounded-sm border font-mono text-sm",
              value === v ? "border-accent bg-accent-wash text-ink" : "border-line bg-surface text-ink-secondary hover:text-ink",
            )}
          >
            {v}
          </button>
        ))}
      </div>
      <p className="min-h-4 text-xs text-ink-secondary">{value ? D.levels[value - 1] : ""}</p>
    </fieldset>
  )
}
