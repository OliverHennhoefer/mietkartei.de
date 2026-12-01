PRAGMA defer_foreign_keys = on;--> statement-breakpoint
CREATE TABLE `__keep_allocation_key_shares` AS SELECT * FROM `allocation_key_shares`;--> statement-breakpoint
DROP TABLE `allocation_key_shares`;--> statement-breakpoint
CREATE TABLE `allocation_key_shares` (
	`account_id` text NOT NULL,
	`key_id` text NOT NULL,
	`unit_id` text NOT NULL,
	`share` real NOT NULL,
	PRIMARY KEY(`key_id`, `unit_id`),
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`key_id`) REFERENCES `allocation_keys`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`unit_id`) REFERENCES `units`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `allocation_key_shares`("account_id", "key_id", "unit_id", "share") SELECT "account_id", "key_id", "unit_id", "share" FROM `__keep_allocation_key_shares`;--> statement-breakpoint
DROP TABLE `__keep_allocation_key_shares`;--> statement-breakpoint
CREATE INDEX `allocation_key_shares_account_id_idx` ON `allocation_key_shares` (`account_id`);--> statement-breakpoint
CREATE INDEX `allocation_key_shares_unit_id_idx` ON `allocation_key_shares` (`unit_id`);--> statement-breakpoint
CREATE TABLE `__keep_tenant_meter_reports` AS SELECT * FROM `tenant_meter_reports`;--> statement-breakpoint
DROP TABLE `tenant_meter_reports`;--> statement-breakpoint
CREATE TABLE `tenant_meter_reports` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`lease_id` text NOT NULL,
	`meter_id` text NOT NULL,
	`read_at` text NOT NULL,
	`value` real NOT NULL,
	`note` text,
	`document_id` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`lease_id`) REFERENCES `leases`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`meter_id`) REFERENCES `meters`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `tenant_meter_reports`("id", "account_id", "lease_id", "meter_id", "read_at", "value", "note", "document_id", "created_at") SELECT "id", "account_id", "lease_id", "meter_id", "read_at", "value", "note", "document_id", "created_at" FROM `__keep_tenant_meter_reports`;--> statement-breakpoint
DROP TABLE `__keep_tenant_meter_reports`;--> statement-breakpoint
CREATE INDEX `tenant_meter_reports_account_id_idx` ON `tenant_meter_reports` (`account_id`);--> statement-breakpoint
CREATE INDEX `tenant_meter_reports_lease_id_idx` ON `tenant_meter_reports` (`lease_id`);--> statement-breakpoint
CREATE INDEX `tenant_meter_reports_meter_id_idx` ON `tenant_meter_reports` (`meter_id`);--> statement-breakpoint
CREATE INDEX `tenant_meter_reports_document_id_idx` ON `tenant_meter_reports` (`document_id`);--> statement-breakpoint
CREATE TABLE `__keep_documents` AS SELECT * FROM `documents`;--> statement-breakpoint
DROP TABLE `documents`;--> statement-breakpoint
CREATE TABLE `documents` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`name` text NOT NULL,
	`mime_type` text NOT NULL,
	`size` integer NOT NULL,
	`storage_key` text NOT NULL,
	`property_id` text,
	`unit_id` text,
	`lease_id` text,
	`tenant_id` text,
	`cost_item_id` text,
	`task_id` text,
	`uploaded_by` text,
	`shared_with_tenant` integer DEFAULT false NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`property_id`) REFERENCES `properties`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`unit_id`) REFERENCES `units`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`lease_id`) REFERENCES `leases`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`cost_item_id`) REFERENCES `cost_items`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`uploaded_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `documents`("id", "account_id", "name", "mime_type", "size", "storage_key", "property_id", "unit_id", "lease_id", "tenant_id", "cost_item_id", "task_id", "uploaded_by", "shared_with_tenant", "created_at") SELECT "id", "account_id", "name", "mime_type", "size", "storage_key", "property_id", "unit_id", "lease_id", "tenant_id", "cost_item_id", "task_id", "uploaded_by", "shared_with_tenant", "created_at" FROM `__keep_documents`;--> statement-breakpoint
DROP TABLE `__keep_documents`;--> statement-breakpoint
CREATE INDEX `documents_account_id_idx` ON `documents` (`account_id`);--> statement-breakpoint
CREATE INDEX `documents_lease_id_idx` ON `documents` (`lease_id`);--> statement-breakpoint
CREATE INDEX `documents_property_id_idx` ON `documents` (`property_id`);--> statement-breakpoint
CREATE INDEX `documents_unit_id_idx` ON `documents` (`unit_id`);--> statement-breakpoint
CREATE INDEX `documents_tenant_id_idx` ON `documents` (`tenant_id`);--> statement-breakpoint
CREATE INDEX `documents_cost_item_id_idx` ON `documents` (`cost_item_id`);--> statement-breakpoint
CREATE INDEX `documents_uploaded_by_idx` ON `documents` (`uploaded_by`);--> statement-breakpoint
CREATE INDEX `documents_task_id_idx` ON `documents` (`task_id`);--> statement-breakpoint
CREATE TABLE `__keep_cost_item_unit_amounts` AS SELECT * FROM `cost_item_unit_amounts`;--> statement-breakpoint
DROP TABLE `cost_item_unit_amounts`;--> statement-breakpoint
CREATE TABLE `cost_item_unit_amounts` (
	`account_id` text NOT NULL,
	`cost_item_id` text NOT NULL,
	`unit_id` text NOT NULL,
	`lease_id` text,
	`amount` integer NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`cost_item_id`) REFERENCES `cost_items`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`unit_id`) REFERENCES `units`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`lease_id`) REFERENCES `leases`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `cost_item_unit_amounts`("account_id", "cost_item_id", "unit_id", "lease_id", "amount") SELECT "account_id", "cost_item_id", "unit_id", "lease_id", "amount" FROM `__keep_cost_item_unit_amounts`;--> statement-breakpoint
DROP TABLE `__keep_cost_item_unit_amounts`;--> statement-breakpoint
CREATE INDEX `cost_item_unit_amounts_cost_item_id_idx` ON `cost_item_unit_amounts` (`cost_item_id`);--> statement-breakpoint
CREATE INDEX `cost_item_unit_amounts_account_id_idx` ON `cost_item_unit_amounts` (`account_id`);--> statement-breakpoint
CREATE INDEX `cost_item_unit_amounts_unit_id_idx` ON `cost_item_unit_amounts` (`unit_id`);--> statement-breakpoint
CREATE INDEX `cost_item_unit_amounts_lease_id_idx` ON `cost_item_unit_amounts` (`lease_id`);--> statement-breakpoint
CREATE TABLE `__keep_cost_items` AS SELECT * FROM `cost_items`;--> statement-breakpoint
DROP TABLE `cost_items`;--> statement-breakpoint
CREATE TABLE `cost_items` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`property_id` text NOT NULL,
	`category_id` text NOT NULL,
	`allocation_key_id` text NOT NULL,
	`billing_circle_id` text,
	`description` text NOT NULL,
	`supplier` text,
	`invoice_date` text,
	`period_start` text NOT NULL,
	`period_end` text NOT NULL,
	`amount` integer NOT NULL,
	`allocable` integer DEFAULT true NOT NULL,
	`fuel` text,
	`fuel_kwh` real,
	`co2_kg` real,
	`co2_cost` integer,
	`association_total` integer,
	`association_key` text,
	`association_key_total` real,
	`association_key_share` real,
	`insurance_policy_id` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`property_id`) REFERENCES `properties`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`category_id`) REFERENCES `cost_categories`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`allocation_key_id`) REFERENCES `allocation_keys`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`billing_circle_id`) REFERENCES `billing_circles`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`insurance_policy_id`) REFERENCES `insurance_policies`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `cost_items`("id", "account_id", "property_id", "category_id", "allocation_key_id", "billing_circle_id", "description", "supplier", "invoice_date", "period_start", "period_end", "amount", "allocable", "fuel", "fuel_kwh", "co2_kg", "co2_cost", "association_total", "association_key", "association_key_total", "association_key_share", "insurance_policy_id", "created_at") SELECT "id", "account_id", "property_id", "category_id", "allocation_key_id", "billing_circle_id", "description", "supplier", "invoice_date", "period_start", "period_end", "amount", "allocable", "fuel", "fuel_kwh", "co2_kg", "co2_cost", "association_total", "association_key", "association_key_total", "association_key_share", "insurance_policy_id", "created_at" FROM `__keep_cost_items`;--> statement-breakpoint
DROP TABLE `__keep_cost_items`;--> statement-breakpoint
CREATE INDEX `cost_items_account_id_idx` ON `cost_items` (`account_id`);--> statement-breakpoint
CREATE INDEX `cost_items_property_id_period_idx` ON `cost_items` (`property_id`,`period_start`);--> statement-breakpoint
CREATE INDEX `cost_items_category_id_idx` ON `cost_items` (`category_id`);--> statement-breakpoint
CREATE INDEX `cost_items_allocation_key_id_idx` ON `cost_items` (`allocation_key_id`);--> statement-breakpoint
CREATE INDEX `cost_items_billing_circle_id_idx` ON `cost_items` (`billing_circle_id`);--> statement-breakpoint
CREATE INDEX `cost_items_insurance_policy_id_idx` ON `cost_items` (`insurance_policy_id`);--> statement-breakpoint
CREATE TABLE `__keep_cost_categories` AS SELECT * FROM `cost_categories`;--> statement-breakpoint
DROP TABLE `cost_categories`;--> statement-breakpoint
CREATE TABLE `cost_categories` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`name` text NOT NULL,
	`betrkv_item` integer,
	`allocable` integer DEFAULT true NOT NULL,
	`consumption_based` integer DEFAULT false NOT NULL,
	`allocation_key_id` text,
	`billing_circle_id` text,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`allocation_key_id`) REFERENCES `allocation_keys`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`billing_circle_id`) REFERENCES `billing_circles`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `cost_categories`("id", "account_id", "name", "betrkv_item", "allocable", "consumption_based", "allocation_key_id", "billing_circle_id", "sort_order", "created_at") SELECT "id", "account_id", "name", "betrkv_item", "allocable", "consumption_based", "allocation_key_id", "billing_circle_id", "sort_order", "created_at" FROM `__keep_cost_categories`;--> statement-breakpoint
DROP TABLE `__keep_cost_categories`;--> statement-breakpoint
CREATE INDEX `cost_categories_account_id_idx` ON `cost_categories` (`account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `cost_categories_name_unique` ON `cost_categories` (`account_id`,`name`);--> statement-breakpoint
CREATE INDEX `cost_categories_allocation_key_id_idx` ON `cost_categories` (`allocation_key_id`);--> statement-breakpoint
CREATE INDEX `cost_categories_billing_circle_id_idx` ON `cost_categories` (`billing_circle_id`);--> statement-breakpoint
CREATE TABLE `__keep_allocation_keys` AS SELECT * FROM `allocation_keys`;--> statement-breakpoint
DROP TABLE `allocation_keys`;--> statement-breakpoint
CREATE TABLE `allocation_keys` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`property_id` text,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`meter_kind` text,
	`consumption_percent` integer,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`property_id`) REFERENCES `properties`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `allocation_keys`("id", "account_id", "property_id", "name", "kind", "meter_kind", "consumption_percent", "created_at") SELECT "id", "account_id", "property_id", "name", "kind", "meter_kind", "consumption_percent", "created_at" FROM `__keep_allocation_keys`;--> statement-breakpoint
