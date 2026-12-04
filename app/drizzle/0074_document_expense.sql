ALTER TABLE `documents` ADD `expense_id` text REFERENCES expenses(id);--> statement-breakpoint
CREATE INDEX `documents_expense_id_idx` ON `documents` (`expense_id`);