import type { Metadata } from 'next';
import Link from 'next/link';
import { company } from '@dorkos/shared/company';
import {
  HEARTBEAT_PAYLOAD_EXAMPLE,
  INSTALL_PAYLOAD_EXAMPLE,
} from '@dorkos/shared/telemetry-payloads';
import { siteConfig } from '@/config/site';
import { rssFeedAlternateTypes, twitterFromOpenGraph } from '@/lib/metadata';

import { TelemetryEventTable } from './_components/TelemetryEventTable';

const description =
  'Exactly what DorkOS can send, word for word: what each build shares by default, and how to turn it off.';

export const metadata: Metadata = {
  title: 'Telemetry',
  description,
  alternates: { canonical: '/telemetry', types: rssFeedAlternateTypes },
  openGraph: {
    title: 'Telemetry — DorkOS',
    description,
    url: '/telemetry',
    siteName: siteConfig.name,
  },
  twitter: twitterFromOpenGraph({ title: 'Telemetry — DorkOS', description }),
};

/**
 * What each build does for an install that never answered (ADR 261122-133041).
 * Must match `resolveChannelDefault` in `packages/shared/src/telemetry-consent.ts`;
 * change both together.
 */
const BUILD_DEFAULTS = [
  {
    build: 'Mac app, or the Windows app (alpha)',
    counts: 'On, once the app has shown you a card that explains it',
  },
  {
    build: 'npm (npx dorkos, or npm install -g dorkos) and Homebrew',
    counts:
      'From 0.154.0: on, after a notice in your terminal, and sending starts the next time DorkOS starts. Earlier versions: off until you say yes',
  },
  {
    build: 'The official Docker image',
    counts:
      'Waits for a choice, usually. On, after the log notice, only if the container’s language and time zone are both outside the EU, EEA, UK and Switzerland.',
  },
  {
    build: 'Built from source: a git checkout, a fork, or an image built from the code',
    counts: 'Off until you say yes',
  },
];