DROP TABLE `__keep_allocation_keys`;--> statement-breakpoint
CREATE INDEX `allocation_keys_account_id_idx` ON `allocation_keys` (`account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `allocation_keys_name_unique` ON `allocation_keys` (`account_id`,`name`);--> statement-breakpoint
CREATE INDEX `allocation_keys_property_id_idx` ON `allocation_keys` (`property_id`);--> statement-breakpoint
CREATE TABLE `__keep_api_keys` AS SELECT * FROM `api_keys`;--> statement-breakpoint
DROP TABLE `api_keys`;--> statement-breakpoint
CREATE TABLE `api_keys` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`prefix` text NOT NULL,
	`scope` text DEFAULT 'read' NOT NULL,
	`expires_at` integer NOT NULL,
	`last_used_at` integer,
	`client_id` text,
	`access_hash` text,
	`refresh_hash` text,
	`access_expires_at` integer,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`client_id`) REFERENCES `oauth_clients`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `api_keys`("id", "account_id", "user_id", "name", "prefix", "scope", "expires_at", "last_used_at", "client_id", "access_hash", "refresh_hash", "access_expires_at", "created_at") SELECT "id", "account_id", "user_id", "name", "prefix", "scope", "expires_at", "last_used_at", "client_id", "access_hash", "refresh_hash", "access_expires_at", "created_at" FROM `__keep_api_keys`;--> statement-breakpoint
DROP TABLE `__keep_api_keys`;--> statement-breakpoint
CREATE INDEX `api_keys_account_id_idx` ON `api_keys` (`account_id`);--> statement-breakpoint
CREATE INDEX `api_keys_user_id_idx` ON `api_keys` (`user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `api_keys_access_hash_unique` ON `api_keys` (`access_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `api_keys_refresh_hash_unique` ON `api_keys` (`refresh_hash`);--> statement-breakpoint
CREATE INDEX `api_keys_client_id_idx` ON `api_keys` (`client_id`);--> statement-breakpoint
CREATE TABLE `__keep_applicants` AS SELECT * FROM `applicants`;--> statement-breakpoint
DROP TABLE `applicants`;--> statement-breakpoint
CREATE TABLE `applicants` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`letting_id` text NOT NULL,
	`status` text DEFAULT 'new' NOT NULL,
	`salutation` text,
	`first_name` text NOT NULL,
	`last_name` text NOT NULL,
	`email` text,
	`phone` text,
	`street` text,
	`postal_code` text,
	`city` text,
	`viewing_at` text,
	`birth_date` text,
	`adults` integer,
	`children` integer,
	`occupation` text,
	`employer` text,
	`net_income` integer,
	`pets` text,
	`insolvency` integer,
	`has_wbs` integer,
	`move_in_date` text,
	`co_first_name` text,
	`co_last_name` text,
	`co_birth_date` text,
	`co_occupation` text,
	`co_employer` text,
	`message` text,
	`notes` text,
	`rating` integer,
	`id_checked_on` text,
	`credit_proof_on` text,
	`income_proof_on` text,
	`wbs_proof_on` text,
	`disclosure_token_hash` text,
	`disclosure_expires_at` integer,
	`disclosure_submitted_at` integer,
	`decided_on` text,
	`tenant_id` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`letting_id`) REFERENCES `lettings`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `applicants`("id", "account_id", "letting_id", "status", "salutation", "first_name", "last_name", "email", "phone", "street", "postal_code", "city", "viewing_at", "birth_date", "adults", "children", "occupation", "employer", "net_income", "pets", "insolvency", "has_wbs", "move_in_date", "co_first_name", "co_last_name", "co_birth_date", "co_occupation", "co_employer", "message", "notes", "rating", "id_checked_on", "credit_proof_on", "income_proof_on", "wbs_proof_on", "disclosure_token_hash", "disclosure_expires_at", "disclosure_submitted_at", "decided_on", "tenant_id", "created_at") SELECT "id", "account_id", "letting_id", "status", "salutation", "first_name", "last_name", "email", "phone", "street", "postal_code", "city", "viewing_at", "birth_date", "adults", "children", "occupation", "employer", "net_income", "pets", "insolvency", "has_wbs", "move_in_date", "co_first_name", "co_last_name", "co_birth_date", "co_occupation", "co_employer", "message", "notes", "rating", "id_checked_on", "credit_proof_on", "income_proof_on", "wbs_proof_on", "disclosure_token_hash", "disclosure_expires_at", "disclosure_submitted_at", "decided_on", "tenant_id", "created_at" FROM `__keep_applicants`;--> statement-breakpoint
DROP TABLE `__keep_applicants`;--> statement-breakpoint
CREATE INDEX `applicants_account_id_idx` ON `applicants` (`account_id`);--> statement-breakpoint
CREATE INDEX `applicants_letting_id_idx` ON `applicants` (`letting_id`);--> statement-breakpoint
CREATE INDEX `applicants_tenant_id_idx` ON `applicants` (`tenant_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `applicants_disclosure_token_unique` ON `applicants` (`disclosure_token_hash`) WHERE "applicants"."disclosure_token_hash" is not null;--> statement-breakpoint
CREATE TABLE `__keep_association_statements` AS SELECT * FROM `association_statements`;--> statement-breakpoint
DROP TABLE `association_statements`;--> statement-breakpoint
CREATE TABLE `association_statements` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`property_id` text NOT NULL,
	`period_start` text NOT NULL,
	`period_end` text NOT NULL,
	`allocable_costs` integer NOT NULL,
	`non_allocable_costs` integer NOT NULL,
	`reserve_contribution` integer NOT NULL,
	`fees_due` integer NOT NULL,
	`reserve_withdrawal` integer DEFAULT 0 NOT NULL,
	`stated_balance` integer,
	`note` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`property_id`) REFERENCES `properties`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `association_statements`("id", "account_id", "property_id", "period_start", "period_end", "allocable_costs", "non_allocable_costs", "reserve_contribution", "fees_due", "reserve_withdrawal", "stated_balance", "note", "created_at") SELECT "id", "account_id", "property_id", "period_start", "period_end", "allocable_costs", "non_allocable_costs", "reserve_contribution", "fees_due", "reserve_withdrawal", "stated_balance", "note", "created_at" FROM `__keep_association_statements`;--> statement-breakpoint
DROP TABLE `__keep_association_statements`;--> statement-breakpoint
CREATE INDEX `association_statements_account_id_idx` ON `association_statements` (`account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `association_statements_period_unique` ON `association_statements` (`property_id`,`period_start`);--> statement-breakpoint
CREATE TABLE `__keep_audit_log` AS SELECT * FROM `audit_log`;--> statement-breakpoint
DROP TABLE `audit_log`;--> statement-breakpoint
CREATE TABLE `audit_log` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`user_id` text,
	`actor_name` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`entity` text NOT NULL,
	`entity_id` text NOT NULL,
	`action` text NOT NULL,
	`summary` text NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `audit_log`("id", "account_id", "user_id", "actor_name", "created_at", "entity", "entity_id", "action", "summary") SELECT "id", "account_id", "user_id", "actor_name", "created_at", "entity", "entity_id", "action", "summary" FROM `__keep_audit_log`;--> statement-breakpoint
DROP TABLE `__keep_audit_log`;--> statement-breakpoint
CREATE INDEX `audit_log_account_id_at_idx` ON `audit_log` (`account_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `audit_log_user_id_idx` ON `audit_log` (`user_id`);--> statement-breakpoint
CREATE TABLE `__keep_bank_transactions` AS SELECT * FROM `bank_transactions`;--> statement-breakpoint
DROP TABLE `bank_transactions`;--> statement-breakpoint
CREATE TABLE `bank_transactions` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`bank_account_id` text NOT NULL,
	`import_id` text,
	`booking_date` text NOT NULL,
	`value_date` text,
	`amount` integer NOT NULL,
	`counterpart_name` text DEFAULT '' NOT NULL,
	`counterpart_iban` text,
	`purpose` text DEFAULT '' NOT NULL,
	`fingerprint` text NOT NULL,
	`occurrence` integer DEFAULT 0 NOT NULL,
	`external_id` text,
	`status` text DEFAULT 'unmatched' NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`bank_account_id`) REFERENCES `bank_accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`import_id`) REFERENCES `bank_imports`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `bank_transactions`("id", "account_id", "bank_account_id", "import_id", "booking_date", "value_date", "amount", "counterpart_name", "counterpart_iban", "purpose", "fingerprint", "occurrence", "external_id", "status", "created_at") SELECT "id", "account_id", "bank_account_id", "import_id", "booking_date", "value_date", "amount", "counterpart_name", "counterpart_iban", "purpose", "fingerprint", "occurrence", "external_id", "status", "created_at" FROM `__keep_bank_transactions`;--> statement-breakpoint
DROP TABLE `__keep_bank_transactions`;--> statement-breakpoint
CREATE INDEX `bank_transactions_account_id_idx` ON `bank_transactions` (`account_id`);--> statement-breakpoint
CREATE INDEX `bank_transactions_status_idx` ON `bank_transactions` (`account_id`,`status`);--> statement-breakpoint
CREATE UNIQUE INDEX `bank_transactions_fingerprint_unique` ON `bank_transactions` (`bank_account_id`,`fingerprint`);--> statement-breakpoint
CREATE INDEX `bank_transactions_import_id_idx` ON `bank_transactions` (`import_id`);--> statement-breakpoint
CREATE TABLE `__keep_bank_imports` AS SELECT * FROM `bank_imports`;--> statement-breakpoint
DROP TABLE `bank_imports`;--> statement-breakpoint
CREATE TABLE `bank_imports` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`bank_account_id` text NOT NULL,
	`file_name` text NOT NULL,
	`row_count` integer NOT NULL,
	`imported_count` integer NOT NULL,
	`duplicate_count` integer NOT NULL,
	`imported_by` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`bank_account_id`) REFERENCES `bank_accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`imported_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `bank_imports`("id", "account_id", "bank_account_id", "file_name", "row_count", "imported_count", "duplicate_count", "imported_by", "created_at") SELECT "id", "account_id", "bank_account_id", "file_name", "row_count", "imported_count", "duplicate_count", "imported_by", "created_at" FROM `__keep_bank_imports`;--> statement-breakpoint
DROP TABLE `__keep_bank_imports`;--> statement-breakpoint
CREATE INDEX `bank_imports_account_id_idx` ON `bank_imports` (`account_id`);--> statement-breakpoint
CREATE INDEX `bank_imports_bank_account_id_idx` ON `bank_imports` (`bank_account_id`);--> statement-breakpoint
CREATE INDEX `bank_imports_imported_by_idx` ON `bank_imports` (`imported_by`);--> statement-breakpoint
CREATE TABLE `__keep_bank_connections` AS SELECT * FROM `bank_connections`;--> statement-breakpoint
DROP TABLE `bank_connections`;--> statement-breakpoint
CREATE TABLE `bank_connections` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`bank_account_id` text NOT NULL,
	`aspsp_name` text NOT NULL,
	`aspsp_country` text NOT NULL,
	`state` text,
	`session_id` text,
	`account_uid` text,
	`valid_until` integer,
	`last_attempt_at` integer,
	`last_synced_at` integer,
	`last_error` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`bank_account_id`) REFERENCES `bank_accounts`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `bank_connections`("id", "account_id", "bank_account_id", "aspsp_name", "aspsp_country", "state", "session_id", "account_uid", "valid_until", "last_attempt_at", "last_synced_at", "last_error", "created_at") SELECT "id", "account_id", "bank_account_id", "aspsp_name", "aspsp_country", "state", "session_id", "account_uid", "valid_until", "last_attempt_at", "last_synced_at", "last_error", "created_at" FROM `__keep_bank_connections`;--> statement-breakpoint
DROP TABLE `__keep_bank_connections`;--> statement-breakpoint
CREATE UNIQUE INDEX `bank_connections_bank_account_unique` ON `bank_connections` (`bank_account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `bank_connections_state_unique` ON `bank_connections` (`state`) WHERE "bank_connections"."state" is not null;--> statement-breakpoint
CREATE INDEX `bank_connections_account_id_idx` ON `bank_connections` (`account_id`);--> statement-breakpoint
CREATE TABLE `__keep_bank_accounts` AS SELECT * FROM `bank_accounts`;--> statement-breakpoint
DROP TABLE `bank_accounts`;--> statement-breakpoint
CREATE TABLE `bank_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`name` text NOT NULL,
	`iban` text NOT NULL,
	`bic` text,
	`holder` text NOT NULL,
	`ledger_number` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `bank_accounts`("id", "account_id", "name", "iban", "bic", "holder", "ledger_number", "created_at") SELECT "id", "account_id", "name", "iban", "bic", "holder", "ledger_number", "created_at" FROM `__keep_bank_accounts`;--> statement-breakpoint
DROP TABLE `__keep_bank_accounts`;--> statement-breakpoint
CREATE UNIQUE INDEX `bank_accounts_iban_unique` ON `bank_accounts` (`account_id`,`iban`);--> statement-breakpoint
CREATE TABLE `__keep_billing_circle_units` AS SELECT * FROM `billing_circle_units`;--> statement-breakpoint
DROP TABLE `billing_circle_units`;--> statement-breakpoint
CREATE TABLE `billing_circle_units` (
	`account_id` text NOT NULL,
	`circle_id` text NOT NULL,
	`unit_id` text NOT NULL,
	PRIMARY KEY(`circle_id`, `unit_id`),
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`circle_id`) REFERENCES `billing_circles`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`unit_id`) REFERENCES `units`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `billing_circle_units`("account_id", "circle_id", "unit_id") SELECT "account_id", "circle_id", "unit_id" FROM `__keep_billing_circle_units`;--> statement-breakpoint
DROP TABLE `__keep_billing_circle_units`;--> statement-breakpoint
CREATE INDEX `billing_circle_units_account_id_idx` ON `billing_circle_units` (`account_id`);--> statement-breakpoint
CREATE INDEX `billing_circle_units_unit_id_idx` ON `billing_circle_units` (`unit_id`);--> statement-breakpoint
CREATE TABLE `__keep_billing_circles` AS SELECT * FROM `billing_circles`;--> statement-breakpoint
DROP TABLE `billing_circles`;--> statement-breakpoint
CREATE TABLE `billing_circles` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`property_id` text NOT NULL,
	`name` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`property_id`) REFERENCES `properties`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `billing_circles`("id", "account_id", "property_id", "name", "created_at") SELECT "id", "account_id", "property_id", "name", "created_at" FROM `__keep_billing_circles`;--> statement-breakpoint
DROP TABLE `__keep_billing_circles`;--> statement-breakpoint
CREATE INDEX `billing_circles_property_id_idx` ON `billing_circles` (`property_id`);--> statement-breakpoint
CREATE INDEX `billing_circles_account_id_idx` ON `billing_circles` (`account_id`);--> statement-breakpoint
CREATE TABLE `__keep_calendar_feeds` AS SELECT * FROM `calendar_feeds`;--> statement-breakpoint
DROP TABLE `calendar_feeds`;--> statement-breakpoint
CREATE TABLE `calendar_feeds` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`user_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `calendar_feeds`("id", "account_id", "user_id", "token_hash", "created_at") SELECT "id", "account_id", "user_id", "token_hash", "created_at" FROM `__keep_calendar_feeds`;--> statement-breakpoint
DROP TABLE `__keep_calendar_feeds`;--> statement-breakpoint
CREATE UNIQUE INDEX `calendar_feeds_user_id_unique` ON `calendar_feeds` (`user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `calendar_feeds_token_hash_unique` ON `calendar_feeds` (`token_hash`);--> statement-breakpoint
CREATE INDEX `calendar_feeds_account_id_idx` ON `calendar_feeds` (`account_id`);--> statement-breakpoint
CREATE TABLE `__keep_co2_cost_splits` AS SELECT * FROM `co2_cost_splits`;--> statement-breakpoint
DROP TABLE `co2_cost_splits`;--> statement-breakpoint
CREATE TABLE `co2_cost_splits` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`lease_id` text NOT NULL,
	`year` integer NOT NULL,
	`fuel` text NOT NULL,
	`fuel_kwh` real,
	`co2_kg` real NOT NULL,
	`co2_cost` integer NOT NULL,
	`area` real NOT NULL,
	`landlord_percent` integer NOT NULL,
	`amount` integer NOT NULL,
	`invoice_date` text,
	`claimed_on` text NOT NULL,
	`created_by` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`lease_id`) REFERENCES `leases`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `co2_cost_splits`("id", "account_id", "lease_id", "year", "fuel", "fuel_kwh", "co2_kg", "co2_cost", "area", "landlord_percent", "amount", "invoice_date", "claimed_on", "created_by", "created_at") SELECT "id", "account_id", "lease_id", "year", "fuel", "fuel_kwh", "co2_kg", "co2_cost", "area", "landlord_percent", "amount", "invoice_date", "claimed_on", "created_by", "created_at" FROM `__keep_co2_cost_splits`;--> statement-breakpoint
DROP TABLE `__keep_co2_cost_splits`;--> statement-breakpoint
CREATE INDEX `co2_cost_splits_account_id_idx` ON `co2_cost_splits` (`account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `co2_cost_splits_unique` ON `co2_cost_splits` (`lease_id`,`year`);--> statement-breakpoint
CREATE INDEX `co2_cost_splits_created_by_idx` ON `co2_cost_splits` (`created_by`);--> statement-breakpoint
CREATE TABLE `__keep_matching_rules` AS SELECT * FROM `matching_rules`;--> statement-breakpoint
DROP TABLE `matching_rules`;--> statement-breakpoint
CREATE TABLE `matching_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`lease_id` text,
	`contra_account_id` text,
	`name` text,
	`field` text NOT NULL,
	`pattern` text NOT NULL,
	`confirmed` integer DEFAULT false NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`lease_id`) REFERENCES `leases`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`contra_account_id`) REFERENCES `contra_accounts`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `matching_rules`("id", "account_id", "lease_id", "contra_account_id", "name", "field", "pattern", "confirmed", "created_at") SELECT "id", "account_id", "lease_id", "contra_account_id", "name", "field", "pattern", "confirmed", "created_at" FROM `__keep_matching_rules`;--> statement-breakpoint
DROP TABLE `__keep_matching_rules`;--> statement-breakpoint
CREATE INDEX `matching_rules_account_id_idx` ON `matching_rules` (`account_id`);--> statement-breakpoint
CREATE INDEX `matching_rules_lease_id_idx` ON `matching_rules` (`lease_id`);--> statement-breakpoint
CREATE INDEX `matching_rules_contra_account_id_idx` ON `matching_rules` (`contra_account_id`);--> statement-breakpoint
CREATE TABLE `__keep_contra_accounts` AS SELECT * FROM `contra_accounts`;--> statement-breakpoint
DROP TABLE `contra_accounts`;--> statement-breakpoint
CREATE TABLE `contra_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`number` text,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`expense_category` text,
	`property_id` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`property_id`) REFERENCES `properties`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `contra_accounts`("id", "account_id", "number", "name", "kind", "expense_category", "property_id", "created_at") SELECT "id", "account_id", "number", "name", "kind", "expense_category", "property_id", "created_at" FROM `__keep_contra_accounts`;--> statement-breakpoint
DROP TABLE `__keep_contra_accounts`;--> statement-breakpoint
CREATE INDEX `contra_accounts_account_id_idx` ON `contra_accounts` (`account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `contra_accounts_number_unique` ON `contra_accounts` (`account_id`,`number`) WHERE "contra_accounts"."number" is not null;--> statement-breakpoint
CREATE INDEX `contra_accounts_property_id_idx` ON `contra_accounts` (`property_id`);--> statement-breakpoint
CREATE TABLE `__keep_deposit_settlements` AS SELECT * FROM `deposit_settlements`;--> statement-breakpoint
DROP TABLE `deposit_settlements`;--> statement-breakpoint
CREATE TABLE `deposit_settlements` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`lease_id` text NOT NULL,
	`date` text NOT NULL,
	`payout` integer NOT NULL,
	`remaining` integer NOT NULL,
	`items` text NOT NULL,
	`letter_text` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`lease_id`) REFERENCES `leases`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `deposit_settlements`("id", "account_id", "lease_id", "date", "payout", "remaining", "items", "letter_text", "created_at") SELECT "id", "account_id", "lease_id", "date", "payout", "remaining", "items", "letter_text", "created_at" FROM `__keep_deposit_settlements`;--> statement-breakpoint
DROP TABLE `__keep_deposit_settlements`;--> statement-breakpoint
CREATE INDEX `deposit_settlements_account_id_idx` ON `deposit_settlements` (`account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `deposit_settlements_lease_unique` ON `deposit_settlements` (`lease_id`);--> statement-breakpoint
CREATE TABLE `__keep_deposit_transactions` AS SELECT * FROM `deposit_transactions`;--> statement-breakpoint
DROP TABLE `deposit_transactions`;--> statement-breakpoint
CREATE TABLE `deposit_transactions` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`lease_id` text NOT NULL,
	`date` text NOT NULL,
	`amount` integer NOT NULL,
	`kind` text NOT NULL,
	`note` text,
	`bank_transaction_id` text,
	`settlement_id` text,
	`contra_account_id` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`lease_id`) REFERENCES `leases`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`bank_transaction_id`) REFERENCES `bank_transactions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`settlement_id`) REFERENCES `deposit_settlements`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`contra_account_id`) REFERENCES `contra_accounts`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `deposit_transactions`("id", "account_id", "lease_id", "date", "amount", "kind", "note", "bank_transaction_id", "settlement_id", "contra_account_id", "created_at") SELECT "id", "account_id", "lease_id", "date", "amount", "kind", "note", "bank_transaction_id", "settlement_id", "contra_account_id", "created_at" FROM `__keep_deposit_transactions`;--> statement-breakpoint
DROP TABLE `__keep_deposit_transactions`;--> statement-breakpoint
CREATE INDEX `deposit_transactions_account_id_idx` ON `deposit_transactions` (`account_id`);--> statement-breakpoint
CREATE INDEX `deposit_transactions_lease_id_idx` ON `deposit_transactions` (`lease_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `deposit_transactions_bank_transaction_unique` ON `deposit_transactions` (`bank_transaction_id`) WHERE "deposit_transactions"."bank_transaction_id" is not null;--> statement-breakpoint
CREATE INDEX `deposit_transactions_settlement_id_idx` ON `deposit_transactions` (`settlement_id`);--> statement-breakpoint
CREATE INDEX `deposit_transactions_contra_account_id_idx` ON `deposit_transactions` (`contra_account_id`);--> statement-breakpoint
CREATE TABLE `__keep_dismissed_hints` AS SELECT * FROM `dismissed_hints`;--> statement-breakpoint
DROP TABLE `dismissed_hints`;--> statement-breakpoint
CREATE TABLE `dismissed_hints` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`user_id` text NOT NULL,
	`key` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `dismissed_hints`("id", "account_id", "user_id", "key", "created_at") SELECT "id", "account_id", "user_id", "key", "created_at" FROM `__keep_dismissed_hints`;--> statement-breakpoint
