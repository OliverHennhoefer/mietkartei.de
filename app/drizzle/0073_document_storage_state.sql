CREATE TABLE `discarded_files` (
	`storage_key` text PRIMARY KEY NOT NULL,
	`discarded_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `discarded_files_discarded_at_idx` ON `discarded_files` (`discarded_at`);--> statement-breakpoint
CREATE TABLE `document_backups` (
	`storage_key` text PRIMARY KEY NOT NULL,
	`size` integer NOT NULL,
	`copied_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `document_backups_copied_at_idx` ON `document_backups` (`copied_at`);--> statement-breakpoint
CREATE INDEX `documents_storage_key_idx` ON `documents` (`storage_key`);