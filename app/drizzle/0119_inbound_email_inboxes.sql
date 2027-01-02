CREATE TABLE `inbound_email_inboxes` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`default_property_id` text,
	`default_category` text,
	`last_received_at` integer,
	`received_count` integer DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`default_property_id`) REFERENCES `properties`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `inbound_email_inboxes_account_id_unique` ON `inbound_email_inboxes` (`account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `inbound_email_inboxes_token_hash_unique` ON `inbound_email_inboxes` (`token_hash`);--> statement-breakpoint
CREATE INDEX `inbound_email_inboxes_default_property_id_idx` ON `inbound_email_inboxes` (`default_property_id`);