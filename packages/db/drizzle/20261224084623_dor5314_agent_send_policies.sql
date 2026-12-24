CREATE TABLE `agent_send_policies` (
	`agent_id` text PRIMARY KEY NOT NULL,
	`policy_json` text NOT NULL,
	`set_by` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT "agent_send_policies_policy_json" CHECK(json_valid("agent_send_policies"."policy_json"))
);
