ALTER TABLE `documents` ADD `content_hash` text;--> statement-breakpoint
ALTER TABLE `documents` ADD `receipt_draft` text;--> statement-breakpoint
ALTER TABLE `documents` ADD `invoice_number` text;--> statement-breakpoint
ALTER TABLE `documents` ADD `invoice_key` text;--> statement-breakpoint
CREATE INDEX `documents_hash_idx` ON `documents` (`account_id`,`content_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `documents_draft_hash_idx` ON `documents` (`account_id`,`content_hash`) WHERE "documents"."receipt_draft" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `documents_invoice_idx` ON `documents` (`account_id`,`invoice_key`) WHERE "documents"."invoice_key" is not null and "documents"."cost_item_id" is not null;