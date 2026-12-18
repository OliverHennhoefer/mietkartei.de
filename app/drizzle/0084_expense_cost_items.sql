ALTER TABLE `expenses` ADD `cost_item_id` text REFERENCES cost_items(id);--> statement-breakpoint
ALTER TABLE `expenses` ADD `entered_by_hand` integer DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX `expenses_cost_item_id_idx` ON `expenses` (`cost_item_id`);