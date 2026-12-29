CREATE TABLE `instalment_agreements` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`lease_id` text NOT NULL,
	`charge_id` text NOT NULL,
	`rent_month` text NOT NULL,
	`charge_due_date` text NOT NULL,
	`charge_amount` integer NOT NULL,
	`designated_at_start` integer NOT NULL,
	`amount` integer NOT NULL,
	`start_date` text NOT NULL,
	`terms` text NOT NULL,
	`end_date` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`lease_id`) REFERENCES `leases`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `instalment_agreements_account_idx` ON `instalment_agreements` (`account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `instalment_agreements_rent_unique` ON `instalment_agreements` (`lease_id`,`rent_month`);--> statement-breakpoint
CREATE UNIQUE INDEX `instalment_agreements_active_unique` ON `instalment_agreements` (`lease_id`) WHERE "instalment_agreements"."end_date" is null;