CREATE TABLE `run_background_work` (
	`run_id` text NOT NULL,
	`background_work_id` text NOT NULL,
	`work_kind` text NOT NULL,
	`label` text NOT NULL,
	`started_at` integer NOT NULL,
	`subagent_session_id` text,
	`tool_use_id` text,
	`registered_at` text NOT NULL,
	PRIMARY KEY(`run_id`, `background_work_id`)
);
