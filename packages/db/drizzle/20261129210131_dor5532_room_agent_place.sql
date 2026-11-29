ALTER TABLE `turn_runs` ADD `agent_place` integer;--> statement-breakpoint
CREATE INDEX `turn_runs_agent_place_idx` ON `turn_runs` (`agent_place`) WHERE "agent_place" IS NOT NULL;