CREATE TABLE `tax_self_use` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`unit_id` text NOT NULL,
	`start_date` text NOT NULL,
	`end_date` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`unit_id`) REFERENCES `units`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `tax_self_use_account_id_idx` ON `tax_self_use` (`account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `tax_self_use_unit_start_unique` ON `tax_self_use` (`unit_id`,`start_date`);--> statement-breakpoint
ALTER TABLE `association_statements` ADD `tax_rental_share` real;--> statement-breakpoint
ALTER TABLE `association_statements` ADD `maintenance_years` integer;--> statement-breakpoint
ALTER TABLE `association_statements` ADD `maintenance_end_year` integer;--> statement-breakpoint
ALTER TABLE `expenses` ADD `tax_rental_share` real;--> statement-breakpoint
ALTER TABLE `expenses` ADD `maintenance_years` integer;--> statement-breakpoint
ALTER TABLE `expenses` ADD `maintenance_end_year` integer;--> statement-breakpoint
ALTER TABLE `tax_years` ADD `rental_share` real;