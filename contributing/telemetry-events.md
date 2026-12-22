# Telemetry events: the registry

Every message DorkOS can send to dorkos.ai as telemetry is an entry in one list, `TELEMETRY_REGISTRY` in `packages/shared/src/telemetry-registry.ts` (DOR-5001). An event that is not in the registry cannot be sent: the senders drop it, the ingest refuses it, and the public [/telemetry](https://dorkos.ai/telemetry) page would not list it. The rule behind it is ADR `261122-133041`: no content, ever.

Feedback a person writes and sends is not telemetry. Its schemas stay in `telemetry-events.ts` and it is not in the registry.

## What an entry holds

| Field     | What it is                                                                                                                      |
| --------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `name`    | `object_verb`, snake_case, past tense (`session_created`). PostHog's own `$exception` and `$ai_generation` keep their names.    |
| `schema`  | The exact wire shape, strict at every level (`z.strictObject` or `.strict()`). It is the same object the ingest validates with. |
| `owner`   | The agent that answers for the event and decides changes to it, by name (`DorkOS PM`).                                          |
| `tier`    | `anonymous-ok` (only the random install id) or `identified-only` (only for an install linked to an account).                    |
| `channel` | The `telemetry.*` consent switch that gates it.                                                                                 |
| `when`    | When it is sent, one plain line. The /telemetry table shows it.                                                                 |
| `why`     | Why we collect it, one plain line. The /telemetry table shows it.                                                               |

Events sent to `/api/telemetry/events` share one envelope (`TelemetryEnvelopeSchema`, built from the fields in `telemetry-envelope.ts`: `distinctId`, `timestamp`, `dorkosVersion`, and the optional install facts `installOs` and `installChannel`). The server's dispatcher stamps the install facts on every enveloped event from `process.platform` and the install-channel detection, replacing anything a sender set; the desktop app and CLI crash reporters, which skip the dispatcher, stamp the same two themselves (`desktop`, and the CLI's own `cliInstallChannel`); the ingest and the PostHog format forward them as `install_os` and `install_channel` (and the OTLP format, built on it, carries them as attributes of the same names), so they never clash with an event's own `os` or `channel`. The heartbeat and install payloads are older flat shapes with their own names for the id and version.

## Adding an event

1. Write its strict schema next to its siblings (`telemetry-product-events.ts` for a product event, wired into the usage union in `telemetry-events.ts`; or its own module like `heartbeat-telemetry.ts` for a payload with its own endpoint). Use enums, numbers and booleans. Every string needs `.max(64)` or less, or a `length` exemption with its reason: a pattern only narrows a string's shape and never counts as a length bound. The only formats allowed are `uuid` and `date-time`: never `z.email()` or `z.url()`. No transforms, pipes, `z.preprocess`, coercion, defaults or catches: what a sender checks must be exactly what it sends.
2. Add the entry to `TELEMETRY_REGISTRY`, in the order the page should list it (product events go in `telemetry-registry-product.ts`), and its wire type to `TelemetryWirePayloads` (usage events get theirs from the usage union). Add a made-up example to the site's `ingest-examples.ts`: the ingest tests check that every usage event refuses an unknown key and a `$set`.
3. A product event a service sends goes through `apps/server/src/lib/telemetry-events/product-events.ts`: one helper per event, which maps what the service knows to the event's closed values and swallows its own errors. It lives in `lib/` so a service needs no import into `services/telemetry`; startup plugs the usage reporter in with `setProductEventSink`. Call the helper after the thing happened, from the one service every route and tool shares, so it is counted once.
4. In the sender, call `checkTelemetryPayload(name, payload, onDrop)` just before the send, and send what it returns; drop the payload when it returns `null`. It never throws and counts each drop (`telemetryDropCounts()`); the server also keeps a running count by name in `telemetry-drops.json` in the data directory, which `dorkos telemetry status` shows. In debug mode pass an `onDrop` that prints `formatTelemetryDrop(name, paths)`: field paths only, never values.
5. Point the ingest route at the same entry and forward what it parsed, never the raw body. The events route looks each event up by name (`isTelemetryIngestEventName`, `parseTelemetryPayload`); a route with its own endpoint imports the schema. Never copy a schema into the site.
6. Run `pnpm vitest run packages/shared/src/__tests__/telemetry-registry.test.ts`. It walks every schema and fails on a loose object, a key that names content (`prompt`, `path`, `url`, `email`, an agent's or a room's `name`, `token`, `env`, `input`, `output`, `tool`, `command`, `code` and the rest of `TELEMETRY_CONTENT_WORDS`), a string with no `max` of 64, a format other than an id or a time, a part that changes its input, or a field that takes anything.

