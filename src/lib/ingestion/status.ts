/**
 * Ingestion job states:
 *
 *   queued ──► crawling ──► embedding ──► done
 *      │           │            │
 *      └───────────┴────────────┴──────► failed
 *
 * queued:    created, no step has run yet. faq/file sources skip straight to embedding.
 * crawling:  each step fetches a few pages and stores their text + content hash.
 * embedding: each step chunks + embeds a few pages whose content changed.
 * done / failed: finished; a new job is needed to run again.
 */
export const INGESTION_STATUSES = ["queued", "crawling", "embedding", "done", "failed"] as const;
export type IngestionStatus = (typeof INGESTION_STATUSES)[number];

export const ACTIVE_STATUSES = ["queued", "crawling", "embedding"] as const;

export function isActive(status: IngestionStatus): boolean {
  return (ACTIVE_STATUSES as readonly string[]).includes(status);
}
