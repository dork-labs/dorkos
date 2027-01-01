/** Server-only constants — timeouts, limits, and tuning parameters. */
import { FRAME_SCRIPT_HTML_MAX_BYTES } from '@dorkos/shared/schemas';

export const INTERVALS = {
  /** How often to run session health checks (ms). */
  HEALTH_CHECK_MS: 5 * 60 * 1000,
  /**
   * How often to ask whether today's database snapshot has been taken (ms).
   *
   * The snapshot itself is once per UTC day; this is only the tick that notices
   * the day has turned. Hourly rather than daily so a server started at 23:50
   * does not wait until the following evening for its first one, and so nothing
   * here has to work out when midnight is.
   */
  DAILY_SNAPSHOT_CHECK_MS: 60 * 60 * 1000,
} as const;

export const FILE_LIMITS = {
  /** Max buffer for `git ls-files` output (bytes). */
  GIT_MAX_BUFFER: 10 * 1024 * 1024,
  /** Max recursion depth for readdir fallback. */
  MAX_READDIR_DEPTH: 8,
  /**
   * Max size (bytes) the workbench text-content route (`GET /api/files/content`)
   * will read into memory. Larger files are rejected with 413 — the CodeMirror
   * viewer is not for multi-megabyte blobs.
   */
  MAX_TEXT_FILE_BYTES: 5 * 1024 * 1024,
} as const;

