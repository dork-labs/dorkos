ALTER TABLE `todos` ADD `folder` text;--> statement-breakpoint
ALTER TABLE `todos` ADD `brief` text;--> statement-breakpoint
-- HAND-WRITTEN data move (DOR-5704, ADR 261214-165920): every waiting or running work-queue item
-- becomes an open to-do of its agent, before the item tables go. Fails closed (Security, Dec 14):
-- an item keeps who gave it and the bounds and marks it was given with; one whose author or level
-- cannot be read (missing, malformed, unknown words) becomes a marked to-do at the stranger's bound
-- ('runtime-default'), never more. A person's item keeps 'person' authority: that is not a missing
-- level, so do not give those rows one. Ended items are not moved: their history stays in the audit
-- rows. An item's account choice is dropped.
--
-- The items that will wait for a turn: queued, and not one an agent gave itself (that becomes its
-- own to-do, which never starts a turn).
CREATE TEMP TABLE `__waiting_items` AS
SELECT i.`id`, i.`agent_id`
FROM `agent_work_items` i
LEFT JOIN `work_queue_item_authority` a ON a.`item_id` = i.`id`
WHERE i.`state` = 'queued'
  AND NOT (i.`added_by` = 'agent' AND a.`author_agent_id` IS NOT NULL AND a.`author_agent_id` = i.`agent_id`);--> statement-breakpoint
-- 1. An old "off" carries over only where items will wait; every other agent is on.
UPDATE `agent_work_queues` SET `enabled` = 1
WHERE `enabled` = 0 AND `agent_id` NOT IN (SELECT `agent_id` FROM `__waiting_items`);--> statement-breakpoint
-- 2. A person's install-wide stop held these items. It now holds every to-do, so it starts cleared
-- (ADR), and what it held stays held: each agent with waiting items is turned off instead.
INSERT INTO `agent_work_queues` (`agent_id`, `enabled`, `target`, `daily_start_cap`, `daily_cap_ceiling`, `updated_at`)
SELECT DISTINCT w.`agent_id`, 0, 1, 20, 20, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM `__waiting_items` w
WHERE EXISTS (SELECT 1 FROM `work_queue_control` WHERE `stopped` = 1)
ON CONFLICT (`agent_id`) DO UPDATE SET `enabled` = 0, `updated_at` = excluded.`updated_at`;--> statement-breakpoint
UPDATE `work_queue_control` SET `stopped` = 0;--> statement-breakpoint
-- 3. The items, as to-dos, in queue order: rank keys from two letters b..z, so every one sorts
-- ahead of the agent's unranked to-dos and the first waits on top. An agent's item counts one hop
-- in Security's loop guard, with its author in the chain, as a to-do one agent gives another does.
INSERT INTO `todos` (
  `id`, `agent_id`, `what`, `state`, `created_at`, `assigned_by_kind`, `assigned_by`, `authority`,
  `authority_marks`, `chain_depth`, `chain_agents`, `title_from_source`, `brief`, `folder`, `rank`
)
SELECT
  'wq-' || `id`, `agent_id`, `title`, 'open', `created_at`, `kind`, `assigner`, `authority`, `marks`,
  CASE `kind` WHEN 'agent' THEN 1 ELSE 0 END,
  CASE `kind` WHEN 'agent' THEN json_array(`assigner`) ELSE '[]' END,
  0, `prompt`, `cwd`,
  substr('bcdefghijklmnopqrstuvwxyz', `n` / 25 + 1, 1) || substr('bcdefghijklmnopqrstuvwxyz', `n` % 25 + 1, 1)
