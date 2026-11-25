"use client"

import * as React from "react"
import { FileDownIcon } from "lucide-react"

import { exportWatchReport } from "@/actions/watch"
import { saveFile } from "@/components/dailies/download-pdf-button"
import { Button } from "@/components/ui/button"
import { useToast } from "@/components/ui/toast"
import { labels } from "@/lib/labels"

const R = labels.watch.report

/** C26 — "Relatório para a gerência": baixa o PDF de exceção de hoje, sem janela nem diálogo. */
export function WatchReportButton() {
  const toast = useToast()
  const [pending, startTransition] = React.useTransition()
  return (
    <Button
      type="button"
      size="sm"
      variant="secondary"
      loading={pending}
      onClick={() =>
        startTransition(async () => {
          const result = await exportWatchReport()
          if (result.ok) saveFile(result.base64, result.filename)
          else toast.show(result.error, { tone: "neutral" })
        })
      }
    >
      {pending ? null : <FileDownIcon />}
      {pending ? R.downloading : R.button}
    </Button>
  )
}
