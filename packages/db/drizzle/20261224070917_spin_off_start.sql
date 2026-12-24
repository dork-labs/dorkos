ALTER TABLE `session_metadata` ADD `spin_off_start` text;--> statement-breakpoint
-- HAND-WRITTEN below this line (spec `fewer-asks` item 12).
--
-- Every agent-launched chat that exists before this column is recorded as
-- `legacy`: it started before a person could clear a launch, so it reads as
-- it always has. Only an agent's launch with no value written is read as one
-- a person may have cleared.
UPDATE `session_metadata` SET `spin_off_start` = 'legacy' WHERE `launch_origin` = 'agent-launch';