FROM (
  SELECT
    i.`id`, i.`agent_id`, i.`title`, i.`prompt`, i.`cwd`, i.`created_at`,
    ROW_NUMBER() OVER (PARTITION BY i.`agent_id` ORDER BY i.`position`, i.`created_at`) - 1 AS `n`,
    CASE
      WHEN i.`added_by` = 'person' THEN 'person'
      WHEN a.`author_agent_id` IS NOT NULL THEN 'agent'
      ELSE 'outsider'
    END AS `kind`,
    CASE
      WHEN i.`added_by` = 'person' THEN 'owner'
      WHEN a.`author_agent_id` IS NOT NULL THEN a.`author_agent_id`
      ELSE 'work-queue-item'
    END AS `assigner`,
    CASE
      WHEN i.`added_by` = 'person' THEN 'person'
      WHEN coalesce(a.`readable`, 0) = 0 THEN 'runtime-default'
      ELSE json_object(
        'asks', CASE min(a.`req_asks`, coalesce(a.`first_asks`, 9))
          WHEN 0 THEN 'always' WHEN 1 THEN 'when-risky' ELSE 'never' END,
        'reach', CASE min(a.`req_reach`, coalesce(a.`first_reach`, 9))
          WHEN 0 THEN 'read' WHEN 1 THEN 'edit' WHEN 2 THEN 'workspace' ELSE 'everything' END
      )
    END AS `authority`,
    CASE
      WHEN i.`added_by` = 'person' THEN '{}'
      WHEN coalesce(a.`readable`, 0) = 0 THEN '{"outsider":true}'
      -- Marks from the first run that the request did not carry: fail closed, as an outsider.
      WHEN coalesce(json_extract(a.`req`, '$.outsider'), 0)
        OR coalesce(json_extract(a.`first`, '$.outsider'), 0)
        OR (json_type(a.`first`, '$.teammate') = 'array'
          AND json_extract(a.`first`, '$.teammate') IS NOT json_extract(a.`req`, '$.teammate'))
        THEN CASE WHEN json_type(a.`req`, '$.teammate') = 'array'
          THEN json_object('outsider', json('true'), 'teammate', json_extract(a.`req`, '$.teammate'))
          ELSE '{"outsider":true}' END
      WHEN json_type(a.`req`, '$.teammate') = 'array'
        THEN json_object('teammate', json_extract(a.`req`, '$.teammate'))
      ELSE '{}'
    END AS `marks`
  FROM `agent_work_items` i
  LEFT JOIN (
    SELECT
      `item_id`, `author_agent_id`, `req`, `first`,
      CASE json_extract(`req`, '$.asks')
        WHEN 'always' THEN 0 WHEN 'when-risky' THEN 1 WHEN 'never' THEN 2 END AS `req_asks`,
      CASE json_extract(`req`, '$.reach')
        WHEN 'read' THEN 0 WHEN 'edit' THEN 1 WHEN 'workspace' THEN 2 WHEN 'everything' THEN 3 END AS `req_reach`,
      CASE json_extract(`first`, '$.asks')
        WHEN 'always' THEN 0 WHEN 'when-risky' THEN 1 WHEN 'never' THEN 2 END AS `first_asks`,
      CASE json_extract(`first`, '$.reach')
        WHEN 'read' THEN 0 WHEN 'edit' THEN 1 WHEN 'workspace' THEN 2 WHEN 'everything' THEN 3 END AS `first_reach`,
      -- Readable: a known author and level, and a first-run level that is absent or itself known.
      (
        `author_agent_id` IS NOT NULL
        AND json_extract(`req`, '$.asks') IN ('always', 'when-risky', 'never')
        AND json_extract(`req`, '$.reach') IN ('read', 'edit', 'workspace', 'everything')
        AND (
          `first_run_level` IS NULL
          OR (
            json_extract(`first`, '$.asks') IN ('always', 'when-risky', 'never')
            AND json_extract(`first`, '$.reach') IN ('read', 'edit', 'workspace', 'everything')
          )
        )
      ) AS `readable`
    FROM (
      -- Malformed JSON reads as NULL here, never as an error: json_extract on it would throw.
      SELECT
        `item_id`, `author_agent_id`, `first_run_level`,
        CASE WHEN json_valid(`requested_level`) THEN `requested_level` END AS `req`,
        CASE WHEN json_valid(`first_run_level`) THEN `first_run_level` END AS `first`
      FROM `work_queue_item_authority`
    )
  ) a ON a.`item_id` = i.`id`
  WHERE i.`state` IN ('queued', 'starting', 'running')
);--> statement-breakpoint
-- 4. Each waiting item waits for a free slot in the to-do ledger, charged as the runner charges:
-- an agent to itself, an unreadable author to an outsider, the person to nobody.
INSERT INTO `todo_turns` (`id`, `todo_id`, `agent_id`, `charged_to`, `status`, `reason`, `day`, `session_id`, `created_at`, `started_at`)
SELECT
  'wq-turn-' || t.`id`, t.`id`, t.`agent_id`,
  CASE t.`assigned_by_kind`
    WHEN 'person' THEN NULL
    WHEN 'agent' THEN t.`assigned_by`
    ELSE 'outsider:' || t.`assigned_by`
  END,
  'retry', 'waiting for a free slot', strftime('%Y-%m-%d', 'now'), NULL,
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), NULL
FROM `todos` t
JOIN `__waiting_items` w ON 'wq-' || w.`id` = t.`id`;--> statement-breakpoint
-- 5. An item already running keeps its chat as a started turn, so it is never started twice. One
-- caught mid-start may or may not have started: it stays an open to-do with no turn, for a person
-- to run again, rather than risk a second start.
INSERT INTO `todo_turns` (`id`, `todo_id`, `agent_id`, `charged_to`, `status`, `reason`, `day`, `session_id`, `created_at`, `started_at`)
SELECT
  'wq-turn-' || t.`id`, t.`id`, t.`agent_id`,
  CASE t.`assigned_by_kind`
    WHEN 'person' THEN NULL
    WHEN 'agent' THEN t.`assigned_by`
    ELSE 'outsider:' || t.`assigned_by`
  END,
  'started', NULL, substr(coalesce(i.`started_at`, i.`created_at`), 1, 10), i.`session_id`,
  coalesce(i.`started_at`, i.`created_at`), coalesce(i.`started_at`, i.`created_at`)
FROM `todos` t
JOIN `agent_work_items` i ON 'wq-' || i.`id` = t.`id`
WHERE i.`state` = 'running';--> statement-breakpoint
DROP TABLE `__waiting_items`;--> statement-breakpoint
DROP TABLE `work_queue_item_authority`;--> statement-breakpoint
DROP TABLE `agent_work_items`;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_agent_work_queues` (
	`agent_id` text PRIMARY KEY NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`target` integer DEFAULT 1 NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_agent_work_queues`("agent_id", "enabled", "target", "updated_at") SELECT "agent_id", "enabled", "target", "updated_at" FROM `agent_work_queues`;--> statement-breakpoint
DROP TABLE `agent_work_queues`;--> statement-breakpoint
ALTER TABLE `__new_agent_work_queues` RENAME TO `agent_work_queues`;--> statement-breakpoint
PRAGMA foreign_keys=ON;
