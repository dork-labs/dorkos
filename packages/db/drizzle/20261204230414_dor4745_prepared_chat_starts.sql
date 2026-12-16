CREATE TABLE `prepared_chat_starts` (
	`session_id` text PRIMARY KEY NOT NULL,
	`lease_id` text NOT NULL,
	`owner_agent_id` text NOT NULL,
	`owner_agent_path` text NOT NULL,
	`boot` text NOT NULL,
	`secret_hash` text NOT NULL,
	`state` text NOT NULL,
	`plan` text,
	`plan_hash` text,
	`settings_hash` text,
	`issued_at` integer NOT NULL,
	`admission_expires_at` integer NOT NULL,
	`attempt_id` text,
	`attempted_at` integer,
	`terminal_at` integer,
	`retire_at` integer,
	CONSTRAINT "prepared_chat_starts_expiry" CHECK("prepared_chat_starts"."admission_expires_at" > "prepared_chat_starts"."issued_at"),
	CONSTRAINT "prepared_chat_starts_hash" CHECK(length("prepared_chat_starts"."secret_hash") = 64),
	CONSTRAINT "prepared_chat_starts_plan" CHECK(("prepared_chat_starts"."state" = 'prepared' AND "prepared_chat_starts"."plan" IS NOT NULL AND "prepared_chat_starts"."plan_hash" IS NOT NULL AND "prepared_chat_starts"."retire_at" IS NULL)
          OR ("prepared_chat_starts"."state" <> 'prepared' AND "prepared_chat_starts"."plan" IS NULL AND "prepared_chat_starts"."plan_hash" IS NULL AND "prepared_chat_starts"."retire_at" IS NOT NULL)),
	CONSTRAINT "prepared_chat_starts_attempt" CHECK(("prepared_chat_starts"."attempt_id" IS NULL) = ("prepared_chat_starts"."attempted_at" IS NULL)
           AND ("prepared_chat_starts"."state" NOT IN ('releasing', 'released', 'uncertain') OR "prepared_chat_starts"."attempt_id" IS NOT NULL)
           AND ("prepared_chat_starts"."state" <> 'prepared' OR "prepared_chat_starts"."attempt_id" IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `prepared_chat_starts_lease_id_unique` ON `prepared_chat_starts` (`lease_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `prepared_chat_starts_attempt_id_unique` ON `prepared_chat_starts` (`attempt_id`);--> statement-breakpoint
CREATE INDEX `prepared_chat_starts_retirement` ON `prepared_chat_starts` (`retire_at`);