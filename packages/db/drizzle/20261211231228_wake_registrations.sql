CREATE TABLE `wake_fires` (
	`id` text PRIMARY KEY NOT NULL,
	`registration_id` text NOT NULL,
	`event_id` text NOT NULL,
	`content` text NOT NULL,
	`fence_nonce` text NOT NULL,
	`run_id` text,
	`outcome` text,
	`fired_at` text NOT NULL,
	CONSTRAINT "wake_fires_outcome" CHECK("wake_fires"."outcome" IS NULL OR "wake_fires"."outcome" IN ('dropped', 'expired')),
	CONSTRAINT "wake_fires_run_or_outcome" CHECK("wake_fires"."run_id" IS NULL OR "wake_fires"."outcome" IS NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `wake_fires_event_unique` ON `wake_fires` (`registration_id`,`event_id`);--> statement-breakpoint
CREATE TABLE `wake_registrations` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`extension_id` text NOT NULL,
	`label` text NOT NULL,
	`watches_ref` text,
	`not_after` integer NOT NULL,
	`once` integer DEFAULT false NOT NULL,
	`asked_by_agent_id` text,
	`asked_by_run_id` text,
	`asked_by_background_work_id` text,
	`asked_by` text NOT NULL,
	`state` text DEFAULT 'active' NOT NULL,
	`ended_by` text,
	`fire_count` integer DEFAULT 0 NOT NULL,
	`last_fired_at` integer,
	`created_at` text NOT NULL,
	`ended_at` text,
	CONSTRAINT "wake_registrations_state" CHECK("wake_registrations"."state" IN ('active', 'fired', 'expired', 'cancelled', 'ended')),
	CONSTRAINT "wake_registrations_ended_by" CHECK("wake_registrations"."ended_by" IS NULL OR "wake_registrations"."ended_by" IN ('fire', 'deadline', 'agent', 'person', 'app', 'app_removed', 'chat_gone')),
	CONSTRAINT "wake_registrations_asked_by" CHECK("wake_registrations"."asked_by" IN ('tool_call')),
	CONSTRAINT "wake_registrations_end" CHECK(("wake_registrations"."state" = 'active' AND "wake_registrations"."ended_by" IS NULL AND "wake_registrations"."ended_at" IS NULL) OR ("wake_registrations"."state" <> 'active' AND "wake_registrations"."ended_at" IS NOT NULL AND (("wake_registrations"."state" = 'fired' AND "wake_registrations"."ended_by" IN ('fire')) OR ("wake_registrations"."state" = 'expired' AND "wake_registrations"."ended_by" IN ('deadline')) OR ("wake_registrations"."state" = 'cancelled' AND "wake_registrations"."ended_by" IN ('agent', 'person', 'app')) OR ("wake_registrations"."state" = 'ended' AND "wake_registrations"."ended_by" IN ('app_removed', 'chat_gone'))))),
	CONSTRAINT "wake_registrations_fire_count" CHECK("wake_registrations"."fire_count" >= 0)
);
--> statement-breakpoint
CREATE INDEX `wake_registrations_chat_idx` ON `wake_registrations` (`session_id`,`state`);--> statement-breakpoint
CREATE INDEX `wake_registrations_extension_idx` ON `wake_registrations` (`extension_id`,`state`);--> statement-breakpoint
CREATE INDEX `wake_registrations_deadline_idx` ON `wake_registrations` (`state`,`not_after`);