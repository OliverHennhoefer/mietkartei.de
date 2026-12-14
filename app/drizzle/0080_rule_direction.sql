ALTER TABLE `matching_rules` ADD `direction` text DEFAULT 'both' NOT NULL;--> statement-breakpoint
-- A lease rule only ever took incoming money; say so, so the list of rules shows it.
UPDATE `matching_rules` SET `direction` = 'incoming' WHERE `lease_id` IS NOT NULL;
