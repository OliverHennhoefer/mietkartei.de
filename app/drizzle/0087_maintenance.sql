CREATE TABLE `equipment` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`property_id` text NOT NULL,
	`unit_id` text,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`location` text,
	`serial_number` text,
	`installed_on` text,
	`service_provider_id` text,
	`contract_number` text,
	`contract_review_on` text,
	`note` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`property_id`) REFERENCES `properties`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`unit_id`) REFERENCES `units`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`service_provider_id`) REFERENCES `service_providers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `equipment_account_id_idx` ON `equipment` (`account_id`);--> statement-breakpoint
CREATE INDEX `equipment_property_id_idx` ON `equipment` (`property_id`);--> statement-breakpoint
CREATE INDEX `equipment_unit_id_idx` ON `equipment` (`unit_id`);--> statement-breakpoint
CREATE INDEX `equipment_service_provider_id_idx` ON `equipment` (`service_provider_id`);--> statement-breakpoint
ALTER TABLE `documents` ADD `equipment_id` text REFERENCES equipment(id);--> statement-breakpoint
CREATE INDEX `documents_equipment_id_idx` ON `documents` (`equipment_id`);--> statement-breakpoint
ALTER TABLE `tasks` ADD `equipment_id` text REFERENCES equipment(id);--> statement-breakpoint
ALTER TABLE `tasks` ADD `ordered_on` text;--> statement-breakpoint
ALTER TABLE `tasks` ADD `performed_on` text;--> statement-breakpoint
ALTER TABLE `tasks` ADD `report` text;--> statement-breakpoint
CREATE INDEX `tasks_equipment_id_idx` ON `tasks` (`equipment_id`);