export const WORKBENCH = {
  /**
   * TTL (ms) of a signed workbench token (DOR-216, DOR-1260).
   *
   * Short-lived by design: the token is a bearer credential that authorizes a
   * frame the API's own auth cannot reach — carried in the URL path for a
   * `serve` frame (opaque origin, no credentials) and in a cookie on the preview
   * listener for a dev server (a separate port, not the API). Either way it has
   * to expire.
   *
   * It also has to outlive a working preview, since every asset the page fetches
   * reuses it. 30 minutes keeps the bearer window tight; the client re-mints on
   * every navigation and reload, so an expired token is always recoverable by
   * reloading.
   */
  SIGNED_URL_TTL_MS: 30 * 60 * 1000,
  /** Request timeout (ms) when a preview listener calls the dev server it fronts. */
  PROXY_TIMEOUT_MS: 30 * 1000,
  /**
   * How long a dev-server preview listener stays open with no requests before it
   * gives its port back (DOR-1260).
   *
   * Long enough to survive reading a page, switching tabs and coming back —
   * reopening is invisible but re-mints the frame, which reloads it. Short
   * enough that a laptop left running overnight is not still holding a bound
   * port for a dev server that stopped hours ago.
   *
   * The same number as {@link SIGNED_URL_TTL_MS}, but NOT the same clock, and
   * the difference shows: this one restarts on every request (and never runs at
   * all while a live-reload socket is open), while the token's expiry is
   * absolute from the moment it was minted. So a preview left open and in use
   * keeps its listener and loses its token — at 30 minutes its next request
   * meets the "this preview link has expired" page, and reloading the canvas
   * mints a fresh one. Deliberate: an unbounded bearer credential would be the
   * worse trade.
   */
  PREVIEW_IDLE_TTL_MS: 30 * 60 * 1000,
  /**
   * How much of an HTML preview response may be held in memory to inject the
   * DevTools shim into it (DOR-1260).
   *
   * The shim has to go in before the page's first script runs, which means
   * buffering the document rather than streaming it. "An HTML document" is
   * whatever the dev server labels one, though, and a generated report or a
   * data-URI-heavy artifact can be tens of megabytes. Past this cap the response
   * streams through uninstrumented instead — the same disclosed degradation a
   * page declaring a non-UTF-8 charset already gets. 5 MB is far above any real
   * app shell and far below anything that would trouble the server.
   */
  PREVIEW_HTML_INJECT_MAX_BYTES: FRAME_SCRIPT_HTML_MAX_BYTES,
  /**
   * How long the loopback port probe waits for a connection before answering
   * "nothing is listening". A connection to a port on this same machine either
   * completes or is refused within a millisecond or two, so this is a ceiling
   * for a wedged socket, not a budget — and it runs before every dev-server
   * preview, so it has to stay well under the time a person would notice.
   */
  PROBE_TIMEOUT_MS: 1000,
  /**
   * DevTools capture ring-buffer caps per session (DOR-213). Bounded so memory
   * is O(cap), not O(page lifetime): once full, the oldest entry is dropped.
   * Console keeps more than network because a noisy page logs far more lines
   * than it makes requests.
   */
  DEVTOOLS_CONSOLE_BUFFER: 500,
  DEVTOOLS_NETWORK_BUFFER: 200,
  /**
   * Approximate per-session byte budget across both capture rings (measured as
   * serialized-JSON chars of the retained entries). The count caps alone don't
   * bound memory — the schema permits ~56 KB per console entry, so 500 max-size
   * entries would retain ~28 MB. Past the budget, the oldest entries evict
   * first. A typical noisy page retains a few hundred KB at most, so 1 MB never
   * trims legitimate captures.
   */
  DEVTOOLS_SESSION_MAX_BYTES: 1_048_576,
  /**
   * Screenshots are single-slot (latest wins), filled by the on-demand
   * `browser_screenshot` round-trip. Size-bounded by its own ingest cap
   * (`DEVTOOLS_SCREENSHOT_MAX_CHARS` in `@dorkos/shared`), not the shared
   * session byte budget.
   */
  DEVTOOLS_SCREENSHOT_BUFFER: 1,
  /**
   * How long `browser_screenshot` waits (ms) for the capture round-trip
   * (SSE → client → frame rasterize → ingest) before returning a structured
   * "couldn't capture" note. Rasterizing a large page takes ~1-3 s; 8 s leaves
   * headroom without letting the agent's tool call hang noticeably.
   */
  DEVTOOLS_SCREENSHOT_TIMEOUT_MS: 8_000,
  /**
   * Max sessions holding a live capture buffer. A side store keyed by session id
   * is dropped on session close, but this caps it against leaks (a client that
   * relays then vanishes) by evicting the least-recently-updated buffer.
   */
  DEVTOOLS_MAX_SESSIONS: 50,
  /**
   * How long a driving verb waits (ms) for the addressed window to answer
   * (stream → client → frame → act → result route). Matches the screenshot
   * round trip: the work in the page is a click, not a render, so the budget is
   * almost all delivery.
   */
  DEVTOOLS_ACT_TIMEOUT_MS: 8_000,
  /**
   * Extra time (ms) `browser_wait_for` is given on top of the wait it was asked
   * for. The page is deliberately busy for that whole wait, so the server's own
   * timeout has to sit past it or it would report a failure while the page was
   * still doing exactly what it was told.
   */
  DEVTOOLS_ACT_ROUND_TRIP_GRACE_MS: 2_000,
  /** Default wait (ms) for `browser_wait_for` when the caller names none. */
  DEVTOOLS_WAIT_DEFAULT_MS: 5_000,
  /** The longest wait (ms) `browser_wait_for` accepts. Every wait is bounded. */
  DEVTOOLS_WAIT_MAX_MS: 10_000,
  /**
   * Default character budget for one `browser_read_page` outline — half the
   * budget the console reads already use, because a page outline is a thing an
   * agent reads several times in a turn and a console read is not.
   */
  DEVTOOLS_OUTLINE_BUDGET_CHARS: 32_768,
  /**
   * How often a window re-reports that it is still showing its browser page.
   *
   * The same cadence the session stream already proves liveness at
   * (`SSE.HEARTBEAT_INTERVAL_MS`), and for the same reason: it is the interval
   * this app has already decided is often enough to notice a window that went
   * away and rare enough to cost nothing. One small POST per open browser
   * document.
   */
  DEVTOOLS_SEAT_REFRESH_MS: 15_000,
  /**
   * How long a seat outlives its window's last word before it yields.
   *
   * A browser that is killed, loses its network, or is suspended by the
   * operating system never sends the `pagehide` release, and without a floor the
   * seat would stay in the table forever: every driving verb would address a
   * window that no longer exists and wait out its whole timeout, for the life of
   * the session.
   *
   * **Ninety seconds, and the number is set by Chrome rather than by taste.** A
   * page hidden for more than five minutes has its timers aligned to ONE wake
   * per minute, so a window that is open, healthy and simply behind another tab
   * cannot beat any floor at or below 60 s however often it asks to. At 45 s a
   * single hidden window lost its seat and every verb answered "bring the window
   * with the preview to the front" — about a window that was open the whole
   * time. Ninety seconds is six beats of the refresh above, and clears the
   * one-minute alignment with room for the wake to be late.
   */
  DEVTOOLS_SEAT_STALE_MS: 90_000,
  /**
   * How many frames one recording keeps (spec `canvas-agent-seat` §3.3).
   *
   * Sixty actions is a long run at the keyboard, and past it the recording
   * stops FILMING rather than stopping the run: the driving verbs keep working
   * and the stop answer says the ceiling was reached. A recording that killed
   * the work it was recording would be a worse trade than a short film.
   */
  MAX_RECORDING_FRAMES: 60,
  /**
   * Long edge, in pixels, each recorded frame is drawn to before encoding.
   *
   * Downscaled from the 1568 px the page rasterizes at, which is the size a
   * model reads a screenshot best at. A quarter of the pixels, still readable
   * as a picture of what happened.
   */
  RECORDING_LONG_EDGE_PX: 800,
  /** How long each recorded frame is shown, in milliseconds. Two a second. */
  RECORDING_FRAME_MS: 500,
  /**
   * The biggest encoded recording a window may upload, in bytes.
   *
   * Under the `uploads.maxFileSize` ceiling the upload route itself enforces,
   * so the window gives up with a sentence before multer refuses with a 413.
   */
  MAX_RECORDING_BYTES: 8 * 1024 * 1024,
  /**
   * How long `browser_record_stop` waits (ms) for the window to encode and
   * upload.
   *
   * Long, because the window is doing real work — sixty frames of quantize and
   * encode, then a multi-megabyte POST — and because the alternative to waiting
   * is telling an agent a recording failed while the file is still on its way.
   * Past it, a plain failure that claims no file and leaves no state behind.
   */
  RECORDING_STOP_TIMEOUT_MS: 30_000,
} as const;

