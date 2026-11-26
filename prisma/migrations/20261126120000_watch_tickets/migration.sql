-- C27: chamados do Desk (interno e do cliente) nas observações. Tabela NOVA; nenhuma tabela existente muda (D23).
-- CreateEnum
CREATE TYPE "WatchTicketKind" AS ENUM ('INTERNAL', 'CLIENT');

-- CreateTable
CREATE TABLE "WatchTicket" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "watchItemId" TEXT NOT NULL,
    "kind" "WatchTicketKind" NOT NULL,
    "ticketRef" TEXT NOT NULL,
    "ticketUrl" TEXT,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdByUserId" TEXT NOT NULL,

    CONSTRAINT "WatchTicket_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WatchTicket_teamId_watchItemId_idx" ON "WatchTicket"("teamId", "watchItemId");

-- CreateIndex
CREATE INDEX "WatchTicket_teamId_ticketRef_idx" ON "WatchTicket"("teamId", "ticketRef");

-- CreateIndex
CREATE UNIQUE INDEX "WatchTicket_watchItemId_kind_ticketRef_key" ON "WatchTicket"("watchItemId", "kind", "ticketRef");

-- AddForeignKey
ALTER TABLE "WatchTicket" ADD CONSTRAINT "WatchTicket_watchItemId_fkey" FOREIGN KEY ("watchItemId") REFERENCES "WatchItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WatchTicket" ADD CONSTRAINT "WatchTicket_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WatchTicket" ADD CONSTRAINT "WatchTicket_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