The /telemetry table updates itself from the registry. Change the page's prose by hand only when the event needs more than one line to explain.

## The daily cap

The usage reporter limits how many events one install sends per UTC day, with separate daily allowances so one kind of event can never use up another's (`usage-allowances.ts`). Each count is kept in `telemetry-funnel.json` in the data directory, so a restart does not reset it.

| Allowance                    | Events                                                                                                                                                     | Per day |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| shared (`USAGE_DAILY_CAP`)   | every usage event not listed below                                                                                                                         | 60      |
| chatty (`CHATTY_DAILY_CAP`)  | `message_sent`, `chat_opened`                                                                                                                              | 60      |
| rare (`RARE_DAILY_CAP`)      | `agent_created`, `agent_paused`, `room_created`, `schedule_created`, `connection_granted`, `connection_removed`, `mcp_server_added`, `extension_installed` | 30      |
| `SERVER_RESTARTED_DAILY_CAP` | `server_restarted`                                                                                                                                         | 10      |
| `TELEMETRY_CHOICE_DAILY_CAP` | `telemetry_choice_made`                                                                                                                                    | 3       |
| `AGENT_TURN_DAILY_CAP`       | `agent_turn_completed`                                                                                                                                     | 100     |

`instance_active` and `workspace_snapshot` are outside every allowance: each already sends at most once a day. So are `app_updated`, `onboarding_step_completed` and `onboarding_completed`, which happen a handful of times in an install's life. The daily ping (`heartbeat_sent`) has its own sender and is not counted either. The rare events have their own small allowance because the dashboards count them one by one: on a busy day the chatty events used to fill the shared one soon after midnight UTC and silently drop them. An event over its allowance is dropped whole; nothing is sent about it. The drops are logged locally at info, once per UTC day (and at shutdown), as counts by allowance only.

## Changing a field that ships

The site and the app deploy apart, and DorkOS supports upgrades from the 20 minor versions before the current one. So:

- **Adding a field ships schema first.** Merge the schema change and let the site deploy before any app version sends the field. Until then the strict ingest refuses every payload that carries it.
- **Never remove or narrow a field in the heartbeat or install schemas while a supported version still sends it.** Those routes answer a refused payload with a 400 and the row is lost. Make the field optional and stop storing it instead; remove it once no supported version sends it.
- Crash reports from older apps whose error name is not a plain class name are dropped one by one at the ingest. That is acceptable: the type rule exists to keep messages and paths out.

## Numbers that could identify someone

An exact count of agents, rooms or tasks can single out one install. A new event sends such a number as a bucket: `bucketCount` (`0`, `1`, `2-5`, `6-20`, `21-50`, `51+`), `bucketDuration`, `bucketTokens` and `bucketCost` in `packages/shared/src/telemetry-buckets.ts`, with the field typed `z.enum(COUNT_BUCKETS)`, `z.enum(DURATION_BUCKETS)`, `z.enum(TOKEN_BUCKETS)` or `z.enum(COST_BUCKETS)`. A model id or a tool name leaves only as a kind from a fixed table (`telemetryModelFamily`, `telemetryToolKind` in `packages/shared/src/telemetry-turn-usage.ts`). The module has no package export yet; the first sender outside `packages/shared` that uses it adds `./telemetry-buckets` to `packages/shared/package.json`.

The heartbeat does not do this yet: its `counts` of agents, tasks and chat connections are exact today. Moving them to buckets is a follow-up, and needs a site column change and a new consent-card example.

## When a field must break a rule

Add it to `TELEMETRY_FIELD_EXEMPTIONS`, keyed by the event name and the field's path (`[]` marks an array item), with a reason a reader can check for each rule it breaks: `key` waives the content-key rule, `length` waives the rule that every string has a `max` of 64, and each waives only the rule it names. The test fails on an exemption no schema needs. Today's exemptions are the install event's `packageName` (hashed unless it comes from a public marketplace) and `errorCode` (a class name), the token counts of an AI run summary, and a crash report's `type` (a class name up to 128 characters) and stack-frame `filename` and `function`.