export const WATCHER = {
  /** chokidar awaitWriteFinish stabilityThreshold (ms). */
  STABILITY_THRESHOLD_MS: 50,
  /** chokidar awaitWriteFinish pollInterval (ms). */
  POLL_INTERVAL_MS: 25,
  /** Debounce interval for file-change broadcasts (ms). */
  DEBOUNCE_MS: 100,
} as const;

export const GIT = {
  /** Timeout for `git status` commands (ms). */
  STATUS_TIMEOUT_MS: 5000,
} as const;

export const DIFF = {
  /**
   * Total bytes of pre-edit baselines one session may hold in memory (DOR-212).
   * Individual files are already capped at `FILE_LIMITS.MAX_TEXT_FILE_BYTES`;
   * this bounds the aggregate when an agent edits many files. Past the budget
   * the OLDEST baselines are evicted — their later diffs degrade to the
   * (disclosed) git-HEAD/empty base instead of growing the server without bound.
   */
  MAX_SESSION_BASELINE_BYTES: 32 * 1024 * 1024,
} as const;

export const SSE = {
  /** Max concurrent readers of the global broadcast stream. */
  MAX_TOTAL_CLIENTS: 500,
  /** Server keepalive interval for durable streams (ms). */
  HEARTBEAT_INTERVAL_MS: 15_000,
  /**
   * Per-client buffered-bytes ceiling for the broadcast fan-out. A client whose
   * socket stays congested past this is destroyed (it auto-reconnects) rather
   * than buffering server memory without bound.
   */
  MAX_BUFFERED_BYTES: 1_048_576,
} as const;

