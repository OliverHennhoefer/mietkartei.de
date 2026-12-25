CREATE TABLE `receipt_items` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`document_id` text NOT NULL,
	`cost_item_id` text NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`cost_item_id`) REFERENCES `cost_items`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `receipt_items_account_id_idx` ON `receipt_items` (`account_id`);--> statement-breakpoint
CREATE INDEX `receipt_items_document_id_idx` ON `receipt_items` (`document_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `receipt_items_cost_item_id_idx` ON `receipt_items` (`cost_item_id`);--> statement-breakpoint
ALTER TABLE `documents` ADD `content_hash` text;--> statement-breakpoint
ALTER TABLE `documents` ADD `receipt_draft` text;--> statement-breakpoint
ALTER TABLE `documents` ADD `invoice_number` text;--> statement-breakpoint
ALTER TABLE `documents` ADD `invoice_key` text;--> statement-breakpoint
ALTER TABLE `documents` ADD `receipt_rule` text;--> statement-breakpoint
CREATE INDEX `documents_hash_idx` ON `documents` (`account_id`,`content_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `documents_draft_hash_idx` ON `documents` (`account_id`,`content_hash`) WHERE "documents"."receipt_draft" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `documents_invoice_idx` ON `documents` (`account_id`,`invoice_key`);