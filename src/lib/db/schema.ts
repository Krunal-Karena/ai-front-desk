import { sql } from "drizzle-orm";
import { index, integer, jsonb, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { BUSINESS_TYPES, DEFAULT_OPENING_HOURS, type OpeningHours } from "../business/settings";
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
    ...timestamps,
  },
  // Every dashboard query filters by owner, so index it.
  (table) => [index("businesses_owner_id_idx").on(table.ownerId)],
);

export type Business = typeof businesses.$inferSelect;
export type NewBusiness = typeof businesses.$inferInsert;
