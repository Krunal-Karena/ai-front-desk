-- source_pages.embedded_hash changes meaning from "<content hash>" to
-- "<embedding model>:<content hash>", so a model change triggers re-embedding.
-- Existing rows take the model from their stored chunks. Pages without chunks (empty
-- text) keep the old value and are simply embedded again on the next run.
UPDATE "source_pages" AS p
SET "embedded_hash" = c."embedding_model" || ':' || p."embedded_hash"
FROM (
  SELECT DISTINCT ON ("source_id", "source_url") "source_id", "source_url", "embedding_model"
  FROM "chunks"
  ORDER BY "source_id", "source_url", "created_at" DESC
) AS c
WHERE p."embedded_hash" IS NOT NULL
  AND p."embedded_hash" NOT LIKE '%:%'
  AND c."source_id" = p."source_id"
  AND c."source_url" IS NOT DISTINCT FROM p."url";
