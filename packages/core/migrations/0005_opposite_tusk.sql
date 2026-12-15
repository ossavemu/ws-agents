ALTER TABLE `appointments` ADD `reminder_stage` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `appointments` ADD `confirmed_at` integer;