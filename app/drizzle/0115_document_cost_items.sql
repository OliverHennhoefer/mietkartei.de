CREATE TABLE `document_cost_items` (
	`account_id` text NOT NULL,
	`document_id` text NOT NULL,
	`cost_item_id` text NOT NULL,
	PRIMARY KEY(`document_id`, `cost_item_id`),
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`cost_item_id`) REFERENCES `cost_items`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `document_cost_items_account_id_idx` ON `document_cost_items` (`account_id`);--> statement-breakpoint
CREATE INDEX `document_cost_items_cost_item_id_idx` ON `document_cost_items` (`cost_item_id`);