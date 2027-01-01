import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  vector,
} from "drizzle-orm/pg-core";
import { BUSINESS_TYPES, DEFAULT_OPENING_HOURS, type OpeningHours } from "../business/settings";
import { MESSAGE_ROLES, type Citation, type StoredToolCall } from "../chat/types";
import { EMBEDDING_DIMENSIONS } from "../embeddings/models";
import type { CrawlState } from "../ingestion/crawl";
import { INGESTION_STATUSES } from "../ingestion/status";
import { LLM_CALL_KINDS } from "../llm/call-kinds";
import { SOURCE_STATUSES, SOURCE_TYPES } from "../sources/input";
import { DEFAULT_WIDGET_COLOR, WIDGET_POSITIONS } from "../widget/appearance";
import { user } from "./auth-schema";

export * from "./auth-schema";

/**
 * Database schema, the single source of truth for tables.
 * Change it here, then run `pnpm db:generate` to produce a SQL migration in drizzle/.
 */

/** Shared timestamp columns. `timestamptz` stores an absolute instant (UTC internally). */
const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};

/** Drives per-type behavior later (e.g. "no medical advice" rules for clinics). */
export const businessType = pgEnum("business_type", BUSINESS_TYPES);
/** Which bottom corner of the business's site the widget's launcher sits in. */
export const widgetPosition = pgEnum("widget_position", WIDGET_POSITIONS);

/** A business using the receptionist. Values are validated by businessSettingsSchema. */
export const businesses = pgTable(
  "businesses",
  {
    // UUIDs don't reveal how many businesses exist and can't be guessed from a neighbor's ID.
    id: uuid("id").primaryKey().defaultRandom(),
    // The signed-in user who manages this business (one owner; teams are out of scope).
    ownerId: text("owner_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    type: businessType("type").notNull().default("other"),
    // IANA name ("America/Chicago"), not an offset: offsets change with DST.
    timezone: text("timezone").notNull().default("America/New_York"),
    // Weekly schedule; always read/written whole, so jsonb instead of a separate table.
    openingHours: jsonb("opening_hours")
      .$type<OpeningHours>()
      .notNull()
      .default(DEFAULT_OPENING_HOURS),
    appointmentMinutes: integer("appointment_minutes").notNull().default(30),
    // Where "talk to a human" requests go.
    handoffEmail: text("handoff_email"),
    handoffPhone: text("handoff_phone"),
    // Websites allowed to embed the widget, as normalized origins ("https://example.com").
    allowedOrigins: text("allowed_origins")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    // Identifies the business in the widget's <script> tag. Public, not a secret.
    publicKey: text("public_key").notNull().unique(),
    // Widget look: brand color ("#rrggbb"), greeting (null = the default one), corner.
    widgetColor: text("widget_color").notNull().default(DEFAULT_WIDGET_COLOR),
    widgetGreeting: text("widget_greeting"),
    widgetPosition: widgetPosition("widget_position").notNull().default("right"),
    ...timestamps,
  },
  // Every dashboard query filters by owner, so index it.
  (table) => [index("businesses_owner_id_idx").on(table.ownerId)],
);

export type Business = typeof businesses.$inferSelect;
export type NewBusiness = typeof businesses.$inferInsert;

export const sourceType = pgEnum("source_type", SOURCE_TYPES);
export const sourceStatus = pgEnum("source_status", SOURCE_STATUSES);

/**
 * Knowledge a business gives us: a website to crawl, pasted FAQs, or an uploaded file.
 * For FAQs and files we keep only the extracted text (no file storage needed).
 * Ingestion (Phase 2) turns sources into chunks + embeddings and updates `status`.
 */
export const sources = pgTable(
  "sources",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id, { onDelete: "cascade" }),
    type: sourceType("type").notNull(),
    status: sourceStatus("status").notNull().default("pending"),
    title: text("title").notNull(),
    url: text("url"), // type = url
    content: text("content"), // type = faq | file (normalized plain text)
    fileName: text("file_name"), // type = file
    byteSize: integer("byte_size"), // type = file (original upload size)
    error: text("error"), // why ingestion failed, shown to the owner
    ...timestamps,
  },
  (table) => [
    index("sources_business_id_idx").on(table.businessId),
    // The same website can't be added twice to one business. NULL urls (faq/file) don't collide.
    uniqueIndex("sources_business_id_url_unique").on(table.businessId, table.url),
    // The database itself guarantees each type has the field it needs.
    check(
      "sources_type_fields_check",
      sql`(${table.type} = 'url' and ${table.url} is not null)
        or (${table.type} <> 'url' and ${table.content} is not null)`,
    ),
  ],
);

