CREATE TABLE `deadline_reminders` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`property_id` text NOT NULL,
	`lease_id` text,
	`occurrence` text NOT NULL,
	`remind_on` text,
	`note` text,
	`hidden` integer NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`property_id`) REFERENCES `properties`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`lease_id`) REFERENCES `leases`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `deadline_reminders_occurrence_unique` ON `deadline_reminders` (`account_id`,`occurrence`);--> statement-breakpoint
CREATE INDEX `deadline_reminders_property_idx` ON `deadline_reminders` (`property_id`);--> statement-breakpoint
CREATE INDEX `deadline_reminders_lease_idx` ON `deadline_reminders` (`lease_id`);