DROP TABLE `__keep_dismissed_hints`;--> statement-breakpoint
CREATE UNIQUE INDEX `dismissed_hints_user_key_unique` ON `dismissed_hints` (`user_id`,`key`);--> statement-breakpoint
CREATE INDEX `dismissed_hints_account_id_idx` ON `dismissed_hints` (`account_id`);--> statement-breakpoint
CREATE TABLE `__keep_email_changes` AS SELECT * FROM `email_changes`;--> statement-breakpoint
DROP TABLE `email_changes`;--> statement-breakpoint
CREATE TABLE `email_changes` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`user_id` text NOT NULL,
	`email` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `email_changes`("id", "account_id", "user_id", "email", "expires_at", "created_at") SELECT "id", "account_id", "user_id", "email", "expires_at", "created_at" FROM `__keep_email_changes`;--> statement-breakpoint
DROP TABLE `__keep_email_changes`;--> statement-breakpoint
CREATE INDEX `email_changes_account_id_idx` ON `email_changes` (`account_id`);--> statement-breakpoint
CREATE INDEX `email_changes_user_id_idx` ON `email_changes` (`user_id`);--> statement-breakpoint
CREATE TABLE `__keep_expenses` AS SELECT * FROM `expenses`;--> statement-breakpoint
DROP TABLE `expenses`;--> statement-breakpoint
CREATE TABLE `expenses` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`property_id` text,
	`unit_id` text,
	`date` text NOT NULL,
	`amount` integer NOT NULL,
	`category` text NOT NULL,
	`description` text NOT NULL,
	`bank_transaction_id` text,
	`task_id` text,
	`service_provider_id` text,
	`contra_account_id` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`property_id`) REFERENCES `properties`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`unit_id`) REFERENCES `units`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`bank_transaction_id`) REFERENCES `bank_transactions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`service_provider_id`) REFERENCES `service_providers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`contra_account_id`) REFERENCES `contra_accounts`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `expenses`("id", "account_id", "property_id", "unit_id", "date", "amount", "category", "description", "bank_transaction_id", "task_id", "service_provider_id", "contra_account_id", "created_at") SELECT "id", "account_id", "property_id", "unit_id", "date", "amount", "category", "description", "bank_transaction_id", "task_id", "service_provider_id", "contra_account_id", "created_at" FROM `__keep_expenses`;--> statement-breakpoint
