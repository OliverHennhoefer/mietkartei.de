CREATE TABLE `co_owners` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`name` text NOT NULL,
	`iban` text,
	`tax_number` text,
	`datev_advisor_number` text,
	`datev_client_number` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `co_owners_account_name_unique` ON `co_owners` (`account_id`,`name`);--> statement-breakpoint
CREATE TABLE `property_shares` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`property_id` text NOT NULL,
	`co_owner_id` text NOT NULL,
	`from_year` integer NOT NULL,
	`basis_points` integer NOT NULL,
	`position` integer NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`property_id`) REFERENCES `properties`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`co_owner_id`) REFERENCES `co_owners`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `property_shares_account_id_idx` ON `property_shares` (`account_id`);--> statement-breakpoint
CREATE INDEX `property_shares_co_owner_id_idx` ON `property_shares` (`co_owner_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `property_shares_owner_unique` ON `property_shares` (`property_id`,`from_year`,`co_owner_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `property_shares_position_unique` ON `property_shares` (`property_id`,`from_year`,`position`);