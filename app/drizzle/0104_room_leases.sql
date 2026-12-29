CREATE TABLE `unit_rooms` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`unit_id` text NOT NULL,
	`name` text NOT NULL,
	`floor_area` real NOT NULL,
	`start_date` text NOT NULL,
	`end_date` text,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`unit_id`) REFERENCES `units`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `unit_rooms_account_idx` ON `unit_rooms` (`account_id`);--> statement-breakpoint
CREATE INDEX `unit_rooms_unit_idx` ON `unit_rooms` (`unit_id`);--> statement-breakpoint
ALTER TABLE `leases` ADD `room_id` text REFERENCES unit_rooms(id);--> statement-breakpoint
CREATE INDEX `leases_room_id_idx` ON `leases` (`room_id`);