export const SESSIONS = {
  /** In-memory session expiry (ms). */
  TIMEOUT_MS: 30 * 60 * 1000,
  /** Session write-lock TTL (ms). */
  LOCK_TTL_MS: 5 * 60 * 1000,
  /**
   * How long an interactive tool approval/question counts down before it parks
   * (ms).
   *
   * This is no longer when the agent gives up. It is when it stops counting
   * down and starts waiting; {@link SESSIONS.INTERACTION_PARK_CEILING_MS} is
   * when it gives up (spec `ask-parks-on-timeout`).
   */
  INTERACTION_TIMEOUT_MS: 10 * 60 * 1000,
  /**
   * How long a prompt nobody answered waits before it is finally refused
   * (spec `ask-parks-on-timeout`).
   *
   * `INTERACTION_TIMEOUT_MS` above is no longer when the agent gives up; it is
   * when the agent stops counting down and starts waiting. This is when it
   * gives up. The first ten minutes look exactly as they did — a live
   * countdown, the urgency bands, "answer this now" — and past them the card
   * says the agent is waiting and the turn stays open.
   *
   * **Why there is a ceiling at all, when the SDK has none.** A held permission
   * decision is indefinite as far as the Claude Agent SDK is concerned
   * (`CanUseTool`, whose own doc says permission prompts have no park deadline). Four DorkOS bounds are not:
   *
   * 1. `SessionStateProjector.hasPendingInteractions` bounds a pending entry on
   *    purpose, because an entry CAN strand and a stranded entry read as "still
   *    waiting" would make the stall watchdog and the session write-lock
   *    immortal (DOR-782).
   * 2. A session RECORD is evicted at `TIMEOUT_MS`, which a park has to be
   *    exempt from, and an unbounded exemption is an unbounded map.
   * 3. A session parked on a person declines every warm reap
   *    (`session-pump.ts`) and only WARM pumps are reclaim candidates, so N
   *    parked sessions shrink the twelve-slot ceiling by N. At twelve, every new
   *    agent launch on the machine is refused — and the person who hits that
   *    refusal is not the person who walked away.
   * 4. A room turn is given up after `rooms.lateReplyCeilingMinutes` (60 by
   *    default). Before the park every prompt settled inside ten minutes, so
   *    that bound was unreachable; now a room-raised Ask answered after an hour
   *    still runs its tool and still lands in the session's transcript, but the
   *    room gets no reply posted. The two numbers are deliberately NOT tied
   *    together: one is how long an agent waits for a person, the other is how
   *    long a room waits for an agent, and the second is a setting somebody may
   *    have already tuned.
   *
   * **Why four hours.** Twenty-four times the countdown. It covers every failure
   * on record with a wide margin — DOR-784's forty-one minutes, a lunch, a
   * meeting, a school run — and it keeps a machine abandoned at six in the
   * evening from still holding twelve subprocesses at midnight. A number in days
   * would trade a real resource ceiling for a case nobody has reported.
   */
  INTERACTION_PARK_CEILING_MS: 4 * 60 * 60 * 1000,
  /**
   * Session records kept per warm process before idle ones are cleared, least
   * recently used first (DOR-5754). The same line is the leak alarm: busy
   * records past it are logged and shown in the running-chats read, and the
   * chat still starts. A record is bookkeeping, so it is never a refusal.
   */
  RECORDS_PER_WARM_PROCESS: 4,
  /**
   * How long a WARM session's subprocess may sit with no turn open before it is
   * given back (spec `persistent-session-runtime` §4.3).
   *
   * This is **not** session eviction. `TIMEOUT_MS` retires the session RECORD
   * after 30 minutes (or sooner for an idle record past the soft size); this closes a PROCESS
   * after 5 minutes and the person cannot tell — the record, the transcript and
   * the conversation are untouched, and the next message resumes. Eviction
   * implies a reap; a reap never implies eviction.
   *
   * Five minutes is long enough that somebody thinking between turns keeps their
   * warm prompt cache, and short enough that a session abandoned mid-afternoon
   * is not still holding a CLI subprocess (and its MCP children) at dinner.
   */
  WARM_IDLE_MS: 5 * 60 * 1000,
  /**
   * The fewest sessions that may hold a subprocess at once when the ceiling is
   * sized automatically (spec §4.4; DOR-3012).
   *
   * The ceiling counts PROCESSES; session RECORDS follow it at
   * {@link SESSIONS.RECORDS_PER_WARM_PROCESS} per process. It is set by
   * `runtimes.claudeCode.maxWarmProcesses`, and left unset it is sized to the
   * machine: one process per {@link SESSIONS.WARM_SESSION_RAM_GB} of memory,
   * never fewer than this and never more than
   * {@link SESSIONS.MAX_WARM_SESSIONS_AUTO}. Twelve was the fixed ceiling until
   * DOR-3012, and a machine with 48 GB filled it with 5.5 GB in use.
   *
   * Like session records, it reclaims idle entries first. Warmth is a
   * cache, so a launch past it reclaims the least recently used warm process,
   * and when nothing is reclaimable — every process mid-turn or parked on a
   * person — it waits for one to come free ({@link SESSIONS.WARM_SLOT_WAIT_MS}).
   */
  MIN_WARM_SESSIONS: 12,
  /** The most an automatically sized warm ceiling allows; see {@link SESSIONS.MIN_WARM_SESSIONS}. */
  MAX_WARM_SESSIONS_AUTO: 32,
  /**
   * Memory an automatically sized ceiling budgets per warm process, in GB. A
   * busy claude-code process measured about 0.5 GB on 2026-10-18; four times
   * that leaves room for its MCP children and for everything else on the
   * machine.
   */
  WARM_SESSION_RAM_GB: 2,
  /**
   * How long a turn waits for a warm slot when every process is busy, before it
   * is refused in plain words (DOR-3012).
   *
   * Long on purpose: a full ceiling is the busiest moment a room has, and a
   * late answer beats a failed one. Every busy process frees its slot when its
   * turn ends, so a wait this long means every agent sat on one turn for most
   * of an hour. Kept under the room's default late-reply ceiling (60 min) so the
   * room hears the reason rather than giving up first. The turn says it is
   * waiting on a beat (`SLOT_WAIT_BEAT_MS`), which keeps the stall guard from
   * mistaking the wait for a stalled turn.
   */
  WARM_SLOT_WAIT_MS: 45 * 60 * 1000,
  /**
   * How long a message somebody wrote to an agent waits in its queue for a free
   * program, from when it was sent (`message-dispatcher/slot-hold.ts`). Giving up
   * after {@link WARM_SLOT_WAIT_MS} lost messages on any day every program was
   * busy; past a day, an answer nobody waits for any more helps less than telling
   * the sender. Rooms, schedules and outside senders keep the shorter wait.
   */
  MESSAGE_SLOT_WAIT_MS: 24 * 60 * 60 * 1000,
  /** How long a message waits for a free program before its sender is told it still does. */
  STILL_WAITING_MS: 60_000,
  /**
   * How long after a turn ends a warm process is off limits to a reclaim
   * (DOR-4498). A launch that finds only such processes waits for a slot.
   *
   * With more busy sessions than slots, most slots are mid-turn, so the only
   * reclaimable processes are busy lanes between two turns. LRU took them: on
   * 2026-11-18 the busiest lanes were relaunched every one to three minutes,
   * each relaunch starting every MCP server again. Two minutes covers the gap
   * between a busy lane's turns; a newcomer waits at most that long for a slot.
   */
  RECLAIM_GRACE_MS: 2 * 60 * 1000,
  /**
   * How long a launch waits for a slot before it may close a chat whose
   * background job waits or runs in the load gate
   * (`sessions/slot-wait/last-resort.ts`).
   *
   * Closing one costs its job its place in a line that can be hours long, so a
   * launch waits for a turn somewhere to end instead. Bounded, and under
   * {@link SESSIONS.WARM_SLOT_WAIT_MS}, or a pool full of waiting jobs would
   * refuse every new turn.
   *
   * Thirty minutes because a full pool makes long waits ordinary: over three
   * days of one busy computer's logs (Dec 2026) half of them passed 16 minutes
   * and about one in six passed 30.
   */
  GATE_JOB_SPARED_MS: 30 * 60 * 1000,
  /** The same wait when a person is waiting on the launch. */
  GATE_JOB_SPARED_FROM_PERSON_MS: 60_000,
  /**
   * How long a warm process must be CONTINUOUSLY quiet before its busy spell is
   * over (spec `warm-process-lifecycle` D1).
   *
   * The spell is what {@link SESSIONS.BACKGROUND_WORK_PARK_CEILING_MS} is
   * measured from, so the question this answers is "when does the four hours
   * start again". A brief gap between two helper agents is not a fresh start —
   * the level frame drops one task and names the next within the same output
   * burst, so a spell reset on the first quiet instant would never fire the
   * ceiling at all. A full minute of nothing is past any burst by two orders of
   * magnitude, and still short enough that an agent genuinely finishing its
   * background work gets a clean slate before the person's next message.
   */
  BACKGROUND_QUIET_RESET_MS: 60 * 1000,
  /**
   * How long background work may keep a warm process alive before DorkOS takes
   * it back anyway (spec `warm-process-lifecycle` D1, D3).
   *
   * The same four hours, and the same reasoning, as
   * {@link SESSIONS.INTERACTION_PARK_CEILING_MS}: a hold with no bound is a
   * resource leak with a story attached, and twelve processes pinned by helpers
   * that will never finish fill the warm ceiling exactly as a ceiling's worth of parked
   * ones do. Deliberately a SEPARATE constant from the person-wait ceiling even
   * though both are four hours: one bounds how long DorkOS waits for a person,
   * the other how long it waits for an agent, and a future change to either
   * must not silently move the other.
   */
  BACKGROUND_WORK_PARK_CEILING_MS: 4 * 60 * 60 * 1000,
  /**
   * The absolute limit on nonstop work, in awake time, however much the agent
   * is still saying (DOR-2705): four times
   * {@link SESSIONS.BACKGROUND_WORK_PARK_CEILING_MS}. It bounds both one turn,
   * from its start, and one continuous busy stretch of turns, so a chain of
   * turns the agent starts itself (a Monitor, a `/loop`) cannot reset it.
   *
   * A turn that keeps talking is exempt from the four-hour ceiling, so without
   * this a turn caught in a loop (read, edit, test, repeat) would hold its
   * process and spend on its account until a person pressed Stop. Sixteen
   * hours is far past any real task and still ends a runaway the same day.
   */
  TURN_HARD_CEILING_MS: 16 * 60 * 60 * 1000,
  /**
   * How long a warm process must have said nothing before a message may restart
   * it (spec `warm-process-lifecycle` D2, `COMMIT_SETTLE_MS`).
   *
   * A tool call that starts a helper and the frame naming that helper arrive in
   * one output burst, milliseconds apart, and so do the trailing frames after a
   * `result`. Two seconds of silence is far past any gap inside a burst, so a
   * process still flushing its last segment is never read as quiet. Only a
   * restart waits for it, and only a caller that can wait (DOR-2065).
   */
  RESTART_SETTLE_MS: 2_000,
  /**
   * Inactivity window before a detached turn is declared stalled: the watchdog
   * interrupts the runtime and closes the turn with a typed error. Resets on
   * every StreamEvent; suspended while the session holds a live pending
   * interaction (an approval, question or elicitation can legitimately sit for
   * as long as the person takes, bounded by INTERACTION_PARK_CEILING_MS — a
   * prompt parks at the countdown and is only refused at the ceiling).
   * Trade-off: a legitimately silent tool run longer than this is interrupted.
   */
  TURN_STALL_TIMEOUT_MS: 10 * 60 * 1000,
  /**
   * The same watchdog's window for a turn's FIRST event, which is shorter, and
   * shorter for a reason the ten minutes above cannot cover (DOR-1229).
   *
   * `TURN_STALL_TIMEOUT_MS` is generous because a running agent's quiet is often
   * honest work — a long tool call, a big read. That argument rests on evidence
   * the turn is alive, and before the first event there is none: nothing has
   * started, nothing has been spent, and there is no work to lose by giving up.
   * A launch that never yields (a runtime binary that will not start, a subprocess
   * wedged on its own boot, an MCP handshake that never completes) is a failure
   * from its first second, and ten minutes of an agent shown as "working" with
   * literally nothing having happened is not something to make anyone sit through.
   *
   * Two minutes because a real cold launch is nowhere near it: the measured
   * claude-code launch on 2026-08-16 — fresh session, MCP servers connecting, 88
   * commands and 9 subagents cached — produced its first event 4 seconds in,
   * leaving thirty times that headroom for a machine already running ten agents.
   *
   * **What that 4 seconds actually was, because it is conditional.** The SDK's
   * `system`/`init` message is the earliest thing a turn can emit, and
   * `system-event-mapper.ts` turns it into a `session_status` ONLY when that
   * message carries a model (`if (initModel)`). So on an SDK build that omits the
   * model, the first event is instead whatever the turn produces next — its first
   * assistant delta or tool call — and the margin is the model's time-to-first-
   * token rather than process boot. That is still seconds, not minutes, on every
   * runtime here; the number is sized for the slower of the two on purpose, and
   * this is the dependency to re-measure if it is ever tightened.
   *
   * A turn parked on a person cannot trip it, and not by luck: an approval,
   * question or elicitation IS an event, so a turn that has one has already left
   * this window behind.
   */
  TURN_FIRST_EVENT_TIMEOUT_MS: 2 * 60 * 1000,
  /**
   * How long a turn about to open waits for an ABANDONED turn's terminal to
   * reach the projector before opening anyway (DOR-1295).
   *
   * Only ever spent when the runtime reported that it had to end a turn nobody
   * could finish — an ordinary turn never reaches this wait. What is being
   * waited for is a stream unwinding through mappers and generators that are
   * already holding their terminal, which is microtasks; two seconds is orders
   * of magnitude of slack for a machine running ten agents, and short enough
   * that the fallback — a person's message starting a couple of seconds late —
   * beats the alternative it replaces, which was that message settling as the
   * abandoned turn's error.
   */
  STRANDED_TURN_SETTLE_MS: 2_000,
  /**
   * How full a conversation's context window has to be, in percent, before its
   * agent is told so on its next turn (DOR-2732). Low enough to leave room to
   * save notes and ask for a summary before the runtime compacts on its own
   * (Claude Code does so a little past 90%), high enough that the note is rare.
   */
  CONTEXT_WARNING_PERCENT: 80,
  /**
   * How often one session's agent may ask for its own conversation to be
   * summarized (DOR-2732). A summary drops detail for good, so an agent that
   * asks in a loop would keep throwing away its own work; once an hour is ample
   * for a conversation that took hours to fill.
   */
  AGENT_COMPACTION_INTERVAL_MS: 60 * 60 * 1000,
  /**
   * The longest an agent-requested summary may wait for its session to come
   * free before it is dropped and its hourly allowance given back (DOR-2732).
   * A session busy for half an hour straight is not one the agent's request
   * still describes, and a request that could wait forever would answer
   * "already scheduled" forever.
   */
  AGENT_COMPACTION_MAX_WAIT_MS: 30 * 60 * 1000,
  /**
   * How often a waiting agent-requested summary looks again while the RUNTIME
   * reports a turn the server did not dispatch (a Relay delivery, an unattended
   * scheduled run). Those turns end without a boundary the dispatcher hears,
   * so the summary asks again on this clock, and only while it waits.
   */
  AGENT_COMPACTION_RECHECK_MS: 2_000,
  /**
   * How long the stall watchdog waits for the runtime's interrupt to settle
   * before closing the turn anyway (DOR-782). `interruptQuery` reaches a
   * possibly-wedged subprocess, so the call that is meant to unstick a hung turn
   * can itself hang — leaving the turn frozen at `streaming`, the lock held, and
   * the stream silent, which is the exact state the watchdog exists to end.
   * Generous enough that a slow-but-working abort still reports its real outcome.
   */
  STALL_INTERRUPT_TIMEOUT_MS: 30 * 1000,
} as const;

