CREATE TABLE `room_agreements` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`lease_id` text NOT NULL,
	`category_id` text NOT NULL,
	`valid_from` text NOT NULL,
	`cost_key` text NOT NULL,
	`share` integer,
	`billing` text NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`lease_id`) REFERENCES `leases`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`category_id`) REFERENCES `cost_categories`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `room_agreements_account_idx` ON `room_agreements` (`account_id`);--> statement-breakpoint
CREATE INDEX `room_agreements_category_idx` ON `room_agreements` (`category_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `room_agreements_lease_category_date` ON `room_agreements` (`lease_id`,`category_id`,`valid_from`);--> statement-breakpoint
CREATE TABLE `room_plans` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`unit_id` text NOT NULL,
	`valid_from` text NOT NULL,
	`shared_key` text NOT NULL,
	`cost_key` text NOT NULL,
	`shares` text NOT NULL,
	`vacancy_persons` integer NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`unit_id`) REFERENCES `units`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `room_plans_account_idx` ON `room_plans` (`account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `room_plans_unit_date` ON `room_plans` (`unit_id`,`valid_from`);