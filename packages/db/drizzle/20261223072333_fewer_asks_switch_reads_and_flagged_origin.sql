CREATE TABLE `session_switch_reads` (
	`session_id` text PRIMARY KEY NOT NULL,
	`agent_path` text,
	`stop` text NOT NULL,
	`noted_at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `pulse_schedules` ADD `flagged_origin` integer;--> statement-breakpoint
-- HAND-WRITTEN backfill (fewer asks §7.1, Security's ruling). Only where the database holds
-- evidence that a marked turn or an agent wrote or approved the schedule: still parked with its
-- origin marks; its last other-agent writer's turn carried the outsider mark; or an agent approved
-- it explicitly (its own approval key, or a receipt through an agent's tool). A trust-setting
-- receipt can't tell a waiting schedule from a new one, so it stays NULL, as does a person's
-- approval and an approver nobody can tell.
UPDATE `pulse_schedules` SET `flagged_origin` = 1
  WHERE `origin_marks` IS NOT NULL
     OR (json_valid(`cross_agent_writer`)
         AND json_extract(`cross_agent_writer`, '$.marks.outsider') = 1)
     OR `agent_approval_key` IS NOT NULL
     OR `approved_via` = 'agent_tool'
     OR (json_valid(`approved_by`) AND json_extract(`approved_by`, '$.kind') = 'agent');
