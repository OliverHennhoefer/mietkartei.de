CREATE TABLE `update_checks` (
	`id` text PRIMARY KEY NOT NULL,
	`attempted_at` integer NOT NULL,
	`succeeded_at` integer,
	`latest_version` text,
	`releases_json` text,
	`error` text
);