DROP TABLE `__keep_expenses`;--> statement-breakpoint
CREATE INDEX `expenses_account_id_date_idx` ON `expenses` (`account_id`,`date`);--> statement-breakpoint
CREATE INDEX `expenses_task_id_idx` ON `expenses` (`task_id`);--> statement-breakpoint
CREATE INDEX `expenses_service_provider_id_idx` ON `expenses` (`service_provider_id`);--> statement-breakpoint
CREATE INDEX `expenses_bank_transaction_id_idx` ON `expenses` (`bank_transaction_id`);--> statement-breakpoint
CREATE INDEX `expenses_property_id_idx` ON `expenses` (`property_id`);--> statement-breakpoint
CREATE INDEX `expenses_unit_id_idx` ON `expenses` (`unit_id`);--> statement-breakpoint
CREATE INDEX `expenses_contra_account_id_idx` ON `expenses` (`contra_account_id`);--> statement-breakpoint
CREATE TABLE `__keep_handover_protocols` AS SELECT * FROM `handover_protocols`;--> statement-breakpoint
DROP TABLE `handover_protocols`;--> statement-breakpoint
CREATE TABLE `handover_protocols` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`lease_id` text NOT NULL,
	`kind` text NOT NULL,
	`date` text NOT NULL,
	`attendees` text,
	`rooms` text NOT NULL,
	`keys` text NOT NULL,
	`readings` text NOT NULL,
	`notes` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`lease_id`) REFERENCES `leases`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `handover_protocols`("id", "account_id", "lease_id", "kind", "date", "attendees", "rooms", "keys", "readings", "notes", "created_at") SELECT "id", "account_id", "lease_id", "kind", "date", "attendees", "rooms", "keys", "readings", "notes", "created_at" FROM `__keep_handover_protocols`;--> statement-breakpoint
