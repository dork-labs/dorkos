/**
 * How the DorkOS account's capabilities, the owner's first-run welcome, spending writes and
 * Claude sign-ins class what they return,
 * for `DORKOS_TOOL_READS` (`../dorkos-tool-reads.ts`, which spreads this table in). Split out of
 * that file so it stays under the line limit.
 *
 * @module services/core/capabilities/declarations/account-reads
 */
import type { DorkosToolRead } from '../dorkos-tool-reads.js';

/** The account's reads and held writes, and DorkBot's welcome (DOR-4978), each with what it returns. */
export const ACCOUNT_READS: Readonly<Record<string, DorkosToolRead>> = {
  // The DorkOS account's reads (DOR-4978): what DorkOS's own service keeps for this account.
  'cloud.link_summary': 'local',
  'cloud.plan': 'local',
  'cloud.usage': 'local',
  'cloud.nudge': 'local',
  'cloud.offers': 'local',
  'cloud.check_community_name': 'local',
  'cloud.list_orgs': 'local',
  'cloud.list_org_seats': 'local',
  'cloud.list_org_members': 'local',
  'cloud.get_credits': 'local',
  'cloud.list_hosted_communities': 'local',
  'cloud.check_move_room': 'local',
  'cloud.get_move': 'local',
  'cloud.get_account_link': 'local',
  // Its held writes (DOR-4978): the account's own answers, or the service's refusal.
  'cloud.start_link_flow': 'local',
  'cloud.assign_seat': 'local',
  'cloud.open_billing_page': 'local',
  'cloud.request_account_export': 'local',
  'cloud.request_account_deletion': 'local',
  'cloud.start_community': 'local',
  'cloud.take_community_claim_link': 'local',
  'cloud.keep_community': 'local',
  'cloud.restore_community': 'local',
  // Its owner writes that take no hold (DOR-4978): the account's own answers, or a refusal.
  'cloud.cancel_link_flow': 'local',
  'cloud.check_account_link': 'local',
  'cloud.release_seat': 'local',
  'cloud.set_default_credits': 'local',
  'cloud.undo_filled_credits': 'local',
  'cloud.dismiss_credits_notice': 'local',
  'cloud.cancel_move': 'local',
  'cloud.unlink_account': 'local',
  // The web addresses an official space's sign-in page may live at (DOR-4978).
  'cloud.get_community_sign_in_hosts': 'local',
  // DorkBot's first-run welcome (DOR-4978): the #team entry this server posted.
  'onboarding.post_welcome': 'local',
  // The first run's pick: this server's own settings, and sentences written here.
  'onboarding.apply_first_run': 'local',
  // The owner's spend limit and an app's price (DOR-4978): the spending summary DorkOS keeps.
  'connectors.set_spending_limit': 'local',
  'connectors.set_spending_price': 'local',
  // The person's Claude sign-in list (DOR-4978): account labels, folder names, masked emails.
  'runtimes.claude_signins': 'local',
  'runtimes.add_never_use_organization': 'local',
  'runtimes.remove_never_use_organization': 'local',
  'runtimes.add_never_use_folder': 'local',
  'runtimes.remove_never_use_folder': 'local',
  'runtimes.confirm_signin': 'local',
  // Which Claude accounts work in which projects (DOR-4978): account names and project folders.
  'runtimes.set_project_accounts': 'local',
  'runtimes.set_account_only_projects': 'local',
  'runtimes.set_account_no_auto_move': 'local',
  'runtimes.set_account_agents_may_pick': 'local',
  // Runtime setup and the page a sign-in ends on (DOR-4978): model names, sizes and limits, a
  // masked identity, usage readings, and the record this server wrote about a sign-in.
  'runtimes.list_doe_credits_models': 'local',
  'runtimes.find_ollama': 'local',
  'runtimes.list_ollama_models': 'local',
  'runtimes.start_login': 'local',
  'runtimes.set_doe_inference': 'local',
  // Saving and trying a runtime's key: this server's own words, never the key.
  'runtimes.save_doe_key': 'local',
  'runtimes.save_key': 'local',
  'runtimes.save_openrouter_key': 'local',
  'runtimes.save_provider_key': 'local',
  'runtimes.check_key': 'local',
  'runtimes.check_provider_key': 'local',
  'runtimes.check_account_usage': 'local',
  'runtimes.dismiss_found_folder': 'local',
  'sign-in-landings.get': 'local',
  'sign-in-landings.retry': 'local',
};
