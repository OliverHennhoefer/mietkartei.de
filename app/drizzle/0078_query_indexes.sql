CREATE INDEX `rent_charges_account_reference_idx` ON `rent_charges` (`account_id`,`reference_id`) WHERE "rent_charges"."reference_id" is not null;--> statement-breakpoint
CREATE INDEX `bank_transactions_bank_account_status_idx` ON `bank_transactions` (`bank_account_id`,`status`);--> statement-breakpoint
CREATE INDEX `lettings_closed_at_idx` ON `lettings` (`closed_at`) WHERE "lettings"."closed_at" is not null;--> statement-breakpoint
CREATE INDEX `applicants_decided_on_idx` ON `applicants` (`decided_on`) WHERE "applicants"."decided_on" is not null;--> statement-breakpoint
CREATE INDEX `audit_log_account_entity_idx` ON `audit_log` (`account_id`,`entity`,`entity_id`);
