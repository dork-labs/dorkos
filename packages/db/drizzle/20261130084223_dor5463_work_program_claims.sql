CREATE TABLE `work_program_claims` (
	`owner_account_id` text NOT NULL,
	`item_ref` text NOT NULL,
	`key_id` text NOT NULL,
	`note` text,
	`claimed_at` text NOT NULL,
	`last_seen_at` text NOT NULL,
	PRIMARY KEY(`owner_account_id`, `item_ref`),
	CONSTRAINT "work_program_claims_ref_length" CHECK(length("work_program_claims"."item_ref") BETWEEN 1 AND 300),
	CONSTRAINT "work_program_claims_key_length" CHECK(length("work_program_claims"."key_id") BETWEEN 1 AND 64),
	CONSTRAINT "work_program_claims_note_length" CHECK("work_program_claims"."note" IS NULL OR length("work_program_claims"."note") <= 200)
);
--> statement-breakpoint
CREATE INDEX `work_program_claims_key_idx` ON `work_program_claims` (`key_id`);