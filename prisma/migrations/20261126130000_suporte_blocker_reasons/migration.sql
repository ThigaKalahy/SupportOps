-- C28 — motivos de impeditivo do Suporte (decisão do usuário em 26/11/2026): no lugar de
-- "Dependência de terceiro", motivos que dizem de quem se espera — publicação, fornecedor,
-- desenvolvimento e outra área ("Aguardando cliente" já existe). Todos EXTERNAL (D18).
--
-- Dado de catálogo, só no time "suporte" (D31). Nada é apagado nem reescrito (D23):
-- "Dependência de terceiro" só é DESATIVADO — as revisões antigas continuam com ele, e ele
-- some apenas da escolha. Idempotente: motivo que o time já tem (pelo nome, sem caixa) não
-- é criado de novo. Sem o time "suporte" (banco de teste), não faz nada.
DO $$
DECLARE
  t RECORD;
  base INT;
  lbl TEXT;
  labels TEXT[] := ARRAY['Aguardando publicação', 'Aguardando fornecedor', 'Aguardando desenvolvimento', 'Aguardando outra área'];
  missing TEXT[] := ARRAY[]::TEXT[];
BEGIN
  SELECT "id", "organizationId" INTO t FROM "Team" WHERE "slug" = 'suporte';
  IF NOT FOUND THEN
    RETURN;
  END IF;

  FOREACH lbl IN ARRAY labels LOOP
    IF NOT EXISTS (SELECT 1 FROM "BlockerReason" WHERE "teamId" = t."id" AND lower("label") = lower(lbl)) THEN
      missing := missing || lbl;
    END IF;
  END LOOP;

  IF cardinality(missing) > 0 THEN
    -- Entram onde estava "Dependência de terceiro"; sem ele, no fim da lista.
    SELECT "order" INTO base FROM "BlockerReason"
      WHERE "teamId" = t."id" AND lower("label") = lower('Dependência de terceiro')
      ORDER BY "order" LIMIT 1;
    IF base IS NULL THEN
      SELECT coalesce(max("order"), 0) INTO base FROM "BlockerReason" WHERE "teamId" = t."id";
    END IF;

    UPDATE "BlockerReason" SET "order" = "order" + cardinality(missing)
      WHERE "teamId" = t."id" AND "order" > base;

    FOR i IN 1 .. cardinality(missing) LOOP
      INSERT INTO "BlockerReason" ("id", "teamId", "organizationId", "label", "category", "isActive", "order")
      VALUES ('br_' || replace(gen_random_uuid()::text, '-', ''), t."id", t."organizationId", missing[i], 'EXTERNAL', true, base + i);
    END LOOP;
  END IF;

  UPDATE "BlockerReason" SET "isActive" = false
    WHERE "teamId" = t."id" AND lower("label") = lower('Dependência de terceiro');
END $$;