DROP TABLE `__keep_handover_protocols`;--> statement-breakpoint
CREATE INDEX `handover_protocols_account_id_idx` ON `handover_protocols` (`account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `handover_protocols_lease_kind_unique` ON `handover_protocols` (`lease_id`,`kind`);--> statement-breakpoint
CREATE TABLE `__keep_insurance_policies` AS SELECT * FROM `insurance_policies`;--> statement-breakpoint
DROP TABLE `insurance_policies`;--> statement-breakpoint
CREATE TABLE `insurance_policies` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`property_id` text NOT NULL,
	`kind` text NOT NULL,
	`insurer` text NOT NULL,
	`policy_number` text,
	`annual_premium` integer NOT NULL,
	`renewal_date` text NOT NULL,
	`notice_months` integer DEFAULT 3 NOT NULL,
	`end_date` text,
	`note` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`property_id`) REFERENCES `properties`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `insurance_policies`("id", "account_id", "property_id", "kind", "insurer", "policy_number", "annual_premium", "renewal_date", "notice_months", "end_date", "note", "created_at") SELECT "id", "account_id", "property_id", "kind", "insurer", "policy_number", "annual_premium", "renewal_date", "notice_months", "end_date", "note", "created_at" FROM `__keep_insurance_policies`;--> statement-breakpoint
DROP TABLE `__keep_insurance_policies`;--> statement-breakpoint
CREATE INDEX `insurance_policies_account_id_idx` ON `insurance_policies` (`account_id`);--> statement-breakpoint
CREATE INDEX `insurance_policies_property_id_idx` ON `insurance_policies` (`property_id`);--> statement-breakpoint
CREATE TABLE `__keep_invitations` AS SELECT * FROM `invitations`;--> statement-breakpoint
DROP TABLE `invitations`;--> statement-breakpoint
CREATE TABLE `invitations` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`email` text NOT NULL,
	`role` text DEFAULT 'manager' NOT NULL,
	`token_hash` text NOT NULL,
	`expires_at` integer NOT NULL,
	`invited_by` text,
	`accepted_at` integer,
	`revoked_at` integer,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`invited_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `invitations`("id", "account_id", "email", "role", "token_hash", "expires_at", "invited_by", "accepted_at", "revoked_at", "created_at") SELECT "id", "account_id", "email", "role", "token_hash", "expires_at", "invited_by", "accepted_at", "revoked_at", "created_at" FROM `__keep_invitations`;--> statement-breakpoint
DROP TABLE `__keep_invitations`;--> statement-breakpoint
CREATE UNIQUE INDEX `invitations_token_hash_unique` ON `invitations` (`token_hash`);--> statement-breakpoint
CREATE INDEX `invitations_account_id_idx` ON `invitations` (`account_id`);--> statement-breakpoint
CREATE INDEX `invitations_invited_by_idx` ON `invitations` (`invited_by`);--> statement-breakpoint
CREATE TABLE `__keep_lease_persons` AS SELECT * FROM `lease_persons`;--> statement-breakpoint
DROP TABLE `lease_persons`;--> statement-breakpoint
CREATE TABLE `lease_persons` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`lease_id` text NOT NULL,
	`valid_from` text NOT NULL,
	`persons` integer NOT NULL,
	`note` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`lease_id`) REFERENCES `leases`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `lease_persons`("id", "account_id", "lease_id", "valid_from", "persons", "note", "created_at") SELECT "id", "account_id", "lease_id", "valid_from", "persons", "note", "created_at" FROM `__keep_lease_persons`;--> statement-breakpoint
DROP TABLE `__keep_lease_persons`;--> statement-breakpoint
CREATE INDEX `lease_persons_account_id_idx` ON `lease_persons` (`account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `lease_persons_unique` ON `lease_persons` (`lease_id`,`valid_from`);--> statement-breakpoint
CREATE TABLE `__keep_lease_tenants` AS SELECT * FROM `lease_tenants`;--> statement-breakpoint
DROP TABLE `lease_tenants`;--> statement-breakpoint
CREATE TABLE `lease_tenants` (
	`lease_id` text NOT NULL,
	`tenant_id` text NOT NULL,
	`joined_on` text,
	`left_on` text,
	PRIMARY KEY(`lease_id`, `tenant_id`),
	FOREIGN KEY (`lease_id`) REFERENCES `leases`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `lease_tenants`("lease_id", "tenant_id", "joined_on", "left_on") SELECT "lease_id", "tenant_id", "joined_on", "left_on" FROM `__keep_lease_tenants`;--> statement-breakpoint
DROP TABLE `__keep_lease_tenants`;--> statement-breakpoint
CREATE INDEX `lease_tenants_tenant_id_idx` ON `lease_tenants` (`tenant_id`);--> statement-breakpoint
CREATE TABLE `__keep_lease_units` AS SELECT * FROM `lease_units`;--> statement-breakpoint
DROP TABLE `lease_units`;--> statement-breakpoint
CREATE TABLE `lease_units` (
	`account_id` text NOT NULL,
	`lease_id` text NOT NULL,
	`unit_id` text NOT NULL,
	PRIMARY KEY(`lease_id`, `unit_id`),
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`lease_id`) REFERENCES `leases`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`unit_id`) REFERENCES `units`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `lease_units`("account_id", "lease_id", "unit_id") SELECT "account_id", "lease_id", "unit_id" FROM `__keep_lease_units`;--> statement-breakpoint
DROP TABLE `__keep_lease_units`;--> statement-breakpoint
CREATE INDEX `lease_units_account_id_idx` ON `lease_units` (`account_id`);--> statement-breakpoint
CREATE INDEX `lease_units_unit_id_idx` ON `lease_units` (`unit_id`);--> statement-breakpoint
CREATE TABLE `__keep_rent_changes` AS SELECT * FROM `rent_changes`;--> statement-breakpoint
DROP TABLE `rent_changes`;--> statement-breakpoint
CREATE TABLE `rent_changes` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`lease_id` text NOT NULL,
	`valid_from` text NOT NULL,
	`base_rent` integer NOT NULL,
	`parking_rent` integer DEFAULT 0 NOT NULL,
	`operating_cost_prepayment` integer DEFAULT 0 NOT NULL,
	`heating_cost_prepayment` integer DEFAULT 0 NOT NULL,
	`reason` text NOT NULL,
	`status` text DEFAULT 'approved' NOT NULL,
	`note` text,
	`index_month` text,
	`index_value` real,
	`index_base_year` text DEFAULT '2020' NOT NULL,
	`letter_text` text,
	`letter_table` text,
	`delivered_on` text,
	`comparative_rent` integer,
	`comparison_source` text,
	`comparison_details` text,
	`capping_percent` integer,
	`consented_on` text,
	`created_by` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`lease_id`) REFERENCES `leases`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `rent_changes`("id", "account_id", "lease_id", "valid_from", "base_rent", "parking_rent", "operating_cost_prepayment", "heating_cost_prepayment", "reason", "status", "note", "index_month", "index_value", "index_base_year", "letter_text", "letter_table", "delivered_on", "comparative_rent", "comparison_source", "comparison_details", "capping_percent", "consented_on", "created_by", "created_at") SELECT "id", "account_id", "lease_id", "valid_from", "base_rent", "parking_rent", "operating_cost_prepayment", "heating_cost_prepayment", "reason", "status", "note", "index_month", "index_value", "index_base_year", "letter_text", "letter_table", "delivered_on", "comparative_rent", "comparison_source", "comparison_details", "capping_percent", "consented_on", "created_by", "created_at" FROM `__keep_rent_changes`;--> statement-breakpoint
DROP TABLE `__keep_rent_changes`;--> statement-breakpoint
CREATE INDEX `rent_changes_account_id_idx` ON `rent_changes` (`account_id`);--> statement-breakpoint
CREATE INDEX `rent_changes_lease_id_valid_from_idx` ON `rent_changes` (`lease_id`,`valid_from`);--> statement-breakpoint
CREATE UNIQUE INDEX `rent_changes_approved_unique` ON `rent_changes` (`lease_id`,`valid_from`) WHERE "rent_changes"."status" = 'approved';--> statement-breakpoint
CREATE INDEX `rent_changes_created_by_idx` ON `rent_changes` (`created_by`);--> statement-breakpoint
CREATE TABLE `__keep_payments` AS SELECT * FROM `payments`;--> statement-breakpoint
DROP TABLE `payments`;--> statement-breakpoint
CREATE TABLE `payments` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`lease_id` text NOT NULL,
	`date` text NOT NULL,
	`amount` integer NOT NULL,
	`note` text,
	`source` text DEFAULT 'manual' NOT NULL,
	`bank_transaction_id` text,
	`settlement_id` text,
	`contra_account_id` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`lease_id`) REFERENCES `leases`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`bank_transaction_id`) REFERENCES `bank_transactions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`settlement_id`) REFERENCES `deposit_settlements`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`contra_account_id`) REFERENCES `contra_accounts`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `payments`("id", "account_id", "lease_id", "date", "amount", "note", "source", "bank_transaction_id", "settlement_id", "contra_account_id", "created_at") SELECT "id", "account_id", "lease_id", "date", "amount", "note", "source", "bank_transaction_id", "settlement_id", "contra_account_id", "created_at" FROM `__keep_payments`;--> statement-breakpoint
