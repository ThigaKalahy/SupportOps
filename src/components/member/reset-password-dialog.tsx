"use client"

import * as React from "react"
import { CheckIcon, CopyIcon } from "lucide-react"

import { resetMemberPassword } from "@/actions/members"
import { copyText } from "@/components/dailies/copy-whatsapp-button"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { MetaLabel } from "@/components/ui/meta-label"
import { fill, labels } from "@/lib/labels"

const L = labels.team.passwordDialog

/**
 * C33 — o gestor gera uma senha nova para a pessoa do time (conta de portal). Dois passos no
 * mesmo modal: confirmar (a senha atual deixa de valer — botão de perigo, foco em Cancelar) e
 * mostrar a senha UMA vez, com copiar. Fechar descarta a senha da memória da tela.
 */
export function ResetPasswordDialog({
  open,
  onOpenChange,
  member,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  member: { id: string; preferredName: string }
}) {
  const cancelRef = React.useRef<HTMLButtonElement>(null)
  const [result, setResult] = React.useState<{ password: string; email: string } | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [copied, setCopied] = React.useState(false)
  const [pending, startTransition] = React.useTransition()

  React.useEffect(() => {
    if (!open) {
      setResult(null)
      setError(null)
      setCopied(false)
    }
  }, [open])

  function generate() {
    setError(null)
    startTransition(async () => {
      const response = await resetMemberPassword({ memberId: member.id })
      if (response.ok) setResult({ password: response.password, email: response.email })
      else setError(response.error)
    })
  }

  async function copy() {
    if (!result) return
    if (await copyText(result.password)) {
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    }
  }

  const name = member.preferredName
  return (
    <Dialog open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      <DialogContent
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          cancelRef.current?.focus()
        }}
      >
        {result ? (
          <>
            <DialogHeader>
              <DialogTitle>{fill(L.doneTitle, { name })}</DialogTitle>
              <DialogDescription>{L.doneHint}</DialogDescription>
            </DialogHeader>
            <dl className="flex flex-col gap-3">
              <div className="flex flex-col gap-1">
                <MetaLabel asChild>
                  <dt>{L.email}</dt>
                </MetaLabel>
                <dd className="text-sm text-ink">{result.email}</dd>
              </div>
              <div className="flex flex-col gap-1">
                <MetaLabel asChild>
                  <dt>{L.password}</dt>
                </MetaLabel>
                <dd className="flex flex-wrap items-center gap-2">
                  <code className="select-all rounded-sm border border-line bg-surface-sunken px-2 py-1 font-mono text-base text-ink">{result.password}</code>
                  <Button type="button" variant="secondary" size="sm" onClick={copy}>
                    {copied ? <CheckIcon /> : <CopyIcon />}
                    {copied ? L.copied : L.copy}
                  </Button>
                </dd>
              </div>
            </dl>
            <DialogFooter>
              <Button ref={cancelRef} type="button" onClick={() => onOpenChange(false)}>
                {L.close}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{fill(L.title, { name })}</DialogTitle>
              <DialogDescription>{fill(L.description, { name })}</DialogDescription>
            </DialogHeader>
            {error ? (
              <p role="alert" className="text-sm text-overdue">
                {error}
              </p>
            ) : null}
            <DialogFooter>
              <Button ref={cancelRef} type="button" variant="secondary" onClick={() => onOpenChange(false)} disabled={pending}>
                {labels.common.cancel}
              </Button>
              <Button type="button" variant="destructive" onClick={generate} loading={pending}>
                {L.confirm}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
