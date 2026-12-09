CREATE TABLE `feedback_sends` (
	`id` text PRIMARY KEY NOT NULL,
	`sender` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `feedback_sends_sender_idx` ON `feedback_sends` (`sender`,`created_at`);