DROP TABLE `__keep_payments`;--> statement-breakpoint
CREATE INDEX `payments_account_id_idx` ON `payments` (`account_id`);--> statement-breakpoint
CREATE INDEX `payments_lease_id_date_idx` ON `payments` (`lease_id`,`date`);--> statement-breakpoint
CREATE INDEX `payments_bank_transaction_id_idx` ON `payments` (`bank_transaction_id`);--> statement-breakpoint
CREATE INDEX `payments_settlement_id_idx` ON `payments` (`settlement_id`);--> statement-breakpoint
CREATE INDEX `payments_contra_account_id_idx` ON `payments` (`contra_account_id`);--> statement-breakpoint
CREATE TABLE `__keep_statement_results` AS SELECT * FROM `statement_results`;--> statement-breakpoint
DROP TABLE `statement_results`;--> statement-breakpoint
CREATE TABLE `statement_results` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`statement_id` text NOT NULL,
	`lease_id` text NOT NULL,
	`balance` integer NOT NULL,
	`result` text NOT NULL,
	`delivered_on` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`statement_id`) REFERENCES `operating_cost_statements`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`lease_id`) REFERENCES `leases`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `statement_results`("id", "account_id", "statement_id", "lease_id", "balance", "result", "delivered_on", "created_at") SELECT "id", "account_id", "statement_id", "lease_id", "balance", "result", "delivered_on", "created_at" FROM `__keep_statement_results`;--> statement-breakpoint
DROP TABLE `__keep_statement_results`;--> statement-breakpoint
CREATE INDEX `statement_results_account_id_idx` ON `statement_results` (`account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `statement_results_unique` ON `statement_results` (`statement_id`,`lease_id`);--> statement-breakpoint
CREATE INDEX `statement_results_lease_id_idx` ON `statement_results` (`lease_id`);--> statement-breakpoint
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
CREATE TABLE `__keep_payment_reminders` AS SELECT * FROM `payment_reminders`;--> statement-breakpoint
DROP TABLE `payment_reminders`;--> statement-breakpoint
CREATE TABLE `payment_reminders` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`lease_id` text NOT NULL,
	`level` integer NOT NULL,
	`date` text NOT NULL,
	`payment_deadline` text NOT NULL,
	`amount` integer NOT NULL,
	`items` text NOT NULL,
	`letter_text` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`lease_id`) REFERENCES `leases`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `payment_reminders`("id", "account_id", "lease_id", "level", "date", "payment_deadline", "amount", "items", "letter_text", "created_at") SELECT "id", "account_id", "lease_id", "level", "date", "payment_deadline", "amount", "items", "letter_text", "created_at" FROM `__keep_payment_reminders`;--> statement-breakpoint
DROP TABLE `__keep_payment_reminders`;--> statement-breakpoint
CREATE INDEX `payment_reminders_account_id_idx` ON `payment_reminders` (`account_id`);--> statement-breakpoint
CREATE INDEX `payment_reminders_lease_id_date_idx` ON `payment_reminders` (`lease_id`,`date`);--> statement-breakpoint
CREATE TABLE `__keep_rent_charges` AS SELECT * FROM `rent_charges`;--> statement-breakpoint
DROP TABLE `rent_charges`;--> statement-breakpoint
CREATE TABLE `rent_charges` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`lease_id` text NOT NULL,
	`period` text NOT NULL,
	`due_date` text,
	`base_rent` integer DEFAULT 0 NOT NULL,
	`parking_rent` integer DEFAULT 0 NOT NULL,
	`operating_cost_prepayment` integer DEFAULT 0 NOT NULL,
	`heating_cost_prepayment` integer DEFAULT 0 NOT NULL,
	`amount` integer NOT NULL,
	`kind` text NOT NULL,
	`reference_id` text,
	`reverses_charge_id` text,
	`note` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`lease_id`) REFERENCES `leases`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`reverses_charge_id`) REFERENCES `rent_charges`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `rent_charges`("id", "account_id", "lease_id", "period", "due_date", "base_rent", "parking_rent", "operating_cost_prepayment", "heating_cost_prepayment", "amount", "kind", "reference_id", "reverses_charge_id", "note", "created_at") SELECT "id", "account_id", "lease_id", "period", "due_date", "base_rent", "parking_rent", "operating_cost_prepayment", "heating_cost_prepayment", "amount", "kind", "reference_id", "reverses_charge_id", "note", "created_at" FROM `__keep_rent_charges`;--> statement-breakpoint
DROP TABLE `__keep_rent_charges`;--> statement-breakpoint
CREATE INDEX `rent_charges_account_id_idx` ON `rent_charges` (`account_id`);--> statement-breakpoint
CREATE INDEX `rent_charges_lease_id_period_idx` ON `rent_charges` (`lease_id`,`period`);--> statement-breakpoint
CREATE UNIQUE INDEX `rent_charges_rent_unique` ON `rent_charges` (`lease_id`,`period`) WHERE "rent_charges"."kind" = 'rent';--> statement-breakpoint
CREATE UNIQUE INDEX `rent_charges_reference_unique` ON `rent_charges` (`lease_id`,`reference_id`) WHERE "rent_charges"."reference_id" is not null and "rent_charges"."reverses_charge_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX `rent_charges_reversal_unique` ON `rent_charges` (`reverses_charge_id`,`reference_id`) WHERE "rent_charges"."reverses_charge_id" is not null;--> statement-breakpoint
CREATE TABLE `__keep_tenant_portals` AS SELECT * FROM `tenant_portals`;--> statement-breakpoint
DROP TABLE `tenant_portals`;--> statement-breakpoint
CREATE TABLE `tenant_portals` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`lease_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`lease_id`) REFERENCES `leases`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `tenant_portals`("id", "account_id", "lease_id", "token_hash", "created_at") SELECT "id", "account_id", "lease_id", "token_hash", "created_at" FROM `__keep_tenant_portals`;--> statement-breakpoint
DROP TABLE `__keep_tenant_portals`;--> statement-breakpoint
CREATE UNIQUE INDEX `tenant_portals_lease_id_unique` ON `tenant_portals` (`lease_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `tenant_portals_token_hash_unique` ON `tenant_portals` (`token_hash`);--> statement-breakpoint
CREATE INDEX `tenant_portals_account_id_idx` ON `tenant_portals` (`account_id`);--> statement-breakpoint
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
	FOREIGN KEY (`unit_id`) REFERENCES `units`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `leases`("id", "account_id", "unit_id", "start_date", "end_date", "base_rent", "parking_rent", "operating_cost_prepayment", "heating_cost_prepayment", "security_deposit", "kind", "rent_model", "operating_cost_model", "heating_cost_model", "persons", "rent_due_day", "ledger_start", "terminated_at", "terminated_by", "index_base_month", "index_base_value", "index_base_year", "notes", "main_tenant_id", "created_at") SELECT "id", "account_id", "unit_id", "start_date", "end_date", "base_rent", "parking_rent", "operating_cost_prepayment", "heating_cost_prepayment", "security_deposit", "kind", "rent_model", "operating_cost_model", "heating_cost_model", "persons", "rent_due_day", "ledger_start", "terminated_at", "terminated_by", "index_base_month", "index_base_value", "index_base_year", "notes", "main_tenant_id", "created_at" FROM `__keep_leases`;--> statement-breakpoint
DROP TABLE `__keep_leases`;--> statement-breakpoint
CREATE INDEX `leases_account_id_idx` ON `leases` (`account_id`);--> statement-breakpoint
CREATE INDEX `leases_unit_id_idx` ON `leases` (`unit_id`);--> statement-breakpoint
CREATE TABLE `__keep_lettings` AS SELECT * FROM `lettings`;--> statement-breakpoint
DROP TABLE `lettings`;--> statement-breakpoint
CREATE TABLE `lettings` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`unit_id` text NOT NULL,
	`available_from` text,
	`base_rent` integer DEFAULT 0 NOT NULL,
	`operating_cost_prepayment` integer DEFAULT 0 NOT NULL,
	`heating_cost_prepayment` integer DEFAULT 0 NOT NULL,
	`security_deposit` integer DEFAULT 0 NOT NULL,
	`requires_wbs` integer DEFAULT false NOT NULL,
	`notes` text,
	`closed_at` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`unit_id`) REFERENCES `units`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `lettings`("id", "account_id", "unit_id", "available_from", "base_rent", "operating_cost_prepayment", "heating_cost_prepayment", "security_deposit", "requires_wbs", "notes", "closed_at", "created_at") SELECT "id", "account_id", "unit_id", "available_from", "base_rent", "operating_cost_prepayment", "heating_cost_prepayment", "security_deposit", "requires_wbs", "notes", "closed_at", "created_at" FROM `__keep_lettings`;--> statement-breakpoint
DROP TABLE `__keep_lettings`;--> statement-breakpoint
CREATE INDEX `lettings_account_id_idx` ON `lettings` (`account_id`);--> statement-breakpoint
CREATE INDEX `lettings_unit_id_idx` ON `lettings` (`unit_id`);--> statement-breakpoint
CREATE TABLE `__keep_meter_readings` AS SELECT * FROM `meter_readings`;--> statement-breakpoint
DROP TABLE `meter_readings`;--> statement-breakpoint
CREATE TABLE `meter_readings` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`meter_id` text NOT NULL,
	`read_at` text NOT NULL,
	`value` real NOT NULL,
	`estimated` integer DEFAULT false NOT NULL,
	`note` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`meter_id`) REFERENCES `meters`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `meter_readings`("id", "account_id", "meter_id", "read_at", "value", "estimated", "note", "created_at") SELECT "id", "account_id", "meter_id", "read_at", "value", "estimated", "note", "created_at" FROM `__keep_meter_readings`;--> statement-breakpoint
DROP TABLE `__keep_meter_readings`;--> statement-breakpoint
CREATE INDEX `meter_readings_account_id_idx` ON `meter_readings` (`account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `meter_readings_unique` ON `meter_readings` (`meter_id`,`read_at`);--> statement-breakpoint
CREATE TABLE `__keep_meters` AS SELECT * FROM `meters`;--> statement-breakpoint
DROP TABLE `meters`;--> statement-breakpoint
CREATE TABLE `meters` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`property_id` text NOT NULL,
	`unit_id` text,
	`kind` text NOT NULL,
	`serial_number` text,
	`unit` text NOT NULL,
	`location` text,
	`installed_at` text,
	`removed_at` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`property_id`) REFERENCES `properties`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`unit_id`) REFERENCES `units`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `meters`("id", "account_id", "property_id", "unit_id", "kind", "serial_number", "unit", "location", "installed_at", "removed_at", "created_at") SELECT "id", "account_id", "property_id", "unit_id", "kind", "serial_number", "unit", "location", "installed_at", "removed_at", "created_at" FROM `__keep_meters`;--> statement-breakpoint
