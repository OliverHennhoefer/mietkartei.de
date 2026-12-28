ALTER TABLE `bank_accounts` ADD `from_profile` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `deposit_settlements` ADD `payment_iban` text;--> statement-breakpoint
ALTER TABLE `deposit_settlements` ADD `payment_holder` text;--> statement-breakpoint
ALTER TABLE `leases` ADD `rent_bank_account_id` text REFERENCES bank_accounts(id);--> statement-breakpoint
CREATE INDEX `leases_rent_bank_account_id_idx` ON `leases` (`rent_bank_account_id`);--> statement-breakpoint
ALTER TABLE `payment_reminders` ADD `payment_iban` text;--> statement-breakpoint
ALTER TABLE `payment_reminders` ADD `payment_holder` text;--> statement-breakpoint
ALTER TABLE `properties` ADD `rent_bank_account_id` text REFERENCES bank_accounts(id);--> statement-breakpoint
CREATE INDEX `properties_rent_bank_account_id_idx` ON `properties` (`rent_bank_account_id`);--> statement-breakpoint
-- Preserve existing bank details, even when two landlords happen to use the same IBAN.
INSERT INTO bank_accounts (id, account_id, name, iban, holder, from_profile)
SELECT lower(hex(randomblob(16))), a.id,
       coalesce(nullif(trim(a.bank_name), ''), 'Mietkonto'),
       upper(replace(a.iban, ' ', '')),
       coalesce(trim(a.landlord_name), ''), 1
FROM accounts a
WHERE trim(a.iban) <> '' AND NOT EXISTS (
    SELECT 1 FROM bank_accounts b WHERE b.account_id = a.id
    AND upper(replace(b.iban, ' ', '')) = upper(replace(a.iban, ' ', ''))
);
