CREATE TABLE `opencode_command_inputs` (
	`session_id` text NOT NULL,
	`oc_session_id` text NOT NULL,
	`oc_message_id` text NOT NULL,
	`directory_digest` text NOT NULL,
	`reference` text NOT NULL,
	`name` text NOT NULL,
	`content` text NOT NULL,
	`attachments_json` text,
	PRIMARY KEY(`oc_session_id`, `oc_message_id`)
);
