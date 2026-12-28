CREATE TABLE `paperless_connections` (
	`account_id` text PRIMARY KEY NOT NULL,
	`base_url` text NOT NULL,
	`ciphertext` text NOT NULL,
	`tag_id` integer,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `paperless_imports` (
	`document_id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`instance_hash` text NOT NULL,
	`external_id` integer NOT NULL,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `paperless_imports_external_unique` ON `paperless_imports` (`account_id`,`instance_hash`,`external_id`);