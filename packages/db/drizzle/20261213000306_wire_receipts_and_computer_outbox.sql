CREATE TABLE `wire_receipts` (
	`host_id` text NOT NULL,
	`boot_id` text NOT NULL,
	`call_id` text NOT NULL,
	`op` text NOT NULL,
	`run_id` text,
	`state` text NOT NULL,
	`outcome` text,
	`outcome_json` text,
	`created_at` integer NOT NULL,
	`settles_after` integer,
	PRIMARY KEY(`host_id`, `boot_id`, `call_id`),
	CONSTRAINT "wire_receipts_op" CHECK("wire_receipts"."op" IN ('run.fact', 'records.put', 'asks.raise', 'tools.call')),
	CONSTRAINT "wire_receipts_state" CHECK("wire_receipts"."state" IN ('running', 'done')),
	CONSTRAINT "wire_receipts_outcome" CHECK(("wire_receipts"."state" = 'running' AND "wire_receipts"."outcome" IS NULL) OR ("wire_receipts"."state" = 'done' AND "wire_receipts"."outcome" IN ('applied', 'dropped', 'answered')))
);
--> statement-breakpoint
CREATE INDEX `wire_receipts_run_idx` ON `wire_receipts` (`run_id`);--> statement-breakpoint
CREATE TABLE `computer_outbox` (
	`id` text PRIMARY KEY NOT NULL,
	`boot_id` text NOT NULL,
	`run_id` text,
	`kind` text NOT NULL,
	`body` text NOT NULL,
	`bytes` integer NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT "computer_outbox_kind" CHECK("computer_outbox"."kind" IN ('fact', 'record'))
);
--> statement-breakpoint
CREATE INDEX `computer_outbox_run_idx` ON `computer_outbox` (`run_id`,`id`);