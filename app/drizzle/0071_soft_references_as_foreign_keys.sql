PRAGMA defer_foreign_keys = on;--> statement-breakpoint
-- Links to rows that no longer exist pointed nowhere already; they become null, as the foreign
-- keys require. A main tenant who was deleted, a correction of a deleted statement, a follow-up
-- removed with its series.
UPDATE `leases` SET `main_tenant_id` = NULL WHERE `main_tenant_id` IS NOT NULL AND `main_tenant_id` NOT IN (SELECT `id` FROM `tenants`);--> statement-breakpoint
UPDATE `operating_cost_statements` SET `corrects_id` = NULL WHERE `corrects_id` IS NOT NULL AND `corrects_id` NOT IN (SELECT `id` FROM `operating_cost_statements`);--> statement-breakpoint
UPDATE `tasks` SET `follow_up_id` = NULL WHERE `follow_up_id` IS NOT NULL AND `follow_up_id` NOT IN (SELECT `id` FROM `tasks`);--> statement-breakpoint
CREATE TABLE `__keep_leases` AS SELECT * FROM `leases`;--> statement-breakpoint
DROP TABLE `leases`;--> statement-breakpoint
CREATE TABLE `leases` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`unit_id` text NOT NULL,
	`start_date` text NOT NULL,
	`end_date` text,
	`base_rent` integer NOT NULL,
	`parking_rent` integer DEFAULT 0 NOT NULL,
	`operating_cost_prepayment` integer DEFAULT 0 NOT NULL,
	`heating_cost_prepayment` integer DEFAULT 0 NOT NULL,
	`security_deposit` integer DEFAULT 0 NOT NULL,
	`kind` text DEFAULT 'residential' NOT NULL,
	`rent_model` text DEFAULT 'fixed' NOT NULL,
	`operating_cost_model` text DEFAULT 'prepayment' NOT NULL,
	`heating_cost_model` text DEFAULT 'prepayment' NOT NULL,
	`persons` integer DEFAULT 1 NOT NULL,
	`rent_due_day` integer DEFAULT 3 NOT NULL,
	`ledger_start` text,
	`terminated_at` text,
	`terminated_by` text,
	`index_base_month` text,
	`index_base_value` real,
	`index_base_year` text DEFAULT '2020' NOT NULL,
	`notes` text,
	`main_tenant_id` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`unit_id`) REFERENCES `units`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`main_tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `leases`("id", "account_id", "unit_id", "start_date", "end_date", "base_rent", "parking_rent", "operating_cost_prepayment", "heating_cost_prepayment", "security_deposit", "kind", "rent_model", "operating_cost_model", "heating_cost_model", "persons", "rent_due_day", "ledger_start", "terminated_at", "terminated_by", "index_base_month", "index_base_value", "index_base_year", "notes", "main_tenant_id", "created_at") SELECT "id", "account_id", "unit_id", "start_date", "end_date", "base_rent", "parking_rent", "operating_cost_prepayment", "heating_cost_prepayment", "security_deposit", "kind", "rent_model", "operating_cost_model", "heating_cost_model", "persons", "rent_due_day", "ledger_start", "terminated_at", "terminated_by", "index_base_month", "index_base_value", "index_base_year", "notes", "main_tenant_id", "created_at" FROM `__keep_leases`;--> statement-breakpoint
DROP TABLE `__keep_leases`;--> statement-breakpoint
CREATE INDEX `leases_account_id_idx` ON `leases` (`account_id`);--> statement-breakpoint
CREATE INDEX `leases_unit_id_idx` ON `leases` (`unit_id`);--> statement-breakpoint
CREATE INDEX `leases_main_tenant_id_idx` ON `leases` (`main_tenant_id`);--> statement-breakpoint
CREATE TABLE `__keep_operating_cost_statements` AS SELECT * FROM `operating_cost_statements`;--> statement-breakpoint
DROP TABLE `operating_cost_statements`;--> statement-breakpoint
CREATE TABLE `operating_cost_statements` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`property_id` text NOT NULL,
	`period_start` text NOT NULL,
	`period_end` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`corrects_id` text,
	`result` text,
	`late_approval_justified` integer DEFAULT false NOT NULL,
	`approved_at` integer,
	`approved_by` text,
	`note` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`property_id`) REFERENCES `properties`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`corrects_id`) REFERENCES `operating_cost_statements`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`approved_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `operating_cost_statements`("id", "account_id", "property_id", "period_start", "period_end", "version", "status", "corrects_id", "result", "late_approval_justified", "approved_at", "approved_by", "note", "created_at") SELECT "id", "account_id", "property_id", "period_start", "period_end", "version", "status", "corrects_id", "result", "late_approval_justified", "approved_at", "approved_by", "note", "created_at" FROM `__keep_operating_cost_statements`;--> statement-breakpoint
DROP TABLE `__keep_operating_cost_statements`;--> statement-breakpoint
CREATE INDEX `operating_cost_statements_account_id_idx` ON `operating_cost_statements` (`account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `operating_cost_statements_version_unique` ON `operating_cost_statements` (`property_id`,`period_start`,`period_end`,`version`);--> statement-breakpoint
CREATE INDEX `operating_cost_statements_approved_by_idx` ON `operating_cost_statements` (`approved_by`);--> statement-breakpoint
CREATE INDEX `operating_cost_statements_corrects_id_idx` ON `operating_cost_statements` (`corrects_id`);--> statement-breakpoint
CREATE TABLE `__keep_tasks` AS SELECT * FROM `tasks`;--> statement-breakpoint
DROP TABLE `tasks`;--> statement-breakpoint
CREATE TABLE `tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`title` text NOT NULL,
	`category` text DEFAULT 'other' NOT NULL,
	`due_date` text,
	`repeat_months` integer,
	`repeat_anchor` text,
	`done` integer DEFAULT false NOT NULL,
	`done_at` integer,
	`follow_up_id` text,
	`property_id` text,
	`lease_id` text,
	`service_provider_id` text,
	`note` text,
	`reported_by_tenant` integer DEFAULT false NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`follow_up_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`property_id`) REFERENCES `properties`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`lease_id`) REFERENCES `leases`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`service_provider_id`) REFERENCES `service_providers`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `tasks`("id", "account_id", "title", "category", "due_date", "repeat_months", "repeat_anchor", "done", "done_at", "follow_up_id", "property_id", "lease_id", "service_provider_id", "note", "reported_by_tenant", "created_at") SELECT "id", "account_id", "title", "category", "due_date", "repeat_months", "repeat_anchor", "done", "done_at", "follow_up_id", "property_id", "lease_id", "service_provider_id", "note", "reported_by_tenant", "created_at" FROM `__keep_tasks`;--> statement-breakpoint
DROP TABLE `__keep_tasks`;--> statement-breakpoint
CREATE INDEX `tasks_account_id_idx` ON `tasks` (`account_id`);--> statement-breakpoint
CREATE INDEX `tasks_property_id_idx` ON `tasks` (`property_id`);--> statement-breakpoint
CREATE INDEX `tasks_lease_id_idx` ON `tasks` (`lease_id`);--> statement-breakpoint
CREATE INDEX `tasks_service_provider_id_idx` ON `tasks` (`service_provider_id`);--> statement-breakpoint
CREATE INDEX `tasks_follow_up_id_idx` ON `tasks` (`follow_up_id`);
