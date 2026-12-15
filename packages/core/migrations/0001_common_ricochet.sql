ALTER TABLE `businesses` ADD `plan` text DEFAULT 'prueba' NOT NULL;--> statement-breakpoint
ALTER TABLE `contacts` ADD `blocked_until` integer;--> statement-breakpoint
ALTER TABLE `contacts` ADD `flag` text DEFAULT '' NOT NULL;--> statement-breakpoint
CREATE INDEX `messages_business_author_idx` ON `messages` (`business_id`,`author`,`created_at`);