DROP TABLE `__keep_meters`;--> statement-breakpoint
CREATE INDEX `meters_account_id_idx` ON `meters` (`account_id`);--> statement-breakpoint
CREATE INDEX `meters_property_id_idx` ON `meters` (`property_id`);--> statement-breakpoint
CREATE INDEX `meters_unit_id_idx` ON `meters` (`unit_id`);--> statement-breakpoint
CREATE TABLE `__keep_notification_deliveries` AS SELECT * FROM `notification_deliveries`;--> statement-breakpoint
DROP TABLE `notification_deliveries`;--> statement-breakpoint
CREATE TABLE `notification_deliveries` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`user_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`summary` text NOT NULL,
	`error` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`channel_id`) REFERENCES `notification_channels`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `notification_deliveries`("id", "account_id", "user_id", "channel_id", "summary", "error", "created_at") SELECT "id", "account_id", "user_id", "channel_id", "summary", "error", "created_at" FROM `__keep_notification_deliveries`;--> statement-breakpoint
DROP TABLE `__keep_notification_deliveries`;--> statement-breakpoint
CREATE INDEX `notification_deliveries_account_id_idx` ON `notification_deliveries` (`account_id`);--> statement-breakpoint
CREATE INDEX `notification_deliveries_user_id_idx` ON `notification_deliveries` (`user_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `notification_deliveries_channel_id_idx` ON `notification_deliveries` (`channel_id`);--> statement-breakpoint
CREATE TABLE `__keep_notification_channels` AS SELECT * FROM `notification_channels`;--> statement-breakpoint
DROP TABLE `notification_channels`;--> statement-breakpoint
CREATE TABLE `notification_channels` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`user_id` text NOT NULL,
	`kind` text NOT NULL,
	`url` text,
	`secret` text,
	`label` text,
	`origin` text NOT NULL,
	`urgent_only` integer DEFAULT false NOT NULL,
	`details` integer DEFAULT false NOT NULL,
	`failures` integer DEFAULT 0 NOT NULL,
	`last_error` text,
	`last_sent_at` integer,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `notification_channels`("id", "account_id", "user_id", "kind", "url", "secret", "label", "origin", "urgent_only", "details", "failures", "last_error", "last_sent_at", "created_at") SELECT "id", "account_id", "user_id", "kind", "url", "secret", "label", "origin", "urgent_only", "details", "failures", "last_error", "last_sent_at", "created_at" FROM `__keep_notification_channels`;--> statement-breakpoint
DROP TABLE `__keep_notification_channels`;--> statement-breakpoint
CREATE INDEX `notification_channels_account_id_idx` ON `notification_channels` (`account_id`);--> statement-breakpoint
CREATE INDEX `notification_channels_user_id_idx` ON `notification_channels` (`user_id`);--> statement-breakpoint
CREATE TABLE `__keep_notification_states` AS SELECT * FROM `notification_states`;--> statement-breakpoint
DROP TABLE `notification_states`;--> statement-breakpoint
CREATE TABLE `notification_states` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`user_id` text NOT NULL,
	`entry` text NOT NULL,
	`date` text NOT NULL,
	`stage` text,
	`snoozed_until` text,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `notification_states`("id", "account_id", "user_id", "entry", "date", "stage", "snoozed_until", "updated_at") SELECT "id", "account_id", "user_id", "entry", "date", "stage", "snoozed_until", "updated_at" FROM `__keep_notification_states`;--> statement-breakpoint
DROP TABLE `__keep_notification_states`;--> statement-breakpoint
CREATE UNIQUE INDEX `notification_states_user_entry_unique` ON `notification_states` (`user_id`,`entry`);--> statement-breakpoint
CREATE INDEX `notification_states_account_id_idx` ON `notification_states` (`account_id`);--> statement-breakpoint
CREATE TABLE `__keep_oauth_codes` AS SELECT * FROM `oauth_codes`;--> statement-breakpoint
DROP TABLE `oauth_codes`;--> statement-breakpoint
CREATE TABLE `oauth_codes` (
	`id` text PRIMARY KEY NOT NULL,
	`client_id` text NOT NULL,
	`user_id` text NOT NULL,
	`scope` text NOT NULL,
	`redirect_uri` text NOT NULL,
	`code_challenge` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`client_id`) REFERENCES `oauth_clients`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `oauth_codes`("id", "client_id", "user_id", "scope", "redirect_uri", "code_challenge", "expires_at", "created_at") SELECT "id", "client_id", "user_id", "scope", "redirect_uri", "code_challenge", "expires_at", "created_at" FROM `__keep_oauth_codes`;--> statement-breakpoint
