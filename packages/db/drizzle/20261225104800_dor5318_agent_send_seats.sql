CREATE TABLE `agent_send_seats` (
	`id` text PRIMARY KEY NOT NULL,
	`agent_id` text NOT NULL,
	`caller_kind` text NOT NULL,
	`caller_key` text NOT NULL,
	`conversation_key` text,
	`session_id` text NOT NULL,
	`created_at` text NOT NULL,
	`last_used_at` text NOT NULL,
	CONSTRAINT "agent_send_seats_caller_kind" CHECK("agent_send_seats"."caller_kind" IN ('person', 'program', 'agent', 'peer')),
	CONSTRAINT "agent_send_seats_caller_key" CHECK(length("agent_send_seats"."caller_key") > length("agent_send_seats"."caller_kind") + 1 AND substr("agent_send_seats"."caller_key", 1, length("agent_send_seats"."caller_kind") + 1) = "agent_send_seats"."caller_kind" || ':'),
	CONSTRAINT "agent_send_seats_conversation_key" CHECK("agent_send_seats"."conversation_key" IS NULL OR length("agent_send_seats"."conversation_key") > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_send_seats_one_per_key` ON `agent_send_seats` (`agent_id`,`caller_key`,`conversation_key`) WHERE "agent_send_seats"."conversation_key" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `agent_send_seats_session` ON `agent_send_seats` (`session_id`);--> statement-breakpoint
CREATE TABLE `agent_sends` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`seat_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`caller_key` text NOT NULL,
	`caller_kind` text NOT NULL,
	`conversation_key` text,
	`session_id` text NOT NULL,
	`request_hash` text NOT NULL,
	`content` text NOT NULL,
	`created_at` text NOT NULL,
	CONSTRAINT "agent_sends_caller_kind" CHECK("agent_sends"."caller_kind" IN ('person', 'program', 'agent', 'peer')),
	CONSTRAINT "agent_sends_request_hash" CHECK(length("agent_sends"."request_hash") = 64 AND "agent_sends"."request_hash" NOT GLOB '*[^0-9a-f]*'),
	CONSTRAINT "agent_sends_content" CHECK(length("agent_sends"."content") > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_sends_run` ON `agent_sends` (`run_id`);--> statement-breakpoint
CREATE INDEX `agent_sends_seat` ON `agent_sends` (`seat_id`);