-- C32 — "Não necessário" na revisão do combinado (decisão do usuário em 03/12/2026, pedido
-- do Treinamento): o combinado não foi feito e deixou de fazer sentido. Encerra como
-- CANCELLED com o porquê, e o checkin/relato guarda o desfecho NOT_NEEDED — é por ele que o
-- cumprimento tira o combinado do total (derivado em query, D9/D19).
--
-- Aditiva (D23): só um valor novo no enum. O CHECK do checkin ("outcome" = 'DONE' OU
-- impeditivo preenchido) já exige o porquê também no NOT_NEEDED.
ALTER TYPE "CheckinOutcome" ADD VALUE IF NOT EXISTS 'NOT_NEEDED';

-- Módulo ligado só no Treinamento (dado de configuração, D32). Idempotente; sem o time
-- "treinamento" (banco de teste), não faz nada. Os outros times ligam pela tela de Times e acessos.
INSERT INTO "TeamModule" ("id", "teamId", "moduleKey", "isEnabled")
SELECT 'c32_module_' || t."id", t."id", 'AGREEMENT_NOT_NEEDED', true
FROM "Team" t
WHERE t."slug" = 'treinamento'
ON CONFLICT ("teamId", "moduleKey") DO NOTHING;
