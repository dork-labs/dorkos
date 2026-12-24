CREATE TABLE `chat_computer_bindings` (
	`session_id` text PRIMARY KEY NOT NULL,
	`host_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`runtime_type` text NOT NULL,
	`settings_json` text,
	`title` text,
	`bound_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `chat_computer_bindings_host_idx` ON `chat_computer_bindings` (`host_id`);--> statement-breakpoint
CREATE TABLE `remote_chat_queue` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`position` integer NOT NULL,
	`content` text NOT NULL,
	`client_message_id` text,
	`state` text DEFAULT 'queued' NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT "remote_chat_queue_state" CHECK("remote_chat_queue"."state" in ('queued', 'in_turn', 'restored'))
);
--> statement-breakpoint
CREATE INDEX `remote_chat_queue_session_idx` ON `remote_chat_queue` (`session_id`,`position`);--> statement-breakpoint
ALTER TABLE `turn_runs` ADD `rules_version` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_turn_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`chat_seq` integer NOT NULL,
	`start_key` text,
	`chain_id` text NOT NULL,
	`asked_by_ref` text,
	`agent_id` text,
	`folder_agent_id` text,
	`origin_json` text,
	`marks` text,
	`opened_by` text NOT NULL,
	`status` text NOT NULL,
	`wait_reason` text,
	`attempt` integer DEFAULT 1 NOT NULL,
	`attempt_reason` text DEFAULT 'initial' NOT NULL,
	`continues_run_id` text,
	`queue_message_id` text,
	`source_ref` text,
	`agent_place` integer,
	`runtime` text,
	`runtime_turn_ref` integer,
	`account_ref` text,
	`seat_room_id` text,
	`seat_author_id` text,
	`frozen_level` text,
	`frozen_marks` text,
	`frozen_at` text,
	`background_calls` integer DEFAULT 0 NOT NULL,
	`background_elapsed_ms` integer DEFAULT 0 NOT NULL,
	`rules_version` integer DEFAULT 0 NOT NULL,
	`playbook_id` text,
	`owner_epoch` text,
	`lease_until` integer,
	`not_after` integer,
	`waiting_on_person` integer DEFAULT false NOT NULL,
	`ending` text,
	`ending_detail` text,
	`lost_background_json` text,
	`warnings_json` text,
	`recovery_decided_at` text,
	`created_at` text NOT NULL,
	`started_at` text,
	`delivered_at` text,
	`ended_at` text,
	`settled_at` text,
	CONSTRAINT "turn_runs_status" CHECK("__new_turn_runs"."status" IN ('queued', 'starting', 'started', 'running', 'ended', 'settled', 'cancelled', 'superseded')),
	CONSTRAINT "turn_runs_opened_by" CHECK("__new_turn_runs"."opened_by" IN ('caller', 'runtime', 'recovery')),
	CONSTRAINT "turn_runs_wait_reason" CHECK("__new_turn_runs"."wait_reason" IS NULL OR "__new_turn_runs"."wait_reason" IN ('chat_busy', 'agent_busy', 'machine_full', 'paused', 'held_after_restart', 'source_deferred', 'account_out', 'computer_not_ready', 'computer_away', 'computer_busy', 'moving', 'bound_elsewhere')),
	CONSTRAINT "turn_runs_attempt_reason" CHECK("__new_turn_runs"."attempt_reason" IN ('initial', 'restart')),
	CONSTRAINT "turn_runs_ending" CHECK("__new_turn_runs"."ending" IS NULL OR "__new_turn_runs"."ending" IN ('completed', 'failed', 'stopped', 'limited', 'refused', 'shutdown', 'process_died', 'lost_contact')),
	CONSTRAINT "turn_runs_attempt" CHECK("__new_turn_runs"."attempt" >= 1)
);
--> statement-breakpoint
INSERT INTO `__new_turn_runs`("id", "session_id", "chat_seq", "start_key", "chain_id", "asked_by_ref", "agent_id", "folder_agent_id", "origin_json", "marks", "opened_by", "status", "wait_reason", "attempt", "attempt_reason", "continues_run_id", "queue_message_id", "source_ref", "agent_place", "runtime", "runtime_turn_ref", "account_ref", "seat_room_id", "seat_author_id", "frozen_level", "frozen_marks", "frozen_at", "background_calls", "background_elapsed_ms", "rules_version", "playbook_id", "owner_epoch", "lease_until", "not_after", "waiting_on_person", "ending", "ending_detail", "lost_background_json", "warnings_json", "recovery_decided_at", "created_at", "started_at", "delivered_at", "ended_at", "settled_at") SELECT "id", "session_id", "chat_seq", "start_key", "chain_id", "asked_by_ref", "agent_id", "folder_agent_id", "origin_json", "marks", "opened_by", "status", "wait_reason", "attempt", "attempt_reason", "continues_run_id", "queue_message_id", "source_ref", "agent_place", "runtime", "runtime_turn_ref", "account_ref", "seat_room_id", "seat_author_id", "frozen_level", "frozen_marks", "frozen_at", "background_calls", "background_elapsed_ms", "rules_version", "playbook_id", "owner_epoch", "lease_until", "not_after", "waiting_on_person", "ending", "ending_detail", "lost_background_json", "warnings_json", "recovery_decided_at", "created_at", "started_at", "delivered_at", "ended_at", "settled_at" FROM `turn_runs`;--> statement-breakpoint
DROP TABLE `turn_runs`;--> statement-breakpoint
ALTER TABLE `__new_turn_runs` RENAME TO `turn_runs`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `turn_runs_chat_seq_unique` ON `turn_runs` (`session_id`,`chat_seq`);--> statement-breakpoint
CREATE UNIQUE INDEX `turn_runs_start_key_unique` ON `turn_runs` (`start_key`) WHERE "start_key" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `turn_runs_continues_unique` ON `turn_runs` (`continues_run_id`) WHERE "continues_run_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `turn_runs_one_live_per_chat` ON `turn_runs` (`session_id`) WHERE "status" IN ('starting', 'started', 'running');--> statement-breakpoint
CREATE INDEX `turn_runs_queue_message_idx` ON `turn_runs` (`queue_message_id`) WHERE "queue_message_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `turn_runs_lease_idx` ON `turn_runs` (`status`,`lease_until`);--> statement-breakpoint
CREATE INDEX `turn_runs_agent_place_idx` ON `turn_runs` (`agent_place`) WHERE "agent_place" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `turn_runs_recovery_idx` ON `turn_runs` (`ending`,`recovery_decided_at`);