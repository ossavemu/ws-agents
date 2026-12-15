CREATE TABLE `knowledge_gaps` (
	`id` text PRIMARY KEY NOT NULL,
	`business_id` text NOT NULL,
	`topic` text NOT NULL,
	`key` text NOT NULL,
	`question` text DEFAULT '' NOT NULL,
	`count` integer DEFAULT 1 NOT NULL,
	`last_asked_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`resolved_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`business_id`) REFERENCES `businesses`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `knowledge_gaps_business_key_idx` ON `knowledge_gaps` (`business_id`,`key`);