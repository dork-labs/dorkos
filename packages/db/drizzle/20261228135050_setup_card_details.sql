-- A setup card's detail is short-lived. The saved rows stay, with a short line in its place.
-- A card still waiting is ended first, so the next launch asks again with the card as it reads now
-- (its waiter died with the restart this runs in, so no answer to it could be used).
UPDATE `approvals` SET `expires_at` = `created_at`
WHERE `state` = 'pending' AND `consumed_at` IS NULL AND `detail` IS NOT NULL
  AND `capability_id` IN (
    'runtime.apply_repo_hooks',
    'runtime.apply_repo_local_settings',
    'runtime.apply_repo_mcp',
    'runtime.apply_repo_tools',
    'runtime.apply_folder_config'
  );
--> statement-breakpoint
UPDATE `approvals` SET `detail` = 'Details removed.'
WHERE `detail` IS NOT NULL
  AND `capability_id` IN (
    'runtime.apply_repo_hooks',
    'runtime.apply_repo_local_settings',
    'runtime.apply_repo_mcp',
    'runtime.apply_repo_tools',
    'runtime.apply_folder_config'
  );
