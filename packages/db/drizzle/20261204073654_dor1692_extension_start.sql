CREATE TABLE `extension_start_receipts` (
	`session_id` text NOT NULL,
	`generation` text NOT NULL,
	`space_id` text NOT NULL,
	`computer_id` text NOT NULL,
	`extension_id` text NOT NULL,
	`run_id` text NOT NULL,
	`attempt` integer NOT NULL,
	`state` text NOT NULL,
	`first_send` text,
	`stop_receipt` text,
	PRIMARY KEY(`session_id`, `generation`),
	CONSTRAINT "extension_start_receipts_state" CHECK("extension_start_receipts"."state" IN ('offered', 'revoked', 'consumed')),
	CONSTRAINT "extension_start_receipts_send" CHECK("extension_start_receipts"."first_send" IS NULL OR ("extension_start_receipts"."state" = 'consumed' AND "extension_start_receipts"."first_send" IN ('ready', 'attempted', 'withdrawn'))),
	CONSTRAINT "extension_start_receipts_stop" CHECK("extension_start_receipts"."stop_receipt" IS NULL OR ("extension_start_receipts"."state" = 'consumed' AND json_valid("extension_start_receipts"."stop_receipt"))),
	CONSTRAINT "extension_start_receipts_attempt" CHECK(typeof("extension_start_receipts"."attempt") = 'integer' AND "extension_start_receipts"."attempt" > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `extension_start_receipts_live_chat` ON `extension_start_receipts` (`session_id`) WHERE "extension_start_receipts"."state" IN ('offered', 'consumed');--> statement-breakpoint
CREATE TABLE `extension_start_intents` (
	`run_id` text PRIMARY KEY NOT NULL,
	`attempt` integer NOT NULL,
	`generation` text NOT NULL,
	`space_id` text NOT NULL,
	`computer_id` text NOT NULL,
	`session_id` text NOT NULL,
	`extension_id` text NOT NULL,
	`retirement_reason` text,
	`retirement_by` text,
	`pending_stop_at` text,
	`state` text NOT NULL,
	CONSTRAINT "extension_start_intents_attempt" CHECK("extension_start_intents"."attempt" = 1),
	CONSTRAINT "extension_start_intents_state" CHECK("extension_start_intents"."state" IN ('reserved', 'offered', 'retiring', 'revoked', 'consumed', 'withdrawn'))
);
--> statement-breakpoint
CREATE INDEX `extension_start_intents_by_state` ON `extension_start_intents` (`space_id`,`state`,`run_id`);--> statement-breakpoint
CREATE INDEX `extension_start_intents_pending_stop` ON `extension_start_intents` (`space_id`,`run_id`) WHERE "extension_start_intents"."pending_stop_at" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `extension_start_intents_live_chat` ON `extension_start_intents` (`space_id`,`session_id`) WHERE "extension_start_intents"."state" <> 'revoked';