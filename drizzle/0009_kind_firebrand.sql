ALTER TABLE "registration_performances" DROP CONSTRAINT "registration_performances_intro_check";--> statement-breakpoint
ALTER TABLE "registration_performances" ALTER COLUMN "participant_names" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "registration_performances" ALTER COLUMN "compere_introduction" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "cultural_edit_deadline_date" date;--> statement-breakpoint
ALTER TABLE "registration_performances" ADD CONSTRAINT "registration_performances_participant_names_check" CHECK ("registration_performances"."participant_names" is null or char_length(trim("registration_performances"."participant_names")) between 1 and 150);--> statement-breakpoint
ALTER TABLE "registration_performances" ADD CONSTRAINT "registration_performances_intro_check" CHECK ("registration_performances"."compere_introduction" is null or char_length(trim("registration_performances"."compere_introduction")) between 1 and 500);