CREATE TABLE `association_statement_lines` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`statement_id` text NOT NULL,
	`cost_item_id` text,
	`position` integer NOT NULL,
	`page` integer,
	`description` text NOT NULL,
	`kind` text NOT NULL,
	`amount` integer NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`statement_id`) REFERENCES `association_statements`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`cost_item_id`) REFERENCES `cost_items`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `association_lines_account_id_idx` ON `association_statement_lines` (`account_id`);--> statement-breakpoint
CREATE INDEX `association_lines_statement_id_idx` ON `association_statement_lines` (`statement_id`,`position`);--> statement-breakpoint
CREATE INDEX `association_lines_cost_item_id_idx` ON `association_statement_lines` (`cost_item_id`);--> statement-breakpoint
ALTER TABLE `association_statements` ADD `document_id` text REFERENCES documents(id);--> statement-breakpoint
CREATE INDEX `association_statements_document_id_idx` ON `association_statements` (`document_id`);