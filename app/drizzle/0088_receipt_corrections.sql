CREATE TABLE `receipt_assignments` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`property_id` text NOT NULL,
	`supplier` text NOT NULL,
	`description` text NOT NULL,
	`recognized_supplier` text,
	`recognized_description` text,
	`match` text NOT NULL,
	`category_id` text NOT NULL,
	`allocation_key_id` text NOT NULL,
	`billing_circle_id` text,
	`allocable` integer DEFAULT false NOT NULL,
	`paused` integer DEFAULT false NOT NULL,
	`regions` text,
	`revision` text NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`property_id`) REFERENCES `properties`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`category_id`) REFERENCES `cost_categories`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`allocation_key_id`) REFERENCES `allocation_keys`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`billing_circle_id`) REFERENCES `billing_circles`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `receipt_assignments_match_idx` ON `receipt_assignments` (`account_id`,`property_id`,`match`);--> statement-breakpoint
CREATE INDEX `receipt_assignments_property_idx` ON `receipt_assignments` (`property_id`);--> statement-breakpoint
CREATE INDEX `receipt_assignments_category_idx` ON `receipt_assignments` (`category_id`);--> statement-breakpoint
CREATE INDEX `receipt_assignments_key_idx` ON `receipt_assignments` (`allocation_key_id`);--> statement-breakpoint
CREATE INDEX `receipt_assignments_circle_idx` ON `receipt_assignments` (`billing_circle_id`);--> statement-breakpoint
ALTER TABLE `documents` ADD `receipt_policy` text;--> statement-breakpoint
ALTER TABLE `documents` ADD `receipt_automatic` integer DEFAULT false NOT NULL;