export type Source = typeof sources.$inferSelect;

/**
 * Pieces of a source's text, each with its embedding: what retrieval searches.
 * A URL source produces chunks for many pages (`source_url`); FAQ/file sources have none.
 */
export const chunks = pgTable(
  "chunks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Denormalized from the source so every retrieval query can filter by tenant directly.
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id, { onDelete: "cascade" }),
    sourceId: uuid("source_id")
      .notNull()
      .references(() => sources.id, { onDelete: "cascade" }),
    sourceUrl: text("source_url"), // page the chunk came from (citations); null for faq/file
    chunkIndex: integer("chunk_index").notNull(), // position within its page/document
    title: text("title").notNull(),
    headingPath: text("heading_path")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    content: text("content").notNull(),
    tokenCount: integer("token_count").notNull(),
    // Fixed length: must equal EMBEDDING_DIMENSIONS (src/lib/embeddings/models.ts).
    embedding: vector("embedding", { dimensions: EMBEDDING_DIMENSIONS }).notNull(),
    // Which model made the vector. Vectors from different models aren't comparable, so
    // after a model change retrieval must only use (and ingestion must redo) matching rows.
    embeddingModel: text("embedding_model").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("chunks_business_id_idx").on(table.businessId),
    // One row per position per page. NULLS NOT DISTINCT: faq/file chunks (null url) collide too.
    unique("chunks_source_page_index_unique")
      .on(table.sourceId, table.sourceUrl, table.chunkIndex)
      .nullsNotDistinct(),
    // Approximate nearest-neighbour index for cosine distance (the `<=>` operator).
    index("chunks_embedding_hnsw_idx").using("hnsw", table.embedding.op("vector_cosine_ops")),
  ],
);

export type ChunkRow = typeof chunks.$inferSelect;

/**
 * One page of a source, as last crawled (a faq/file source has a single page, url null).
 * Kept between ingestion runs so a re-run can skip pages whose content hasn't changed:
 * `content_hash` is the latest text's hash; `embedded_hash` records what the stored chunks
 * were made from, as "<embedding model>:<content hash>" (embeddedKey() in ingestion.ts).
 * If that isn't "<current model>:<content_hash>", the page needs (re-)embedding.
 */
export const sourcePages = pgTable(
  "source_pages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id, { onDelete: "cascade" }),
    sourceId: uuid("source_id")
      .notNull()
      .references(() => sources.id, { onDelete: "cascade" }),
    url: text("url"),
    title: text("title").notNull(),
    text: text("text").notNull(),
    contentHash: text("content_hash").notNull(),
    embeddedHash: text("embedded_hash"),
    // The job that last saw this page; pages not seen by a finished crawl were removed.
    lastJobId: uuid("last_job_id").notNull(),
    ...timestamps,
  },
  (table) => [
    unique("source_pages_source_url_unique").on(table.sourceId, table.url).nullsNotDistinct(),
    index("source_pages_business_id_idx").on(table.businessId),
  ],
);

export type SourcePage = typeof sourcePages.$inferSelect;

export const ingestionStatus = pgEnum("ingestion_status", INGESTION_STATUSES);

/**
 * A run of "turn this source into chunks". Serverless functions are short-lived, so a job
 * is advanced by many small steps; everything a step needs to continue lives in this row.
 */
