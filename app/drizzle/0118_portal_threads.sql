CREATE TABLE `statement_inquiry_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`inquiry_id` text NOT NULL,
	`sender` text NOT NULL,
	`author_name` text NOT NULL,
	`body` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`inquiry_id`) REFERENCES `statement_inquiries`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `statement_inquiry_messages_inquiry_id_idx` ON `statement_inquiry_messages` (`inquiry_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `statement_inquiry_messages_account_id_idx` ON `statement_inquiry_messages` (`account_id`);