CREATE TABLE `sender_profiles` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`landlord_name` text,
	`street` text,
	`postal_code` text,
	`city` text,
	`is_default` integer DEFAULT false NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `sender_profiles_account_id_idx` ON `sender_profiles` (`account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `sender_profiles_account_default_unique` ON `sender_profiles` (`account_id`) WHERE "sender_profiles"."is_default" = 1;--> statement-breakpoint
ALTER TABLE `properties` ADD `sender_profile_id` text REFERENCES sender_profiles(id);--> statement-breakpoint
CREATE INDEX `properties_sender_profile_id_idx` ON `properties` (`sender_profile_id`);--> statement-breakpoint
-- Preserve existing account-level landlord sender details as each account's default sender profile.
INSERT INTO sender_profiles (id, account_id, landlord_name, street, postal_code, city, is_default)
SELECT lower(hex(randomblob(16))), a.id,
       nullif(trim(a.landlord_name), ''),
       nullif(trim(a.street), ''),
       nullif(trim(a.postal_code), ''),
       nullif(trim(a.city), ''),
       1
FROM accounts a
WHERE (
    coalesce(trim(a.landlord_name), '') <> ''
    OR coalesce(trim(a.street), '') <> ''
    OR coalesce(trim(a.postal_code), '') <> ''
    OR coalesce(trim(a.city), '') <> ''
)
AND NOT EXISTS (
    SELECT 1 FROM sender_profiles s WHERE s.account_id = a.id AND s.is_default = 1
);