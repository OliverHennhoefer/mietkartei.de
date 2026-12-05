CREATE TABLE `viewing_slots` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`letting_id` text NOT NULL,
	`starts_at` text NOT NULL,
	`minutes` integer NOT NULL,
	`capacity` integer DEFAULT 1 NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`letting_id`) REFERENCES `lettings`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `viewing_slots_account_id_idx` ON `viewing_slots` (`account_id`);--> statement-breakpoint
CREATE INDEX `viewing_slots_letting_id_idx` ON `viewing_slots` (`letting_id`);--> statement-breakpoint
ALTER TABLE `applicants` ADD `viewing_slot_id` text REFERENCES viewing_slots(id);--> statement-breakpoint
ALTER TABLE `applicants` ADD `booking_token_hash` text;--> statement-breakpoint
CREATE INDEX `applicants_viewing_slot_id_idx` ON `applicants` (`viewing_slot_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `applicants_booking_token_unique` ON `applicants` (`booking_token_hash`) WHERE "applicants"."booking_token_hash" is not null;--> statement-breakpoint
ALTER TABLE `lettings` ADD `booking_token_hash` text;--> statement-breakpoint
CREATE UNIQUE INDEX `lettings_booking_token_unique` ON `lettings` (`booking_token_hash`) WHERE "lettings"."booking_token_hash" is not null;