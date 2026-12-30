ALTER TABLE `loans` ADD `replaces_loan_id` text REFERENCES loans(id);--> statement-breakpoint
ALTER TABLE `loans` ADD `settled_date` text;--> statement-breakpoint
CREATE UNIQUE INDEX `loans_replaces_loan_id_idx` ON `loans` (`replaces_loan_id`);