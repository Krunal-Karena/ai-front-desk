-- No two appointments of one business may overlap in time. A unique index can't say
-- "overlaps", only "equal"; an exclusion constraint can: it rejects a new row if any
-- existing row has the same business_id (=) AND an overlapping time range (&&).
-- '[)' ranges include the start and exclude the end, so 9:00-9:30 and 9:30-10:00 touch
-- without overlapping. btree_gist lets the GiST index also compare plain uuids with =.
CREATE EXTENSION IF NOT EXISTS btree_gist;--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_no_overlap"
  EXCLUDE USING gist ("business_id" WITH =, tstzrange("starts_at", "ends_at", '[)') WITH &&);
