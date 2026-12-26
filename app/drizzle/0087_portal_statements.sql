CREATE TABLE `statement_inquiries` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`result_id` text NOT NULL,
	`item_id` text,
	`kind` text NOT NULL,
	`reporter` text NOT NULL,
	`message` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`reply` text,
	`replied_at` integer,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`result_id`) REFERENCES `statement_results`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `statement_inquiries_account_id_idx` ON `statement_inquiries` (`account_id`,`replied_at`);--> statement-breakpoint
CREATE INDEX `statement_inquiries_result_id_idx` ON `statement_inquiries` (`result_id`);--> statement-breakpoint
CREATE TABLE `statement_receipt_shares` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`result_id` text NOT NULL,
	`document_id` text NOT NULL,
	`cost_item_id` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`result_id`) REFERENCES `statement_results`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`cost_item_id`) REFERENCES `cost_items`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `statement_receipt_shares_account_id_idx` ON `statement_receipt_shares` (`account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `statement_receipt_shares_unique` ON `statement_receipt_shares` (`result_id`,`document_id`);--> statement-breakpoint
CREATE INDEX `statement_receipt_shares_document_id_idx` ON `statement_receipt_shares` (`document_id`);--> statement-breakpoint
CREATE INDEX `statement_receipt_shares_cost_item_id_idx` ON `statement_receipt_shares` (`cost_item_id`);