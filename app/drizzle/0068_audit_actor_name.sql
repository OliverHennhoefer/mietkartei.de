ALTER TABLE `audit_log` ADD `actor_name` text;--> statement-breakpoint
-- The users who still exist; changes of users removed before this migration stay without a name.
UPDATE `audit_log` SET `actor_name` = (
	SELECT coalesce(nullif(trim(`users`.`name`), ''), `users`.`email`) FROM `users` WHERE `users`.`id` = `audit_log`.`user_id`
) WHERE `user_id` IS NOT NULL;
