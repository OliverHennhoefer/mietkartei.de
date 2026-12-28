CREATE TABLE `user_factors` (
	`user_id` text PRIMARY KEY NOT NULL,
	`ciphertext` text NOT NULL,
	`recovery_hashes` text NOT NULL,
	`last_step` integer NOT NULL,
	`challenge_hash` text,
	`challenge_expires` integer,
	`attempts` integer DEFAULT 0 NOT NULL,
	`window_start` integer DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `user_factors_challenge_hash_unique` ON `user_factors` (`challenge_hash`);