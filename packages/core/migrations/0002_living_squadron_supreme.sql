CREATE TABLE `admins` (
	`email` text PRIMARY KEY NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `franchise_members` (
	`franchise_id` text NOT NULL,
	`email` text NOT NULL,
	`user_id` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	PRIMARY KEY(`franchise_id`, `email`),
	FOREIGN KEY (`franchise_id`) REFERENCES `franchises`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `franchise_members_email_idx` ON `franchise_members` (`email`);--> statement-breakpoint
CREATE TABLE `franchises` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`legal_name` text DEFAULT '' NOT NULL,
	`tax_id` text DEFAULT '' NOT NULL,
	`contact_email` text DEFAULT '' NOT NULL,
	`max_sessions` integer DEFAULT 1 NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`notes` text DEFAULT '' NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `invites` (
	`id` text PRIMARY KEY NOT NULL,
	`business_id` text NOT NULL,
	`email` text NOT NULL,
	`token` text NOT NULL,
	`created_by` text NOT NULL,
	`expires_at` integer NOT NULL,
	`accepted_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`business_id`) REFERENCES `businesses`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `invites_token_unique` ON `invites` (`token`);--> statement-breakpoint
CREATE INDEX `invites_business_idx` ON `invites` (`business_id`);--> statement-breakpoint
DROP INDEX "appointments_slot_idx";--> statement-breakpoint
DROP INDEX "appointments_business_time_idx";--> statement-breakpoint
DROP INDEX "availability_business_idx";--> statement-breakpoint
DROP INDEX "businesses_owner_id_unique";--> statement-breakpoint
DROP INDEX "businesses_slug_unique";--> statement-breakpoint
DROP INDEX "contacts_business_jid_idx";--> statement-breakpoint
DROP INDEX "contacts_business_last_idx";--> statement-breakpoint
DROP INDEX "franchise_members_email_idx";--> statement-breakpoint
DROP INDEX "invites_token_unique";--> statement-breakpoint
DROP INDEX "invites_business_idx";--> statement-breakpoint
DROP INDEX "messages_contact_idx";--> statement-breakpoint
DROP INDEX "messages_business_author_idx";--> statement-breakpoint
ALTER TABLE `businesses` ALTER COLUMN "owner_id" TO "owner_id" text;--> statement-breakpoint
CREATE UNIQUE INDEX `appointments_slot_idx` ON `appointments` (`business_id`,`starts_at`) WHERE status = 'booked';--> statement-breakpoint
CREATE INDEX `appointments_business_time_idx` ON `appointments` (`business_id`,`starts_at`);--> statement-breakpoint
CREATE INDEX `availability_business_idx` ON `availability` (`business_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `businesses_owner_id_unique` ON `businesses` (`owner_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `businesses_slug_unique` ON `businesses` (`slug`);--> statement-breakpoint
CREATE UNIQUE INDEX `contacts_business_jid_idx` ON `contacts` (`business_id`,`jid`) WHERE jid <> '';--> statement-breakpoint
CREATE INDEX `contacts_business_last_idx` ON `contacts` (`business_id`,`last_message_at`);--> statement-breakpoint
CREATE INDEX `messages_contact_idx` ON `messages` (`contact_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `messages_business_author_idx` ON `messages` (`business_id`,`author`,`created_at`);--> statement-breakpoint
ALTER TABLE `businesses` ADD `franchise_id` text REFERENCES franchises(id);--> statement-breakpoint
ALTER TABLE `businesses` ADD `status` text DEFAULT 'trial' NOT NULL;--> statement-breakpoint
ALTER TABLE `businesses` ADD `trial_ends_at` integer;--> statement-breakpoint
UPDATE `businesses` SET `status` = 'active' WHERE `plan` IN ('profesional', 'empresarial');--> statement-breakpoint
UPDATE `businesses` SET `trial_ends_at` = (unixepoch() * 1000) + 7 * 86400000 WHERE `status` = 'trial' AND `trial_ends_at` IS NULL;