DROP TABLE `__keep_oauth_codes`;--> statement-breakpoint
CREATE INDEX `oauth_codes_user_id_idx` ON `oauth_codes` (`user_id`);--> statement-breakpoint
CREATE INDEX `oauth_codes_client_id_idx` ON `oauth_codes` (`client_id`);--> statement-breakpoint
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
	FOREIGN KEY (`approved_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `operating_cost_statements`("id", "account_id", "property_id", "period_start", "period_end", "version", "status", "corrects_id", "result", "late_approval_justified", "approved_at", "approved_by", "note", "created_at") SELECT "id", "account_id", "property_id", "period_start", "period_end", "version", "status", "corrects_id", "result", "late_approval_justified", "approved_at", "approved_by", "note", "created_at" FROM `__keep_operating_cost_statements`;--> statement-breakpoint
DROP TABLE `__keep_operating_cost_statements`;--> statement-breakpoint
CREATE INDEX `operating_cost_statements_account_id_idx` ON `operating_cost_statements` (`account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `operating_cost_statements_version_unique` ON `operating_cost_statements` (`property_id`,`period_start`,`period_end`,`version`);--> statement-breakpoint
CREATE INDEX `operating_cost_statements_approved_by_idx` ON `operating_cost_statements` (`approved_by`);--> statement-breakpoint
CREATE TABLE `__keep_other_bookings` AS SELECT * FROM `other_bookings`;--> statement-breakpoint
DROP TABLE `other_bookings`;--> statement-breakpoint
CREATE TABLE `other_bookings` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`kind` text NOT NULL,
	`contra_account_id` text,
	`property_id` text,
	`date` text NOT NULL,
	`amount` integer NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`bank_transaction_id` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`contra_account_id`) REFERENCES `contra_accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`property_id`) REFERENCES `properties`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`bank_transaction_id`) REFERENCES `bank_transactions`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `other_bookings`("id", "account_id", "kind", "contra_account_id", "property_id", "date", "amount", "description", "bank_transaction_id", "created_at") SELECT "id", "account_id", "kind", "contra_account_id", "property_id", "date", "amount", "description", "bank_transaction_id", "created_at" FROM `__keep_other_bookings`;--> statement-breakpoint
DROP TABLE `__keep_other_bookings`;--> statement-breakpoint
CREATE INDEX `other_bookings_account_id_date_idx` ON `other_bookings` (`account_id`,`date`);--> statement-breakpoint
CREATE UNIQUE INDEX `other_bookings_bank_transaction_unique` ON `other_bookings` (`bank_transaction_id`);--> statement-breakpoint
CREATE INDEX `other_bookings_contra_account_id_idx` ON `other_bookings` (`contra_account_id`);--> statement-breakpoint
CREATE INDEX `other_bookings_property_id_idx` ON `other_bookings` (`property_id`);--> statement-breakpoint
CREATE TABLE `__keep_password_resets` AS SELECT * FROM `password_resets`;--> statement-breakpoint
DROP TABLE `password_resets`;--> statement-breakpoint
CREATE TABLE `password_resets` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `password_resets`("id", "user_id", "expires_at", "created_at") SELECT "id", "user_id", "expires_at", "created_at" FROM `__keep_password_resets`;--> statement-breakpoint
DROP TABLE `__keep_password_resets`;--> statement-breakpoint
CREATE INDEX `password_resets_user_id_idx` ON `password_resets` (`user_id`);--> statement-breakpoint
CREATE TABLE `__keep_units` AS SELECT * FROM `units`;--> statement-breakpoint
DROP TABLE `units`;--> statement-breakpoint
CREATE TABLE `units` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`property_id` text NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`floor_area` real,
	`floor` text,
	`rooms` real,
	`notes` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`property_id`) REFERENCES `properties`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `units`("id", "account_id", "property_id", "name", "kind", "floor_area", "floor", "rooms", "notes", "created_at") SELECT "id", "account_id", "property_id", "name", "kind", "floor_area", "floor", "rooms", "notes", "created_at" FROM `__keep_units`;--> statement-breakpoint
DROP TABLE `__keep_units`;--> statement-breakpoint
CREATE INDEX `units_account_id_idx` ON `units` (`account_id`);--> statement-breakpoint
CREATE INDEX `units_property_id_idx` ON `units` (`property_id`);--> statement-breakpoint
CREATE TABLE `__keep_tax_years` AS SELECT * FROM `tax_years`;--> statement-breakpoint
DROP TABLE `tax_years`;--> statement-breakpoint
CREATE TABLE `tax_years` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`property_id` text NOT NULL,
	`year` integer NOT NULL,
	`loan_interest` integer,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`property_id`) REFERENCES `properties`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `tax_years`("id", "account_id", "property_id", "year", "loan_interest", "created_at") SELECT "id", "account_id", "property_id", "year", "loan_interest", "created_at" FROM `__keep_tax_years`;--> statement-breakpoint
DROP TABLE `__keep_tax_years`;--> statement-breakpoint
CREATE INDEX `tax_years_account_id_idx` ON `tax_years` (`account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `tax_years_property_year_unique` ON `tax_years` (`property_id`,`year`);--> statement-breakpoint
CREATE TABLE `__keep_properties` AS SELECT * FROM `properties`;--> statement-breakpoint
DROP TABLE `properties`;--> statement-breakpoint
CREATE TABLE `properties` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`name` text NOT NULL,
	`street` text NOT NULL,
	`postal_code` text NOT NULL,
	`city` text NOT NULL,
	`kind` text DEFAULT 'building' NOT NULL,
	`association_manager` text,
	`ownership_share` real,
	`ownership_share_total` real,
	`building_use` text DEFAULT 'residential' NOT NULL,
	`state` text,
	`vacancy_persons` integer DEFAULT 1 NOT NULL,
	`acquisition_date` text,
	`acquisition_cost` integer,
	`building_share` real,
	`depreciation_rate` real,
	`loan_amount` integer,
	`notes` text,
	`latitude` real,
	`longitude` real,
	`geocoded_address` text,
	`archived_at` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `properties`("id", "account_id", "name", "street", "postal_code", "city", "kind", "association_manager", "ownership_share", "ownership_share_total", "building_use", "state", "vacancy_persons", "acquisition_date", "acquisition_cost", "building_share", "depreciation_rate", "loan_amount", "notes", "latitude", "longitude", "geocoded_address", "archived_at", "created_at") SELECT "id", "account_id", "name", "street", "postal_code", "city", "kind", "association_manager", "ownership_share", "ownership_share_total", "building_use", "state", "vacancy_persons", "acquisition_date", "acquisition_cost", "building_share", "depreciation_rate", "loan_amount", "notes", "latitude", "longitude", "geocoded_address", "archived_at", "created_at" FROM `__keep_properties`;--> statement-breakpoint
DROP TABLE `__keep_properties`;--> statement-breakpoint
CREATE INDEX `properties_account_id_idx` ON `properties` (`account_id`);--> statement-breakpoint
CREATE TABLE `__keep_service_providers` AS SELECT * FROM `service_providers`;--> statement-breakpoint
DROP TABLE `service_providers`;--> statement-breakpoint
CREATE TABLE `service_providers` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`name` text NOT NULL,
	`service` text,
	`phone` text,
	`email` text,
	`note` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `service_providers`("id", "account_id", "name", "service", "phone", "email", "note", "created_at") SELECT "id", "account_id", "name", "service", "phone", "email", "note", "created_at" FROM `__keep_service_providers`;--> statement-breakpoint
DROP TABLE `__keep_service_providers`;--> statement-breakpoint
CREATE INDEX `service_providers_account_id_idx` ON `service_providers` (`account_id`);--> statement-breakpoint
CREATE TABLE `__keep_sessions` AS SELECT * FROM `sessions`;--> statement-breakpoint
DROP TABLE `sessions`;--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `sessions`("id", "user_id", "expires_at", "created_at") SELECT "id", "user_id", "expires_at", "created_at" FROM `__keep_sessions`;--> statement-breakpoint
DROP TABLE `__keep_sessions`;--> statement-breakpoint
CREATE INDEX `sessions_user_id_idx` ON `sessions` (`user_id`);--> statement-breakpoint
CREATE TABLE `__keep_tenants` AS SELECT * FROM `tenants`;--> statement-breakpoint
DROP TABLE `tenants`;--> statement-breakpoint
CREATE TABLE `tenants` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`salutation` text,
	`first_name` text NOT NULL,
	`last_name` text NOT NULL,
	`birth_date` text,
	`email` text,
	`phone` text,
	`street` text,
	`postal_code` text,
	`city` text,
	`notes` text,
	`archived_at` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `tenants`("id", "account_id", "salutation", "first_name", "last_name", "birth_date", "email", "phone", "street", "postal_code", "city", "notes", "archived_at", "created_at") SELECT "id", "account_id", "salutation", "first_name", "last_name", "birth_date", "email", "phone", "street", "postal_code", "city", "notes", "archived_at", "created_at" FROM `__keep_tenants`;--> statement-breakpoint
DROP TABLE `__keep_tenants`;--> statement-breakpoint
CREATE INDEX `tenants_account_id_idx` ON `tenants` (`account_id`);--> statement-breakpoint
CREATE TABLE `__keep_users` AS SELECT * FROM `users`;--> statement-breakpoint
DROP TABLE `users`;--> statement-breakpoint
CREATE TABLE `users` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`email` text NOT NULL,
	`password_hash` text NOT NULL,
	`role` text DEFAULT 'owner' NOT NULL,
	`name` text,
	`show_property_maps` integer DEFAULT true NOT NULL,
	`theme` text DEFAULT 'system' NOT NULL,
	`amount_input` text DEFAULT 'comma' NOT NULL,
	`deadline_mail_origin` text,
	`deadline_mail_sent_on` text,
	`notification_hour` integer DEFAULT 7 NOT NULL,
	`notification_weekends` integer DEFAULT false NOT NULL,
	`notifications_checked_on` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `users`("id", "account_id", "email", "password_hash", "role", "name", "show_property_maps", "theme", "amount_input", "deadline_mail_origin", "deadline_mail_sent_on", "notification_hour", "notification_weekends", "notifications_checked_on", "created_at") SELECT "id", "account_id", "email", "password_hash", "role", "name", "show_property_maps", "theme", "amount_input", "deadline_mail_origin", "deadline_mail_sent_on", "notification_hour", "notification_weekends", "notifications_checked_on", "created_at" FROM `__keep_users`;--> statement-breakpoint
DROP TABLE `__keep_users`;--> statement-breakpoint
CREATE UNIQUE INDEX `users_email_unique` ON `users` (`email`);--> statement-breakpoint
CREATE INDEX `users_account_id_idx` ON `users` (`account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `users_account_owner_unique` ON `users` (`account_id`) WHERE "users"."role" = 'owner';
