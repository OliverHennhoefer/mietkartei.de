CREATE TABLE `letter_templates` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`name` text NOT NULL,
	`subject` text NOT NULL,
	`body` text NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `letter_templates_account_name_unique` ON `letter_templates` (`account_id`,`name`);--> statement-breakpoint
ALTER TABLE `documents` ADD `letter_batch_id` text;