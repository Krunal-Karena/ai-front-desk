CREATE TYPE "public"."widget_position" AS ENUM('right', 'left');--> statement-breakpoint
CREATE TABLE "rate_limits" (
	"key" text NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "rate_limits_key_window_start_pk" PRIMARY KEY("key","window_start")
);
--> statement-breakpoint
ALTER TABLE "businesses" ADD COLUMN "widget_color" text DEFAULT '#18181b' NOT NULL;--> statement-breakpoint
ALTER TABLE "businesses" ADD COLUMN "widget_greeting" text;--> statement-breakpoint
ALTER TABLE "businesses" ADD COLUMN "widget_position" "widget_position" DEFAULT 'right' NOT NULL;--> statement-breakpoint
CREATE INDEX "rate_limits_window_start_idx" ON "rate_limits" USING btree ("window_start");