CREATE TABLE `association_keys` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`property_id` text NOT NULL,
	`name` text NOT NULL,
	`name_key` text NOT NULL,
	`from_year` integer NOT NULL,
	`share` real NOT NULL,
	`total` real NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`property_id`) REFERENCES `properties`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `association_keys_account_id_idx` ON `association_keys` (`account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `association_keys_version_unique` ON `association_keys` (`property_id`,`name_key`,`from_year`);