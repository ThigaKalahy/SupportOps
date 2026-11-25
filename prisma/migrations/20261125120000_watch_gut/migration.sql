-- C26: matriz GUT nas observações (colunas novas e nulas — D23; nenhuma linha muda).
ALTER TABLE "WatchItem" ADD COLUMN "gutGravity" INTEGER;
ALTER TABLE "WatchItem" ADD COLUMN "gutUrgency" INTEGER;
ALTER TABLE "WatchItem" ADD COLUMN "gutTrend" INTEGER;

-- Os três de 1 a 5, ou nenhum.
ALTER TABLE "WatchItem" ADD CONSTRAINT "WatchItem_gut_check" CHECK (
  ("gutGravity" IS NULL AND "gutUrgency" IS NULL AND "gutTrend" IS NULL)
  OR ("gutGravity" BETWEEN 1 AND 5 AND "gutUrgency" BETWEEN 1 AND 5 AND "gutTrend" BETWEEN 1 AND 5)
);

-- Histórico: o GUT (G×U×T) antes e depois de cada repriorização.
ALTER TABLE "WatchReview" ADD COLUMN "gutBefore" INTEGER;
ALTER TABLE "WatchReview" ADD COLUMN "gutAfter" INTEGER;

-- Precisa de decisão gerencial desde quando (nulo = não precisa).
ALTER TABLE "WatchItem" ADD COLUMN "needsDecisionAt" TIMESTAMPTZ(3);
