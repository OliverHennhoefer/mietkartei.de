CREATE TABLE `assistant_actions` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`user_id` text NOT NULL,
	`tool` text NOT NULL,
	`input` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `assistant_actions_account_id_idx` ON `assistant_actions` (`account_id`);--> statement-breakpoint
CREATE TABLE `assistant_keys` (
	`account_id` text PRIMARY KEY NOT NULL,
	`provider` text NOT NULL,
	`ciphertext` text NOT NULL,
	`hint` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
ALTER TABLE `accounts` ADD `assistant_role` text DEFAULT 'help' NOT NULL;--> statement-breakpoint
ALTER TABLE `assistant_consents` ADD `user_id` text;--> statement-breakpoint
ALTER TABLE `assistant_consents` ADD `scope` text DEFAULT 'help' NOT NULL;