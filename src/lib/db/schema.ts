import { pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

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

/** A business using the receptionist. Owner and settings columns arrive in tasks 0.3 / 1.1. */
export const businesses = pgTable("businesses", {
  // UUIDs don't reveal how many businesses exist and can't be guessed from a neighbor's ID.
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  ...timestamps,
});

export type Business = typeof businesses.$inferSelect;
export type NewBusiness = typeof businesses.$inferInsert;
