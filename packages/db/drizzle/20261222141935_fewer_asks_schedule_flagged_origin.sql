ALTER TABLE `pulse_schedules` ADD `flagged_origin` integer;--> statement-breakpoint
-- HAND-WRITTEN backfill (fewer asks §7.1, Security's ruling). Only where the database holds
-- evidence that a marked turn or an agent wrote or approved the schedule: still parked with its
-- origin marks; its last other-agent writer's turn carried the outsider mark; or an agent approved
-- it (its own approval key, or a receipt through an agent's tool or trust setting). Everything
-- else, including a person's approval and an approver nobody can tell, stays NULL.
UPDATE `pulse_schedules` SET `flagged_origin` = 1
  WHERE `origin_marks` IS NOT NULL
     OR (json_valid(`cross_agent_writer`)
         AND json_extract(`cross_agent_writer`, '$.marks.outsider') = 1)
     OR `agent_approval_key` IS NOT NULL
     OR `approved_via` IN ('agent_tool', 'trusted_agent')
     OR (json_valid(`approved_by`) AND json_extract(`approved_by`, '$.kind') = 'agent');
