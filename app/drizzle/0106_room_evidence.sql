ALTER TABLE `cost_items` ADD `co2_already_deducted` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `operating_cost_statements` ADD `room_evidence` text;