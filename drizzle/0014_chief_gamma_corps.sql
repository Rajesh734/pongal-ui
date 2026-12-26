CREATE TABLE "registration_refunds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"registration_id" uuid NOT NULL,
	"amount_cents" integer NOT NULL,
	"completed_by" text NOT NULL,
	"completed_at" timestamp with time zone NOT NULL,
	"notification_status" text DEFAULT 'pending' NOT NULL,
	"notification_sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "registration_refunds_amount_check" CHECK ("registration_refunds"."amount_cents" > 0),
	CONSTRAINT "registration_refunds_notification_status_check" CHECK ("registration_refunds"."notification_status" in ('pending','sent','failed')),
	CONSTRAINT "registration_refunds_notification_sent_at_check" CHECK (("registration_refunds"."notification_status" = 'sent' and "registration_refunds"."notification_sent_at" is not null) or ("registration_refunds"."notification_status" in ('pending','failed') and "registration_refunds"."notification_sent_at" is null))
);
--> statement-breakpoint
ALTER TABLE "registration_payments" DROP CONSTRAINT "registration_payments_registration_id_unique";--> statement-breakpoint
ALTER TABLE "registration_refunds" ADD CONSTRAINT "registration_refunds_registration_id_registrations_id_fk" FOREIGN KEY ("registration_id") REFERENCES "public"."registrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "registration_refunds_registration_idx" ON "registration_refunds" USING btree ("registration_id");--> statement-breakpoint
CREATE INDEX "registration_payments_registration_idx" ON "registration_payments" USING btree ("registration_id");--> statement-breakpoint
CREATE UNIQUE INDEX "registration_payments_one_pending_idx" ON "registration_payments" USING btree ("registration_id") WHERE "registration_payments"."status" = 'pending';