export const ingestionJobs = pgTable(
  "ingestion_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id, { onDelete: "cascade" }),
    sourceId: uuid("source_id")
      .notNull()
      .references(() => sources.id, { onDelete: "cascade" }),
    status: ingestionStatus("status").notNull().default("queued"),
    // The crawler's queue and seen-list between steps (plain JSON by design, see crawl.ts).
    crawlState: jsonb("crawl_state").$type<CrawlState>(),
    pagesFound: integer("pages_found").notNull().default(0),
    pagesSkipped: integer("pages_skipped").notNull().default(0),
    pagesEmbedded: integer("pages_embedded").notNull().default(0),
    pagesUnchanged: integer("pages_unchanged").notNull().default(0),
    pagesRemoved: integer("pages_removed").notNull().default(0),
    chunksWritten: integer("chunks_written").notNull().default(0),
    // Failed steps so far; the job fails for good after MAX_STEP_ATTEMPTS in a row.
    attempts: integer("attempts").notNull().default(0),
    error: text("error"),
    // Lease: a step that claims the job sets this a little into the future. Others skip the
    // job until then, so two steps never run it at once; if a step crashes, it expires.
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    index("ingestion_jobs_business_id_idx").on(table.businessId),
    // At most one unfinished job per source.
    uniqueIndex("ingestion_jobs_one_active_per_source")
      .on(table.sourceId)
      .where(sql`${table.status} not in ('done', 'failed')`),
  ],
);

export type IngestionJob = typeof ingestionJobs.$inferSelect;

/**
 * One chat between a website visitor and a business's receptionist. Visitors are anonymous:
 * the random id is what the widget keeps to continue the chat, so it's never listed or
 * exposed to anyone else.
 */
export const conversations = pgTable(
  "conversations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id, { onDelete: "cascade" }),
    // Set when the receptionist hands the chat to staff (handoff_to_human). A timestamp
    // rather than a boolean: it says whether *and* when, and the inbox sorts by it.
    handoffRequestedAt: timestamp("handoff_requested_at", { withTimezone: true }),
    // Why, in the model's words (sensitive numbers redacted).
    handoffReason: text("handoff_reason"),
    ...timestamps, // updated_at = last activity
  },
  (table) => [
    index("conversations_business_id_idx").on(table.businessId, table.updatedAt),
    // The inbox lists only handed-off chats: a partial index holds just those rows.
    index("conversations_handoff_idx")
      .on(table.businessId, table.handoffRequestedAt)
      .where(sql`${table.handoffRequestedAt} is not null`),
  ],
);

export type Conversation = typeof conversations.$inferSelect;

export const messageRole = pgEnum("message_role", MESSAGE_ROLES);

/**
 * The visible transcript: what the visitor typed and what the receptionist answered.
 * Retrieved sources aren't stored here (they're rebuilt per turn); only the citations the
 * answer actually used, so the UI can link them later.
 */
export const messages = pgTable(
  "messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Denormalized from the conversation so every read can filter by tenant directly.
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    role: messageRole("role").notNull(),
    content: text("content").notNull(),
    citations: jsonb("citations")
      .$type<Citation[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    // Assistant messages only: why the model stopped and which model answered.
    stopReason: text("stop_reason"),
    model: text("model"),
    // Assistant messages only: the tools this answer used (for the transcript view).
    toolCalls: jsonb("tool_calls")
      .$type<StoredToolCall[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    // Assistant messages only: the turn as the visitor felt it, in ms. Time to the first
    // word on screen, and until the answer was complete (all model calls and tools).
    ttftMs: integer("ttft_ms"),
    latencyMs: integer("latency_ms"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("messages_conversation_id_idx").on(table.conversationId, table.createdAt),
    // Metrics read "this business's messages over a time range".
    index("messages_business_id_created_at_idx").on(table.businessId, table.createdAt),
  ],
);

export type MessageRow = typeof messages.$inferSelect;

export const llmCallKind = pgEnum("llm_call_kind", LLM_CALL_KINDS);

/**
 * One row per paid model call (chat or embedding): what it cost and how long it took.
 * Written by the logging wrappers in src/lib/llm/logging.ts and
 * src/lib/embeddings/logging.ts, never by the adapters themselves. Feeds the metrics
 * dashboard (task 7.1) and the evals' cost and latency columns.
 */
export const llmCalls = pgTable(
  "llm_calls",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id, { onDelete: "cascade" }),
    // The chat this call belongs to; null for ingestion and dashboard tools. Deleting a
    // conversation keeps its cost rows (set null): spending history must still add up.
    conversationId: uuid("conversation_id").references(() => conversations.id, {
      onDelete: "set null",
    }),
    kind: llmCallKind("kind").notNull(),
    provider: text("provider").notNull(),
    // What we asked for, and what answered (they differ after a refusal fallback).
    model: text("model").notNull(),
    servedModel: text("served_model"),
    stopReason: text("stop_reason"),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
    // Exact decimal, not float: costs are summed over thousands of rows. Null = no price.
    costUsd: numeric("cost_usd", { precision: 12, scale: 8, mode: "number" }),
    // Time to first visible token (chat only) and total time, in milliseconds.
    ttftMs: integer("ttft_ms"),
    latencyMs: integer("latency_ms").notNull(),
    // Set when the call failed (or was cancelled); tokens may then be 0.
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Metrics read "this business's calls over a time range".
    index("llm_calls_business_id_created_at_idx").on(table.businessId, table.createdAt),
    index("llm_calls_conversation_id_idx").on(table.conversationId),
  ],
);

