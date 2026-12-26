ALTER TABLE `documents` ADD `handover_id` text REFERENCES handover_protocols(id);--> statement-breakpoint
CREATE INDEX `documents_handover_id_idx` ON `documents` (`handover_id`);