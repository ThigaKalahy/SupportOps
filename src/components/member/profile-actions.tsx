"use client"

import * as React from "react"
import {
  EllipsisIcon,
  KeyRoundIcon,
  ListPlusIcon,
  MessageSquareTextIcon,
  NotebookPenIcon,
  PlusIcon,
  UsersRoundIcon,
} from "lucide-react"

import { FeedbackDialog } from "@/components/forms/feedback-dialog"
import { NoteDialog } from "@/components/forms/note-dialog"
import { OneOnOneDialog } from "@/components/forms/one-on-one-dialog"
import { useQuickAgreement } from "@/components/forms/quick-agreement"
import { Button } from "@/components/ui/button"
import { WatchButton } from "@/components/watch/watch-button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { labels } from "@/lib/labels"
import type { MemberForEdit, MemberFormCatalogs } from "@/server/queries/members"

import { DeactivateMemberDialog } from "./deactivate-member-dialog"
import { MemberDialog } from "./member-dialog"
import { ResetPasswordDialog } from "./reset-password-dialog"

const A = labels.profile.actions

type DialogKind = "oneOnOne" | "feedback" | "agreement" | "note" | "edit" | "deactivate" | "password"

const RECORD_ACTIONS = [
  { kind: "oneOnOne", label: A.oneOnOne, icon: UsersRoundIcon },
  { kind: "feedback", label: A.feedback, icon: MessageSquareTextIcon },
  { kind: "agreement", label: A.agreement, icon: ListPlusIcon },
  { kind: "note", label: A.note, icon: NotebookPenIcon },
] as const

/**
 * Ações do cabeçalho do perfil. Cada uma abre um dialog, sem sair da página.
 * ≥ 1280px: os quatro registros como botões + "Editar cadastro" + menu (…)
 * com "Desativar". Abaixo: um botão "Registrar" com menu e o menu (…).
 * Só aparece para quem escreve.
 */
export function ProfileActions({
  member,
  catalogs,
  canResetPassword = false,
}: {
  member: MemberForEdit
  catalogs: MemberFormCatalogs
  /** C33: a pessoa tem login só do portal neste time — o gestor pode gerar uma senha nova. */
  canResetPassword?: boolean
}) {
  const target = { id: member.id, preferredName: member.preferredName }
  const [dialog, setDialogState] = React.useState<DialogKind | null>(null)
  const quickAgreement = useQuickAgreement()
  // O combinado usa a criação rápida global (mesmo dialog do atalho C), com o responsável preenchido.
  const setDialog = (kind: DialogKind | null) =>
    kind === "agreement" ? quickAgreement?.open({ member: target }) : setDialogState(kind)
  const close = (open: boolean) => !open && setDialogState(null)

  return (
    <>
      <div className="flex items-center gap-2">
        {/* P21: observação com a pessoa já preenchida; cada clique é uma observação nova. */}
        <WatchButton
          variant="label"
          origin="MANUAL"
          defaults={{ title: "" }}
          link={{ memberId: member.id }}
          labelText={labels.watch.actions.watch}
          repeatable
        />
        <div className="hidden items-center gap-2 xl:flex">
          {RECORD_ACTIONS.map((action) => (
            <Button key={action.kind} variant="secondary" size="sm" onClick={() => setDialog(action.kind)}>
              <action.icon />
              {action.label}
            </Button>
          ))}
          <Button variant="ghost" size="sm" onClick={() => setDialog("edit")}>
            {A.edit}
          </Button>
        </div>

        {/* modal={false}: o dialog abre logo após o menu fechar, sem travar o foco da página. */}
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button size="sm" className="xl:hidden">
              <PlusIcon />
              {A.record}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {RECORD_ACTIONS.map((action) => (
              <DropdownMenuItem key={action.kind} onSelect={() => setDialog(action.kind)}>
                <action.icon />
                {action.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>

        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={A.more}>
              <EllipsisIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem className="xl:hidden" onSelect={() => setDialog("edit")}>
              {A.edit}
            </DropdownMenuItem>
            <DropdownMenuSeparator className="xl:hidden" />
            {canResetPassword ? (
              <>
                <DropdownMenuItem onSelect={() => setDialog("password")}>
                  <KeyRoundIcon />
                  {A.resetPassword}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
              </>
            ) : null}
            <DropdownMenuItem variant="destructive" onSelect={() => setDialog("deactivate")}>
              {A.deactivate}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <OneOnOneDialog open={dialog === "oneOnOne"} onOpenChange={close} member={target} />
      <FeedbackDialog open={dialog === "feedback"} onOpenChange={close} member={target} />
      <NoteDialog open={dialog === "note"} onOpenChange={close} member={target} />
      {dialog === "edit" ? <MemberDialog open onOpenChange={close} catalogs={catalogs} member={member} /> : null}
      {dialog === "deactivate" ? <DeactivateMemberDialog open onOpenChange={close} member={target} /> : null}
      {dialog === "password" ? <ResetPasswordDialog open onOpenChange={close} member={target} /> : null}
    </>
  )
}