export const TRANSCRIPT = {
  /**
   * Bytes to read from a transcript's tail for its latest status.
   *
   * Sized by the field with the FARTHEST-BACK answer: `userLastMessageAt`, the
   * time the person last wrote (BC-16). The other readings this window feeds —
   * model, permission mode, context tokens — sit in the last few records and
   * were satisfied by 16 KB; the person's last turn is a whole agent work
   * session further back. Measured over 474 real transcripts, the distance from
   * EOF to the last person-authored record is p50 27 KB / p75 47 KB, so 16 KB
   * answered only 11% of conversations (5.6% of those touched in the last week)
   * while 64 KB answers 84% (89.7% in the last week).
   *
   * Growing it is safe for the other readings by construction: every one of
   * them is last-occurrence-wins, so a wider window can never change which
   * record is last — it can only find one that was previously out of reach.
   * `lastAutoCompactAt` is the one that gains from that, and gaining coverage
   * is what its own doc already calls the disclosed limitation.
   */
  TAIL_BUFFER_BYTES: 65536,
  /** Bytes to read from file head for metadata. */
  HEAD_BUFFER_BYTES: 8192,
  /** Max characters for session title. */
  TITLE_MAX_LENGTH: 80,
  /** Characters to show from session ID in fallback title. */
  SESSION_ID_PREVIEW_LENGTH: 8,
} as const;

