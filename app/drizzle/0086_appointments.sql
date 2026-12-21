CREATE TABLE `appointment_bookings` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`appointment_id` text NOT NULL,
	`slot_id` text,
	`starts_at` text NOT NULL,
	`first_name` text NOT NULL,
	`last_name` text NOT NULL,
	`email` text,
	`phone` text,
	`note` text,
	`token_hash` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`appointment_id`) REFERENCES `appointments`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`slot_id`) REFERENCES `appointment_slots`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `appointment_bookings_account_id_idx` ON `appointment_bookings` (`account_id`);--> statement-breakpoint
CREATE INDEX `appointment_bookings_appointment_id_idx` ON `appointment_bookings` (`appointment_id`);--> statement-breakpoint
CREATE INDEX `appointment_bookings_slot_id_idx` ON `appointment_bookings` (`slot_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `appointment_bookings_token_unique` ON `appointment_bookings` (`token_hash`) WHERE "appointment_bookings"."token_hash" is not null;--> statement-breakpoint
CREATE TABLE `appointment_slots` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`appointment_id` text NOT NULL,
	`starts_at` text NOT NULL,
	`minutes` integer NOT NULL,
	`capacity` integer DEFAULT 1 NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`appointment_id`) REFERENCES `appointments`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `appointment_slots_account_id_idx` ON `appointment_slots` (`account_id`);--> statement-breakpoint
CREATE INDEX `appointment_slots_appointment_id_idx` ON `appointment_slots` (`appointment_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `appointment_slots_appointment_starts_unique` ON `appointment_slots` (`appointment_id`,`starts_at`);--> statement-breakpoint
CREATE TABLE `appointments` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`title` text NOT NULL,
	`property_id` text,
	`contact` text,
	`note` text,
	`notice_text` text,
	`booking_code` text,
	`closed_at` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`property_id`) REFERENCES `properties`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `appointments_account_id_idx` ON `appointments` (`account_id`);--> statement-breakpoint
CREATE INDEX `appointments_property_id_idx` ON `appointments` (`property_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `appointments_booking_code_unique` ON `appointments` (`booking_code`) WHERE "appointments"."booking_code" is not null;