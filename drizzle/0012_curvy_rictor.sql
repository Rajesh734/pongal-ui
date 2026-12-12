CREATE TABLE "feedback_submissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"submission_timing" text NOT NULL,
	"name" text,
	"email" text,
	"registration_status" text,
	"household_priorities" text[] DEFAULT '{}'::text[] NOT NULL,
	"adult_ticket_price" text,
	"child_ticket_price" text,
	"suggested_venue_name" text,
	"estimated_venue_rental_price" numeric(12, 2),
	"venue_notes" text,
	"suggestions_feedback" text NOT NULL,
	"user_id" uuid,
	"client_ip_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feedback_submissions_timing_check" CHECK ("feedback_submissions"."submission_timing" in ('before_event','after_event')),
	CONSTRAINT "feedback_submissions_registration_status_check" CHECK ("feedback_submissions"."registration_status" is null or "feedback_submissions"."registration_status" in ('already_registered','planning_to_register','feedback_only')),
	CONSTRAINT "feedback_submissions_adult_ticket_price_check" CHECK ("feedback_submissions"."adult_ticket_price" is null or "feedback_submissions"."adult_ticket_price" in ('usd_30','usd_35','flexible')),
	CONSTRAINT "feedback_submissions_child_ticket_price_check" CHECK ("feedback_submissions"."child_ticket_price" is null or "feedback_submissions"."child_ticket_price" in ('usd_20','usd_25','flexible')),
	CONSTRAINT "feedback_submissions_name_check" CHECK ("feedback_submissions"."name" is null or char_length("feedback_submissions"."name") <= 100),
	CONSTRAINT "feedback_submissions_email_check" CHECK ("feedback_submissions"."email" is null or char_length("feedback_submissions"."email") <= 150),
	CONSTRAINT "feedback_submissions_venue_name_check" CHECK ("feedback_submissions"."suggested_venue_name" is null or char_length("feedback_submissions"."suggested_venue_name") <= 150),
	CONSTRAINT "feedback_submissions_venue_notes_check" CHECK ("feedback_submissions"."venue_notes" is null or char_length("feedback_submissions"."venue_notes") <= 300),
	CONSTRAINT "feedback_submissions_suggestions_check" CHECK (char_length("feedback_submissions"."suggestions_feedback") between 1 and 2000),
	CONSTRAINT "feedback_submissions_rental_price_check" CHECK ("feedback_submissions"."estimated_venue_rental_price" is null or "feedback_submissions"."estimated_venue_rental_price" >= 0),
	CONSTRAINT "feedback_submissions_client_ip_hash_check" CHECK ("feedback_submissions"."client_ip_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "feedback_submissions" ADD CONSTRAINT "feedback_submissions_user_id_households_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."households"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "feedback_submissions_created_at_idx" ON "feedback_submissions" USING btree ("created_at");