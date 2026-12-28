ALTER TABLE `lease_tenants` ADD `is_main_tenant` integer;--> statement-breakpoint
ALTER TABLE `lease_tenants` ADD `is_contact` integer DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `lease_tenants_contact_idx` ON `lease_tenants` (`lease_id`) WHERE "lease_tenants"."is_contact" = 1;