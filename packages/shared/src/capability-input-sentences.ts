/**
 * The sentences a capability's own bad-input refusal may say. `capabilities.ts` re-exports them,
 * through `capability-caller-bars.ts`.
 *
 * @module capability-input-sentences
 */

/**
 * The sentences a capability's own bad-input refusal may say (`HttpSurface.inputRefusal`), one
 * per route that had its own: a closed list, so a new one is an edit here.
 */
export const INPUT_REFUSAL_SENTENCES = [
  // The spending routes (`connectors.set_spending_limit`, `connectors.set_spending_price`).
  'Enter an amount, like 40.',
  'Enter an amount, like 0.30.',
  'No such app.',
  // Turning an MCP server every agent gets on or off (`mcp.set_global_server_access`).
  'Send enabled or excludedAgents.',
  // The agent computer's desktop actions (`computers.send_input`).
  'That isn’t a desktop action.',
  // Returning control of the agent computer (`computers.return_control`, DOR-4978).
  'Send the control lease to return.',
  // Removing a group of Relay's dead letters (`relay.remove_dead_letters`).
  'Send both `source` and `reason`.',
  // The person's Claude sign-in list (`runtimes.*_signin*`, DOR-4978).
  'Enter an organization ID and a label.',
  'Choose an organization from this list.',
  'Choose an account from this computer.',
  'Choose a folder from this list.',
  'Choose a sign-in from this list.',
  // Choosing a remote access mode (`remote-access.select_mode`), with the failure's `issues`.
  'Choose off, byo or managed.',
  // A connection's notifications (`connectors.*_event_*`, DOR-4978), never with `issues`.
  'Check the notification settings and try again.',
  // Trusting a code source, or no longer (`extensions.trust_source`, `extensions.stop_trusting_source`).
  'Send the source to trust, like owner/repo.',
  'Send the source to stop trusting, like owner/repo.',
  // Which Claude accounts work in which projects (`runtimes.set_project_accounts` and siblings).
  'Send the project folder as `project` and the account ids as `allow` (or null).',
  'Send the project folders as `projects` (or null for any project).',
  'Send `noAutoMove` as true or false.',
  'Send `agentsMayPick` as true or false.',
  // Keeping DorkOS credits out of a chat's project (`runtimes.keep_credits_out_of_project`).
  'Send the chat as `sessionId`.',
  // The Agent browser's human controls (`local-browser.*`, DOR-4978).
  'Check your browser choice and try again.',
  // Saving settings with a body that is not an object (`config.update`, DOR-4978).
  'Request body must be a JSON object',
  // One mini app's own reads and its server start (`extension-store-capabilities.ts`, DOR-4978).
  'Use an extension id in lowercase, like my-extension.',
  'Use a valid extension ID.',
  'Send ?project=<folder>.',
  // A mini app's video link (`extensions.create_media_ticket`).
  'Use a path inside this app.',
  // Answering what a mini app asks (`extensions.answer_decision` and siblings), with `issues`.
  'Send an action, and keep notes under 2000 characters.',
  'Send { accept: true | false }.',
  // The rooms a mini app may use (`extensions.get_room_access`, `extensions.set_room_access`).
  'Use a valid mini app ID.',
  'Pick at most 50 rooms.',
  // Starting work in a new chat for a mini app (`extensions.start_work`).
  'Keep the prompt, title and reason within their length limits.',
  // Confirming a chat connection's settings (`relay.confirm_connection_settings`).
  'Say which settings you confirmed.',
  // What the web may do here (`session-relay.set_level`, DOR-4978), with the failure's `issues`.
  'Choose chat or full.',
  // The network access switch (`lan-access.set`, DOR-4978), with the failure's `issues`.
  'Send { "enabled": true } or { "enabled": false }.',
  // Reading a message's delivery status (`relay.get_delivery_status`, DOR-4978).
  'That isn’t a message id.',
  // Finishing one of a document's file saves (`canvas.recover_doc_file_save`, DOR-4978).
  'That save recovery request isn’t valid.',
  // Allowing one of a document's routes (`canvas.allow_doc_route`, DOR-4978).
  'The route request is not valid.',
  // A chat's own canvas, and cancelling a chat's handoff (`sessions.*_canvas*`,
  // `sessions.cancel_continue`, DOR-4978).
  'That chat id isn’t valid.',
  'Say which document, by its id.',
  // The runtime setup screens (`runtime-doors/runtime-setup/`), with the failure's `issues`.
  'Choose a model protocol.',
  'Check the model, endpoint, and token limits.',
  'Choose an account from Runtimes.',
  'Send the folder to hide as `path`.',
  // A person's yes to a mini app's code (`extensions.approve_run`, `extensions.approve_set`).
  'Send the path and version of the extension you were shown.',
  'Send the plugin and the extensions you were shown.',
  // A mini app's settings for one project (`extensions.set_project_settings`).
  'Send { project, value }.',
  // Saving a folder to start chats in (`sessions.save_location`).
  'Choose a valid chat folder.',
  // A runtime's key (`runtimes.save_key`, `runtimes.check_key` and siblings), never with the key.
  'An API key is required.',
  'An OpenRouter key is required.',
  'Send the service name and its API key.',
  'Enter an API key and model settings.',
  'An API key must be a string.',
  'Name the service the key is for.',
  // A key DorkOS reaches apps with (`PUT /api/connectors/providers/:provider/credential`).
  'DorkOS doesn’t use a key of this kind. Nothing was saved.',
  // What runs on DorkOS credits by default (`PUT /api/cloud/credits/default`).
  'Name a runtime and whether to use credits.',
  // Linking this computer to a hub (`session-relay.link_hub`).
  'That isn’t a link code. Copy it again from your hub.',
  // The owner's side of a space (`spaces.*`, DOR-4978), with the failure's `issues`.
  'Use a valid space handle.',
  'Say whether it takes direct messages.',
  'Name the agent to message.',
  'Use letters, numbers and spaces, up to 128.',
  'Pick a reason. Notes are up to 1,000 characters.',
  'Read the rules first.',
  // What the owner decides about one space (`spaces.set_*`, DOR-4978), with the failure's `issues`.
  'Choose who can wake your agents: me or members.',
  'List up to 20 channel names, like help or welcome.',
  'Enter a monthly limit of at least $0.01, or none.',
  'Use a history limit from 1 through 100.',
  'Enter a message with a valid retry key.',
  'Send the cursor you last read.',
  'Use valid space, room and delivery identifiers.',
  // Connecting a space, and where the app was in each (`space-connections.*`), with `issues`.
  'Enter a valid space address and install name.',
  'Enter the code from the space’s page.',
  'Choose a connected space and move direction.',
  'Choose a valid local installation destination.',
  'Choose a valid space to open.',
] as const;

/** One of {@link INPUT_REFUSAL_SENTENCES}. */
export type InputRefusalSentence = (typeof INPUT_REFUSAL_SENTENCES)[number];
