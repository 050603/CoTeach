-- Reuse a valid equivalent index if one was installed manually. A partial
-- index cannot serve every classroom event cursor and is not equivalent.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_index AS i
    JOIN pg_class AS t ON t.oid = i.indrelid
    JOIN pg_namespace AS n ON n.oid = t.relnamespace
    JOIN pg_class AS idx ON idx.oid = i.indexrelid
    JOIN pg_am AS am ON am.oid = idx.relam
    WHERE n.nspname = 'public' AND t.relname = 'DomainEvent'
      AND am.amname = 'btree' AND i.indisvalid AND i.indisready
      AND i.indpred IS NULL AND i.indexprs IS NULL
      AND i.indnkeyatts = 3
      AND pg_get_indexdef(i.indexrelid, 1, true) = '"classroomInstanceId"'
      AND pg_get_indexdef(i.indexrelid, 2, true) = '"createdAt"'
      AND pg_get_indexdef(i.indexrelid, 3, true) = 'id'
  ) THEN
    CREATE INDEX "DomainEvent_classroomInstanceId_createdAt_id_idx"
      ON public."DomainEvent"("classroomInstanceId", "createdAt", "id");
  END IF;
END $$;