export default function TelemetryPage() {
  return (
    <main className="mx-auto max-w-3xl px-6 pt-32 pb-24">
      <article className="space-y-8">
        <header className="space-y-2">
          <h1 className="text-charcoal font-mono text-3xl font-bold">Telemetry</h1>
          <p className="text-warm-gray text-lg">Last updated: December 30, 2026</p>
          <p className="text-warm-gray leading-relaxed">
            DorkOS is made by {company.legalName}. From version 0.148.0 (0.154.0 for npm and
            Homebrew), the builds we publish share a little anonymous data by default, after telling
            you first, so we can see roughly how many people run DorkOS. In the EU, the EEA, the UK
            and Switzerland, or when DorkOS can’t tell where you are, nothing is sent until you
            choose. Builds from source send nothing unless you turn it on. It is anonymous, not
            personal: no prompts, no code, no file paths, no chat content, ever. This page shows the
            exact data, word for word, and how to switch it on or off.
          </p>
        </header>

        <section className="border-warm-gray-light/30 space-y-3 rounded-xl border p-6">
          <h2 className="text-charcoal font-mono text-base font-semibold">The short version</h2>
          <ul className="text-warm-gray ml-5 list-disc space-y-1.5 leading-relaxed">
            <li>
              Three anonymous counts: a daily ping, marketplace install counts, and a few named
              feature-usage events. The Mac app and the Windows alpha share them by default. npm and
              Homebrew do too, from 0.154.0. The official Docker image usually asks first.{' '}
              <a href="#each-build" className="text-charcoal hover:text-brand-orange underline">
                What each build does
              </a>
              .
            </li>
            <li>
              DorkOS tells you first, with a notice in your terminal or container log, or a card in
              the app. In the EU, the EEA, the UK and Switzerland, or when DorkOS can’t tell where
              you are, nothing is sent until you choose.
            </li>
            <li>Builds from source send nothing until you turn it on.</li>
            <li>It is anonymous. No prompts, no code, no file paths, no chat content, ever.</li>
            <li>
              Turn it off any time: run <span className="font-mono">dorkos telemetry disable</span>,
              set <span className="font-mono">DO_NOT_TRACK=1</span>, press{' '}
              <strong>Turn off sharing</strong> on the card, or use Settings › Privacy & data. A
              choice you made is kept.
            </li>
            <li>
              Crash reports and AI run summaries are separate choices. Each stays off until you turn
              it on. A bare <span className="font-mono">dorkos telemetry enable</span> turns on
              every channel, crash reports included; add{' '}
              <span className="font-mono">{'--channel <name>'}</span> to turn on just one.
            </li>
          </ul>
        </section>

        <section className="space-y-4">
          <h2 className="text-charcoal font-mono text-xl font-semibold">
            What the daily ping sends
          </h2>
          <p className="text-warm-gray leading-relaxed">
            DorkOS sends one small message to dorkos.ai about once a day. This is how we can even
            roughly count how many people are actively running DorkOS. Here is the whole thing:
          </p>
          <pre className="border-warm-gray-light/30 text-charcoal overflow-x-auto rounded-xl border bg-black/[0.03] p-4 text-sm">
            {/* Made up, and the same example the app's consent card shows. */}
            <code>{JSON.stringify(HEARTBEAT_PAYLOAD_EXAMPLE, null, 2)}</code>
          </pre>
          <p className="text-warm-gray leading-relaxed">Field by field:</p>
          <ul className="text-warm-gray ml-5 list-disc space-y-1.5 leading-relaxed">
            <li>
              <span className="text-charcoal font-mono">instanceId</span>: a random id created once
              on your computer and kept. Every channel and feedback use the same one, so we do not
              double-count you. It is not your name, and it is not tied to your account unless you
              link this install to your account while sharing usage data (below).
            </li>
            <li>
              <span className="text-charcoal font-mono">dorkosVersion</span>: which version of
              DorkOS you are running.
            </li>
            <li>
              <span className="text-charcoal font-mono">os</span>: your platform and chip type, like{' '}
              <span className="font-mono">darwin-arm64</span>. Not your hostname.
            </li>
            <li>
              <span className="text-charcoal font-mono">runtimesConfigured</span>: which agent
              runtimes you have turned on, like Claude Code or Codex.
            </li>
            <li>
              <span className="text-charcoal font-mono">tunnelEnabled</span>: whether you use the
              tunnel to reach DorkOS from your phone. True or false only.
            </li>
            <li>
              <span className="text-charcoal font-mono">cloudLinked</span>: whether this install is
              linked to a DorkOS account. True or false only.
            </li>
            <li>
              <span className="text-charcoal font-mono">counts</span>: rough totals of your agents,
              tasks, and chat connections, as ranges like 2-5, never the exact number. Never their
              names or contents.
            </li>
          </ul>
        </section>

        <section className="space-y-4">
          <h2 className="text-charcoal font-mono text-xl font-semibold">What it never sends</h2>
          <p className="text-warm-gray leading-relaxed">
            The list above is the complete payload. It is enforced in code and in tests, so nothing
            can sneak in. In particular it never includes your prompts, your code, file paths, your
            hostname or username, IP address, or anything from your chats. This is what makes it
            anonymous rather than personal. If we ever want to add a field, we change this page
            first.
          </p>
          <p className="text-warm-gray leading-relaxed">
            Before 0.155.0, PostHog added an approximate location (country and city) from the
            connection. Newer versions don’t. Records from before then still have it.
          </p>
        </section>

        <section className="space-y-4">
          <h2 className="text-charcoal font-mono text-xl font-semibold">
            We tell you before any usage data sends
          </h2>
          <p className="text-warm-gray leading-relaxed">
            Before any usage data sends, DorkOS tells you: a notice in your terminal with npm, in
            the container log with the official Docker image, or a card in the Mac and Windows apps.
            It says what is shared, links this page, and says how to turn it off. With npm and
            Docker, sending starts the next time DorkOS starts. On a build from source, nothing is
            sent until you say yes. On top of that, the code holds the three anonymous channels shut
            until the notice has actually been shown, so none of them can send before you have seen
            what it covers. Crash reports and AI run summaries send only after you turn them on.
          </p>
        </section>

        <section className="space-y-4">
          <h2 className="text-charcoal font-mono text-xl font-semibold">Marketplace installs</h2>
          <p className="text-warm-gray leading-relaxed">
            The install-count channel follows the same default as the daily ping. It helps us rank
            packages and spot broken installs. It follows the same no-PII rule and is documented in
            detail on the{' '}
            <Link
              href="/marketplace/privacy"
              className="text-charcoal hover:text-brand-orange underline"
            >
              marketplace privacy page
            </Link>
            . DorkOS sends one small message after each install or update. Here is an example:
          </p>
          <pre className="border-warm-gray-light/30 text-charcoal overflow-x-auto rounded-xl border bg-black/[0.03] p-4 text-sm">
            {/* Made up, and the same example the app's consent card shows. */}
            <code>{JSON.stringify(INSTALL_PAYLOAD_EXAMPLE, null, 2)}</code>
          </pre>
          <p className="text-warm-gray leading-relaxed">Field by field:</p>
          <ul className="text-warm-gray ml-5 list-disc space-y-1.5 leading-relaxed">
            <li>
              <span className="text-charcoal font-mono">packageName</span>: the package’s name, for
              packages from the public marketplaces DorkOS ships with: the DorkOS marketplace and
              the official Claude plugins marketplace, checked by name and web address. A package
              from any other marketplace, or one installed from a direct link, sends a one-way hash
              instead: a scrambled code that starts with <span className="font-mono">h:</span>,
              never the real name. Someone who already knows a name could check it against this
              code. A folder on your computer sends <span className="font-mono">&lt;local&gt;</span>
              . An install that fails before DorkOS finds the package sends{' '}
              <span className="font-mono">&lt;unresolved&gt;</span>. A public name longer than 64
              characters sends <span className="font-mono">&lt;too-long&gt;</span>.
            </li>
            <li>
              <span className="text-charcoal font-mono">marketplace</span>: the same rule. A public
              marketplace DorkOS ships with is sent by name, any other marketplace as a hash, and a
              direct link as <span className="font-mono">&lt;direct&gt;</span>.
            </li>
            <li>
              <span className="text-charcoal font-mono">type</span>: the kind of package, like an
              agent or a plugin.
            </li>
            <li>
              <span className="text-charcoal font-mono">outcome</span>: whether the install worked,
              failed, or was cancelled.
            </li>
            <li>
              <span className="text-charcoal font-mono">duration</span>: how long it took, as a
              range like 5-30s.
            </li>
            <li>
              <span className="text-charcoal font-mono">errorCode</span>: only when an install
              fails, the name of the kind of error. Never the error message.
            </li>
            <li>
              <span className="text-charcoal font-mono">installId</span>: the same random id the
              daily ping sends.
            </li>
            <li>
              <span className="text-charcoal font-mono">dorkosVersion</span>: which version of
              DorkOS you are running.
            </li>
            <li>
              <span className="text-charcoal font-mono">sourceType</span>: where the package came
              from, like GitHub or npm. Only the kind, never the link.
            </li>
          </ul>
        </section>

        <section className="space-y-4">
          <h2 className="text-charcoal font-mono text-xl font-semibold">Feature-usage events</h2>
          <p className="text-warm-gray leading-relaxed">
            This channel follows the same default too. When it is on, DorkOS sends a short list of
            named events, so we can see which features get used and where people get stuck. Each one
            carries your random install id, a timestamp, and your DorkOS version, plus only its
            fields in the{' '}
            <a href="#every-event" className="text-charcoal hover:text-brand-orange underline">
              table of every event
            </a>
            .
          </p>
          <p className="text-warm-gray leading-relaxed">
            Each event also carries{' '}
            <span className="font-mono">$process_person_profile: false</span>, which tells our
            analytics tool (PostHog) not to build a profile of you, unless you linked this install
            to a DorkOS account and your usage data is tied to it (below). Then each event also
            names this install as a group (below).
          </p>
          <p className="text-warm-gray leading-relaxed">
            The install tag comes from a command copied on dorkos.ai by a visitor who allowed
            analytics cookies, like <span className="font-mono">--ref=k3j4mnb8x2qa.hn.launch</span>.
            It is a random code made for that one copy, plus the campaign tag of the link that
            brought them, if any. It lets us count which copies led to an install that someone
            actually used, by matching the tag on the two events. Matching it ties that one copy to
            that one install. The tag on its own never merges the app with a website visitor or an
            account. DorkOS keeps it in <span className="font-mono">~/.dork/install-ref.json</span>{' '}
            and sends it only with <span className="font-mono">first_run_completed</span>, only when
            this channel is on.
          </p>
        </section>

        <section className="space-y-4">
          <h2 className="text-charcoal font-mono text-xl font-semibold">
            Error reporting (a separate opt-in)
          </h2>
          <p className="text-warm-gray leading-relaxed">
            DorkOS can also send a crash report when something breaks, so we can fix it without
            asking you to dig through log files. It is off until you turn it on, and it is careful
            about what it sends:
          </p>
          <ul className="text-warm-gray ml-5 list-disc space-y-1.5 leading-relaxed">
            <li>
              It goes to <span className="text-charcoal font-semibold">dorkos.ai</span>, which
              passes it to PostHog Error Tracking, the service we use to group and read crash
              reports. There is nothing for you to set up.
            </li>
            <li>
              We send the error type and a cleaned-up stack trace (which function, which file, which
              line), and nothing else. We do{' '}
              <span className="text-charcoal font-semibold">not</span> send the error message text
              at all, because a message can contain whatever your code put in it. No prompts, no
              code, no file paths, no chat data.
            </li>
            <li>
              In the Mac and Windows apps, the same switch covers the app itself, not only the
              server inside it. The app reads your choice first and sends nothing before it has. The
              built-in Electron crash reporter, which uploads raw memory dumps, stays off.
            </li>
            <li>
              The same crash sends at most 5 times an hour, so one bug in a loop cannot flood the
              reports.
            </li>
          </ul>
          <p className="text-warm-gray leading-relaxed">
            Before anything is sent, home directories and full file paths are stripped (so no
            username leaks), and anything that looks like a key, token, or password is redacted. To
            turn it on, use Settings › Privacy & data, run{' '}
            <span className="font-mono">dorkos telemetry enable --channel errors</span>, or set{' '}
            <span className="font-mono">telemetry.errorReporting: true</span> in your config. All
            three change the same setting. Leave it off (the default) and nothing is reported. You
            can preview a crash report first with{' '}
            <span className="font-mono">DORKOS_TELEMETRY_DEBUG=1</span>, which prints it to your
            terminal instead of sending it.
          </p>
        </section>

        <section className="space-y-4">
          <h2 className="text-charcoal font-mono text-xl font-semibold">
            AI run summaries (a separate opt-in)
          </h2>
          <p className="text-warm-gray leading-relaxed">
            When an agent finishes a turn, DorkOS can send one short summary: the model, the
            runtime, the input and output token counts, how long it took, and what it cost. The
            model is named only when it is a known public model; any other is sent as{' '}
            <span className="text-charcoal font-mono">other</span>. For about one turn in ten, and
            every turn that fails, it also sends an outline: whether the turn failed, and the kind
            of each tool it used (such as read or shell) with how long it took. Never the name of a
            tool, what it was given, or what it returned. At most 50 outlines a day. It carries no
            prompt, no code, no file path, and nothing you or the agent said. It is off until you
            turn it on with <span className="font-mono">telemetry.aiMetadata: true</span> or
            Settings › Privacy & data.
          </p>
        </section>

        <section id="every-event" className="scroll-mt-32 space-y-4">
          <h2 className="text-charcoal font-mono text-xl font-semibold">
            Every event DorkOS can send
          </h2>
          <p className="text-warm-gray leading-relaxed">
            This table comes straight from a list in the DorkOS code. Before a message leaves your
            computer, DorkOS checks it against that list and drops it if it does not match. Our
            server checks again and refuses any field that is not on the list. Fields appear here by
            the names they have in the message. Feedback you write and send is separate.
          </p>
          <p className="text-warm-gray leading-relaxed">
            Every event here except the daily ping, the install counts and the Test event also names
            two facts about your install, each from a fixed list:{' '}
            <span className="text-charcoal font-mono">install_os</span> (your operating system:{' '}
            <span className="font-mono">darwin</span>, <span className="font-mono">linux</span>,{' '}
            <span className="font-mono">win32</span> or <span className="font-mono">other</span>)
            and <span className="text-charcoal font-mono">install_channel</span> (how you installed
            DorkOS: <span className="font-mono">desktop</span>,{' '}
            <span className="font-mono">npm</span>, <span className="font-mono">homebrew</span>,{' '}
            <span className="font-mono">docker</span> or <span className="font-mono">other</span>).
            Crash reports name them whether they come from the server, the Mac and Windows apps or
            the command line.
          </p>
          <TelemetryEventTable />
        </section>

        <section className="space-y-4">
          <h2 className="text-charcoal font-mono text-xl font-semibold">
            Linking analytics to your account
          </h2>
          <p className="text-warm-gray leading-relaxed">
            When you link DorkOS to a DorkOS account while feature-usage events are on, this
            install’s usage data is tied to that account. It follows feature-usage events unless you
            turn it off, and the card says so. On a build from source, it is off unless you or an
            earlier version turned it on. Turn it on or off in Settings › Privacy &amp; data. Only
            the owner can turn it on, on this computer, after confirming it’s them. A stored{' '}
            <span className="font-mono">telemetry.linkAnalyticsToAccount: false</span> stays off
            until you turn it on there. Turning it on sends nothing by itself: the tie starts the
            next time you link this computer, even if it is linked now. Turning off feature-usage
            events, setting <span className="font-mono">DO_NOT_TRACK</span>, or unlinking this
            computer also stops it. When it is on, DorkOS sends this install’s random id with the
            link request. Our analytics then treats your install, your account, and your signed-in
            visits to dorkos.ai (if you allow analytics cookies there) as one record. That record is
            no longer anonymous to us. The link uses a random account id, never your name or email.
            Unlinking stops new links, but it does not undo an earlier one. If you linked while
            feature-usage events were off, nothing is tied, and they stay anonymous until you link
            this computer again.
          </p>
          <p className="text-warm-gray leading-relaxed">
            While linked, each feature-usage event also names this install as a group,{' '}
            <span className="font-mono">$groups: {'{ install: <instanceId> }'}</span>, so we can
            count installs per account. It is the same random id, never a space, team or account id.
            DorkOS also sends <span className="font-mono">$groupidentify</span>, which saves a few
            facts on that install: the operating system, the processor kind, the DorkOS version, how
            DorkOS was installed, and which runtimes are on. Each is one of a fixed list or a plain
            version number. It goes when you first link and again only when one of those changes, at
            most once a day. An install that is not linked never sends either.
          </p>
        </section>

        <section className="space-y-4">
          <h2 className="text-charcoal font-mono text-xl font-semibold">Where the data goes</h2>
          <p className="text-warm-gray leading-relaxed">
            Every channel sends to dorkos.ai. The daily ping and install counts stay in our own
            database. Feature-usage events, crash reports, and AI run summaries are passed on to
            PostHog, the analytics service we use.
          </p>
        </section>

        <section className="space-y-4">
          <h2 className="text-charcoal font-mono text-xl font-semibold">
            How to turn it off (or back on)
          </h2>
          <p className="text-warm-gray leading-relaxed">
            You have three easy ways to turn the anonymous channels off, and any one of them is
            enough:
          </p>
          <ul className="text-warm-gray ml-5 list-disc space-y-1.5 leading-relaxed">
            <li>
              Run <span className="font-mono">dorkos telemetry disable</span> from your terminal.
            </li>
            <li>
              Set the environment variable <span className="font-mono">DO_NOT_TRACK=1</span> (or{' '}
              <span className="font-mono">DORKOS_TELEMETRY_DISABLED=1</span>). This beats your
              config, so it turns every channel off at once. It also stops the update checks.
            </li>
            <li>
              Open <span className="font-mono">Settings › Privacy & data</span>, which has a switch
              for each channel.
            </li>
          </ul>
          <p className="text-warm-gray leading-relaxed">
            You can also edit your config file at{' '}
            <span className="font-mono">~/.dork/config.json</span>:
          </p>
          <pre className="border-warm-gray-light/30 text-charcoal overflow-x-auto rounded-xl border bg-black/[0.03] p-4 text-sm">
            <code>{`{
  "telemetry": {
    "heartbeat": false,       // the daily ping
    "install": false,         // marketplace install counts
    "usage": false,           // feature-usage events
    "errorReporting": false,  // scrubbed crash reports (off by default)
    "aiMetadata": false,      // AI run summaries (off by default)
    "userHasDecided": true
  }
}`}</code>
          </pre>
          <p className="text-warm-gray leading-relaxed">
            Set a value to <span className="font-mono">true</span> to turn a channel on, or{' '}
            <span className="font-mono">false</span> to turn it off. From version 0.169.0, a{' '}
            <span className="font-mono">false</span> always stops that channel. Earlier versions
            ignored the first three until <span className="font-mono">userHasDecided</span> was
            true. If you never made a choice, updating to 0.169.0 clears a{' '}
            <span className="font-mono">false</span> you typed before, because it looks the same as
            the old default. DorkOS tells you again before it sends anything, so set it again after
            the update.
          </p>
        </section>

        <section className="space-y-4">
          <h2 className="text-charcoal font-mono text-xl font-semibold">Deleting what was sent</h2>
          <p className="text-warm-gray leading-relaxed">
            Settings › Privacy & data has a <strong>Forget this install</strong> button. It gives
            this install a new random id and asks us to delete the usage data sent under the old
            one: its usage events, daily pings and install counts. It never deletes feedback you
            sent, and it does not cover crash reports. It sends only the old id, only to dorkos.ai,
            and only when you press it. Deleting can take several days or more. It is not available
            yet for a computer that is or was linked to a DorkOS account.
          </p>
        </section>

        <section className="space-y-4">
          <h2 className="text-charcoal font-mono text-xl font-semibold">
            Requests that are not telemetry
          </h2>
          <p className="text-warm-gray leading-relaxed">
            A few requests are not telemetry. Here is each one and how to stop it:
          </p>
          <ul className="text-warm-gray ml-5 list-disc space-y-1.5 leading-relaxed">
            <li>
              The Mac and Windows apps ask GitHub for updates when they open, about every half hour,
              when you come back to them, and when the computer wakes. Set{' '}
              <span className="font-mono">DORKOS_UPDATE_CHECK_DISABLED=1</span> to stop it;{' '}
              <span className="font-mono">DO_NOT_TRACK=1</span> stops it too. Check for updates
              still asks when you choose it.
            </li>
            <li>
              A font you pick in settings, other than the default Inter or System default, loads
              from Google Fonts.
            </li>
            <li>
              A computer linked to a DorkOS account checks in every 15 minutes with its name,
              platform, and DorkOS version. Unlinking it stops this.
            </li>
            <li>Feedback goes out only when you press Send, with this install’s random id.</li>
          </ul>
          <p className="text-warm-gray leading-relaxed">
            The{' '}
            <Link
              href="/docs/self-hosting/telemetry"
              className="text-charcoal hover:text-brand-orange underline"
            >
              full telemetry guide
            </Link>{' '}
            has the details.
          </p>
        </section>

        <section className="space-y-4">
          <h2 className="text-charcoal font-mono text-xl font-semibold">
            Preview the exact payload
          </h2>
          <p className="text-warm-gray leading-relaxed">
            Set <span className="font-mono">DORKOS_TELEMETRY_DEBUG=1</span> and DorkOS prints the
            exact JSON it would send to your terminal instead of sending it. Nothing goes over the
            network in that mode, so you can read, word for word, what would leave your machine.
          </p>
        </section>

        <section id="each-build" className="scroll-mt-32 space-y-4">
          <h2 className="text-charcoal font-mono text-xl font-semibold">What each build does</h2>
          <p className="text-warm-gray leading-relaxed">
            From version 0.148.0, here is what each kind of install does for someone who has never
            answered:
          </p>
          <div className="border-warm-gray-light/30 overflow-x-auto rounded-xl border">
            <table className="w-full border-collapse text-left text-sm">
              <caption className="sr-only">The anonymous counts by kind of install</caption>
              <thead>
                <tr className="border-warm-gray-light/30 border-b bg-black/[0.03]">
                  <th scope="col" className="text-charcoal p-3 font-semibold">
                    How you got DorkOS
                  </th>
                  <th scope="col" className="text-charcoal p-3 font-semibold">
                    The anonymous counts
                  </th>
                </tr>
              </thead>
              <tbody>
                {BUILD_DEFAULTS.map((row) => (
                  <tr key={row.build} className="border-warm-gray-light/30 border-b last:border-0">
                    <th scope="row" className="text-charcoal p-3 align-top font-medium">
                      {row.build}
                    </th>
                    <td className="text-warm-gray p-3 align-top">{row.counts}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="text-warm-gray ml-5 list-disc space-y-1.5 leading-relaxed">
            <li>
              This covers the three anonymous counts and the account link. Crash reports and AI run
              summaries stay off until you turn them on.
            </li>
            <li>
              In the EU, the EEA, the UK and Switzerland, the card asks rather than tells. It has
              two equal buttons, and nothing sends until you press one. DorkOS guesses your region
              from the language and time zone settings on your computer and in your browser, never
              from your IP address. If it cannot tell, you get the choice too.
            </li>
            <li>
              A server with no browser open decides from its own settings. Most containers report a
              time zone like <span className="font-mono">UTC</span>, which names no region, so most
              Docker installs wait for a choice. An image that installs DorkOS from npm counts as
              npm.
            </li>
            <li>
              A <span className="font-mono">dorkos start</span> with no terminal (no TTY), such as a
              background service or most images built on npm, sends nothing until a later start in a
              terminal prints the notice, or the card shows in the app while you are signed in as
              this computer’s owner. The official Docker image keeps its own rule: the notice in the
              container log counts.
            </li>
            <li>
              A choice you already made is kept. If you said no, you stay off. An upgrade never
              changes your answer. If you never answered, you see the new notice or card first;
              outside the EU, EEA, UK and Switzerland, sharing then starts.
            </li>
            <li>
              The off switches always win, on every build:{' '}
              <span className="font-mono">DO_NOT_TRACK=1</span>,{' '}
              <span className="font-mono">DORKOS_TELEMETRY_DISABLED=1</span>,{' '}
              <span className="font-mono">dorkos telemetry disable</span>,{' '}
              <strong>Turn off sharing</strong> on the card, and Settings › Privacy & data. To ship
              an image with the default off, set{' '}
              <span className="font-mono">DORKOS_TELEMETRY_DEFAULT=off</span>.
            </li>
          </ul>
          <p className="text-warm-gray leading-relaxed">
            Why the builds we publish share by default: with everything off, only a handful of
            installs reported, so we could not tell how many people use DorkOS each week. Builds
            from source stay off, because the people who build from source often read the code
            before they trust it, and forks and test setups would muddy the counts. Your code and
            your chats never reach us as telemetry. They go to the AI service your agents use, and
            to us only if you include them in feedback.
          </p>
        </section>

        <section className="space-y-4">
          <h2 className="text-charcoal font-mono text-xl font-semibold">When this changes</h2>
          <p className="text-warm-gray leading-relaxed">
            DorkOS moves fast. If what the daily ping sends ever changes, we update this page and
            the date at the top before the change ships. No quiet edits.
          </p>
        </section>
      </article>
    </main>
  );
}
