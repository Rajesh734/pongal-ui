ALTER TABLE "households" DROP CONSTRAINT "households_whatsapp_consent_check";--> statement-breakpoint
ALTER TABLE "registrations" DROP CONSTRAINT "registrations_whatsapp_consent_check";--> statement-breakpoint
ALTER TABLE "registration_attendees" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "registrations" ADD COLUMN "edit_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "registrations" ADD COLUMN "edit_enabled_by" text;--> statement-breakpoint
ALTER TABLE "registrations" ADD COLUMN "edit_enabled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "households" ADD CONSTRAINT "households_whatsapp_consent_check" CHECK (("households"."whatsapp_e164" is null and "households"."whatsapp_consent_at" is null) or ("households"."whatsapp_e164" ~ '^\+[1-9][0-9]{7,14}$'));--> statement-breakpoint
ALTER TABLE "registrations" ADD CONSTRAINT "registrations_whatsapp_consent_check" CHECK (("registrations"."contact_whatsapp_e164" is null and "registrations"."whatsapp_consent_at" is null) or ("registrations"."contact_whatsapp_e164" ~ '^\+[1-9][0-9]{7,14}$'));