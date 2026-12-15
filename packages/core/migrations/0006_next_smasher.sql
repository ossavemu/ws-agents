ALTER TABLE `businesses` ALTER COLUMN "timezone" TO "timezone" text NOT NULL DEFAULT 'America/Mexico_City';--> statement-breakpoint
-- 0002 dropped these three indexes and never created them again.
CREATE INDEX IF NOT EXISTS `franchise_members_email_idx` ON `franchise_members` (`email`);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `invites_token_unique` ON `invites` (`token`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `invites_business_idx` ON `invites` (`business_id`);
