PRAGMA defer_foreign_keys = on;--> statement-breakpoint
CREATE TABLE `memberships` (
	`user_id` text NOT NULL,
	`account_id` text NOT NULL,
	`role` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	PRIMARY KEY(`user_id`, `account_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `memberships`("user_id", "account_id", "role", "created_at") SELECT "id", "account_id", "role", "created_at" FROM `users`;--> statement-breakpoint
CREATE INDEX `memberships_account_id_idx` ON `memberships` (`account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `memberships_account_owner_unique` ON `memberships` (`account_id`) WHERE "memberships"."role" = 'owner';--> statement-breakpoint
CREATE TABLE `__keep_sessions` AS SELECT * FROM `sessions`;--> statement-breakpoint
DROP TABLE `sessions`;--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`account_id` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `sessions`("id", "user_id", "account_id", "expires_at", "created_at") SELECT s."id", s."user_id", u."account_id", s."expires_at", s."created_at" FROM `__keep_sessions` s JOIN `users` u ON u."id" = s."user_id";--> statement-breakpoint
DROP TABLE `__keep_sessions`;--> statement-breakpoint
CREATE INDEX `sessions_user_id_idx` ON `sessions` (`user_id`);--> statement-breakpoint
CREATE INDEX `sessions_account_id_idx` ON `sessions` (`account_id`);--> statement-breakpoint
CREATE TABLE `__keep_oauth_codes` AS SELECT * FROM `oauth_codes`;--> statement-breakpoint
DROP TABLE `oauth_codes`;--> statement-breakpoint
CREATE TABLE `oauth_codes` (
	`id` text PRIMARY KEY NOT NULL,
	`client_id` text NOT NULL,
	`user_id` text NOT NULL,
	`account_id` text NOT NULL,
	`scope` text NOT NULL,
	`redirect_uri` text NOT NULL,
	`code_challenge` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`client_id`) REFERENCES `oauth_clients`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `oauth_codes`("id", "client_id", "user_id", "account_id", "scope", "redirect_uri", "code_challenge", "expires_at", "created_at") SELECT c."id", c."client_id", c."user_id", u."account_id", c."scope", c."redirect_uri", c."code_challenge", c."expires_at", c."created_at" FROM `__keep_oauth_codes` c JOIN `users` u ON u."id" = c."user_id";--> statement-breakpoint
DROP TABLE `__keep_oauth_codes`;--> statement-breakpoint
CREATE INDEX `oauth_codes_user_id_idx` ON `oauth_codes` (`user_id`);--> statement-breakpoint
CREATE INDEX `oauth_codes_client_id_idx` ON `oauth_codes` (`client_id`);--> statement-breakpoint
CREATE INDEX `oauth_codes_account_id_idx` ON `oauth_codes` (`account_id`);--> statement-breakpoint
CREATE TABLE `__keep_users` AS SELECT * FROM `users`;--> statement-breakpoint
DROP TABLE `users`;--> statement-breakpoint
CREATE TABLE `users` (
	`id` text PRIMARY KEY NOT NULL,
	`email` text NOT NULL,
	`password_hash` text NOT NULL,
	`name` text,
	`show_property_maps` integer DEFAULT true NOT NULL,
	`theme` text DEFAULT 'system' NOT NULL,
	`amount_input` text DEFAULT 'comma' NOT NULL,
	`deadline_mail_origin` text,
	`deadline_mail_sent_on` text,
	`notification_hour` integer DEFAULT 7 NOT NULL,
	`notification_weekends` integer DEFAULT false NOT NULL,
	`notifications_checked_on` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL
);
--> statement-breakpoint
INSERT INTO `users`("id", "email", "password_hash", "name", "show_property_maps", "theme", "amount_input", "deadline_mail_origin", "deadline_mail_sent_on", "notification_hour", "notification_weekends", "notifications_checked_on", "created_at") SELECT "id", "email", "password_hash", "name", "show_property_maps", "theme", "amount_input", "deadline_mail_origin", "deadline_mail_sent_on", "notification_hour", "notification_weekends", "notifications_checked_on", "created_at" FROM `__keep_users`;--> statement-breakpoint
DROP TABLE `__keep_users`;--> statement-breakpoint
CREATE UNIQUE INDEX `users_email_unique` ON `users` (`email`);