export type LLMCallRow = typeof llmCalls.$inferSelect;
export type NewLLMCall = typeof llmCalls.$inferInsert;

/**
 * Appointments booked by the receptionist (the mock calendar). Times are absolute
 * instants (timestamptz); the business's timezone turns them into wall-clock times.
 *
 * Double booking is impossible at the database level: an exclusion constraint (added by
 * hand in migration 0012, since Drizzle can't express it) rejects any row whose time range
 * overlaps another row of the same business. That holds even when two visitors book the
 * same slot at the same instant, which an "is it free?" check in app code can't promise.
 */
export const appointments = pgTable(
  "appointments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id, { onDelete: "cascade" }),
    // The chat that booked it. Deleting the chat keeps the booking.
    conversationId: uuid("conversation_id").references(() => conversations.id, {
      onDelete: "set null",
    }),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    name: text("name").notNull(),
    // At least one way to reach the visitor (checked below and by the tool's schema).
    phone: text("phone"),
    email: text("email"),
    // A short visit type ("cleaning"). No health details: see the tool's description.
    service: text("service"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("appointments_business_id_starts_at_idx").on(table.businessId, table.startsAt),
    check("appointments_ends_after_start_check", sql`${table.endsAt} > ${table.startsAt}`),
    check(
      "appointments_contact_check",
      sql`${table.phone} is not null or ${table.email} is not null`,
    ),
  ],
);

export type Appointment = typeof appointments.$inferSelect;

/**
 * Visitors who want the business to follow up (capture_lead): a callback, a quote, a
 * question the receptionist couldn't answer. Structured fields instead of one blob of chat
 * text, so the inbox can show and sort them, and a CRM export later is a straight mapping.
 *
 * One lead per conversation: when the model calls capture_lead again with corrected
 * details, the row is updated (unique conversation_id + upsert), not duplicated.
 */
export const leads = pgTable(
  "leads",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id, { onDelete: "cascade" }),
    // Deleting the chat keeps the lead (set null); several null rows don't clash.
    conversationId: uuid("conversation_id")
      .unique("leads_conversation_id_unique")
      .references(() => conversations.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    phone: text("phone"),
    email: text("email"),
    // What they want, in a few words ("quote for a wedding party of 6").
    intent: text("intent").notNull(),
    // Free text on purpose: "weekday mornings" isn't a slot the calendar can hold.
    preferredTime: text("preferred_time"),
    notes: text("notes"),
    ...timestamps,
  },
  (table) => [
    index("leads_business_id_created_at_idx").on(table.businessId, table.createdAt),
    check("leads_contact_check", sql`${table.phone} is not null or ${table.email} is not null`),
  ],
);

export type Lead = typeof leads.$inferSelect;

/**
 * Fixed-window rate-limit counters (see src/lib/rate-limit/). One row per limit key and
 * window, e.g. ("chat:ip:<hash>", 12:04:00) → 7 requests so far. Not business-owned data:
 * keys are opaque, and rows older than a day are pruned.
 */
export const rateLimits = pgTable(
  "rate_limits",
  {
    key: text("key").notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    count: integer("count").notNull().default(0),
  },
  (table) => [
    // The upsert's conflict target, and the lookup for every check.
    primaryKey({ columns: [table.key, table.windowStart] }),
    // Pruning deletes by age.
    index("rate_limits_window_start_idx").on(table.windowStart),
  ],
);
