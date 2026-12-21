import { index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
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

/** A business using the receptionist. Settings columns arrive in task 1.1. */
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
    ...timestamps,
  },
  // Every dashboard query filters by owner, so index it.
  (table) => [index("businesses_owner_id_idx").on(table.ownerId)],
);

export type Business = typeof businesses.$inferSelect;
export type NewBusiness = typeof businesses.$inferInsert;
