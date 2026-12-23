CREATE TYPE "public"."business_type" AS ENUM('clinic', 'salon', 'restaurant', 'other');--> statement-breakpoint
ALTER TABLE "businesses" ADD COLUMN "type" "business_type" DEFAULT 'other' NOT NULL;--> statement-breakpoint
ALTER TABLE "businesses" ADD COLUMN "timezone" text DEFAULT 'America/New_York' NOT NULL;--> statement-breakpoint
ALTER TABLE "businesses" ADD COLUMN "opening_hours" jsonb DEFAULT '{"mon":[{"open":"09:00","close":"17:00"}],"tue":[{"open":"09:00","close":"17:00"}],"wed":[{"open":"09:00","close":"17:00"}],"thu":[{"open":"09:00","close":"17:00"}],"fri":[{"open":"09:00","close":"17:00"}],"sat":[],"sun":[]}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "businesses" ADD COLUMN "appointment_minutes" integer DEFAULT 30 NOT NULL;--> statement-breakpoint
ALTER TABLE "businesses" ADD COLUMN "handoff_email" text;--> statement-breakpoint
ALTER TABLE "businesses" ADD COLUMN "handoff_phone" text;--> statement-breakpoint
ALTER TABLE "businesses" ADD COLUMN "allowed_origins" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "businesses" ADD COLUMN "public_key" text NOT NULL;--> statement-breakpoint
ALTER TABLE "businesses" ADD CONSTRAINT "businesses_public_key_unique" UNIQUE("public_key");