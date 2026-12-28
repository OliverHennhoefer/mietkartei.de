CREATE TABLE `loans` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`property_id` text NOT NULL,
	`bank` text NOT NULL,
	`principal` integer NOT NULL,
	`disbursement_date` text NOT NULL,
	`annual_rate` real NOT NULL,
	`payment` integer NOT NULL,
	`fixed_until_date` text NOT NULL,
	`lead_months` integer NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`property_id`) REFERENCES `properties`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `loans_account_id_idx` ON `loans` (`account_id`);--> statement-breakpoint
CREATE INDEX `loans_property_id_idx` ON `loans` (`property_id`);