export const FILE_LISTING = {
  /** Maximum files returned by file lister. */
  MAX_FILES: 10_000,
  /** File list cache TTL (ms). */
  CACHE_TTL_MS: 5 * 60 * 1000,
  /** Directories excluded from recursive readdir. */
  EXCLUDED_DIRS: new Set([
    'node_modules',
    '.git',
    'dist',
    'build',
    '.next',
    'coverage',
    '__pycache__',
    '.cache',
  ]),
} as const;

export const ROOMS = {
  /**
   * How many trailing entries a cold `GET /api/rooms/:id/events` connect
   * hydrates with. The log itself is never trimmed — this bounds the opening
   * frame, not the record. Older history comes back through
   * `GET /api/rooms/:id/entries?before=<seq>` as the reader scrolls.
   */
  SNAPSHOT_HISTORY_LIMIT: 100,

  /**
   * The lock identity room-triggered turns took before T10b-2, when a room's turn
   * moved to its run's own (`turn-port:<runId>`). No turn launches under it now;
   * it is kept for the queue rows earlier builds wrote under it.
   *
   * It lives HERE rather than in a room module because the message dispatcher
   * sweeps those legacy rows (`adoptQueuedMessages`), and the dispatcher is the
   * neutral ingress — it must not import a room. A shared constant is the seam;
   * see the sweep for why it can only be matched by this id.
   */
  CLIENT_ID: 'dorkos-room',
} as const;

/** What recovery after a restart may do (spec `turns-survive-restarts` §7). */
export const RUNS = {
  /**
   * How many times one turn may be picked back up after restarts, in total
   * per chain (§7.1). No time window resets it: an agent whose own work
   * restarts the server would reset a time-based count every time.
   */
  RESTART_CONTINUE_MAX: 3,
  /**
   * How old a sign of life may be and still start anything after a restart:
   * one day. Past it a dead run is decided with its line only, and a lost
   * background-work record wakes nobody. Recovery and the background-work
   * wake both read this one bound, so the two never drift.
   */
  RESTART_AGE_BOUND_MS: 24 * 60 * 60 * 1000,
  /** How long a continuation or a lost-work wake may wait to be made (§6.2). */
  RESTART_FOLLOW_UP_MS: 60 * 60 * 1000,
  /** How long a room turn's owed line is still written (`post_room_outcome`, §6.2). */
  ROOM_OUTCOME_TTL_MS: 24 * 60 * 60 * 1000,
} as const;
