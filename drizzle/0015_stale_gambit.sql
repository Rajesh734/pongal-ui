ALTER TABLE "events" ADD COLUMN "cancelled_by" text;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "cancelled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "registration_refunds" ADD COLUMN "zelle_destination" text;--> statement-breakpoint
ALTER TABLE "registration_refunds" ADD COLUMN "zelle_reference" text;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_cancellation_attribution_check" CHECK (("events"."cancelled_at" is null and "events"."cancelled_by" is null) or ("events"."cancelled_at" is not null and char_length(trim("events"."cancelled_by")) between 1 and 254));--> statement-breakpoint
ALTER TABLE "registration_refunds" ADD CONSTRAINT "registration_refunds_zelle_destination_check" CHECK ("registration_refunds"."zelle_destination" is null or char_length(trim("registration_refunds"."zelle_destination")) between 3 and 254);--> statement-breakpoint
ALTER TABLE "registration_refunds" ADD CONSTRAINT "registration_refunds_zelle_reference_check" CHECK ("registration_refunds"."zelle_reference" is null or char_length(trim("registration_refunds"."zelle_reference")) between 1 and 150);