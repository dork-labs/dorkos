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
  'Exactly what DorkOS can send, word for word: off until you turn it on today, how to turn it off, and what changes next.';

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
 * The planned per-build defaults (ADR 261122-133041, proposed), not yet built. "Today"
 * must match `packages/shared/src/telemetry-consent.ts`; change both together.
 */
const COMING_DEFAULTS = [
  {
    build: 'Mac app, or the Windows app (alpha)',
    today: 'Off until you say yes',
    next: 'On, once the app has shown you a card that explains it',
  },
  {
    build: 'npm (npx dorkos, or npm install -g dorkos)',
    today: 'Off until you say yes',
    next: 'On, after a notice in your terminal. Sending starts the next time DorkOS starts',
  },
  {
    build: 'The official Docker image',
    today: 'Off until you say yes',
    next: 'On, after the same notice in the container log. Sending starts on the next start',
  },
  {
    build: 'Built from source: a git checkout, a fork, or an image built from the code',
    today: 'Off until you say yes',
    next: 'Off until you say yes, as today',
  },
];

export default function TelemetryPage() {
  return (
    <main className="mx-auto max-w-3xl px-6 pt-32 pb-24">
      <article className="space-y-8">
        <header className="space-y-2">
          <h1 className="text-charcoal font-mono text-3xl font-bold">Telemetry</h1>
          <p className="text-warm-gray text-lg">Last updated: December 3, 2026</p>
          <p className="text-warm-gray leading-relaxed">
            DorkOS is made by {company.legalName}. Today it sends us no usage data unless you turn
            it on. If you choose to help, you can share a little anonymous data so we can see
            roughly how many people run it. It is anonymous, not personal: no prompts, no code, no
            file paths, no chat content, ever. This page shows the exact data, word for word, and
            how to switch it on or off.
          </p>
          <p className="text-warm-gray leading-relaxed">
            That default is going to change for the builds we publish. Nothing has changed yet.{' '}
            <a href="#coming-soon" className="text-charcoal hover:text-brand-orange underline">
              Coming soon
            </a>{' '}
            explains what will.
          </p>
        </header>

        <section className="border-warm-gray-light/30 space-y-3 rounded-xl border p-6">
          <h2 className="text-charcoal font-mono text-base font-semibold">The short version</h2>
          <ul className="text-warm-gray ml-5 list-disc space-y-1.5 leading-relaxed">
            <li>
              Three anonymous things you can switch on: a daily ping, marketplace install counts,
              and a few named feature-usage events. Today all are off until you do.
            </li>
            <li>
              The first time you run DorkOS, it shows you a notice with the payload below. Today, if
              you do nothing, no usage data is sent.
            </li>
            <li>
              Coming soon: the Mac app, the Windows alpha, npm and the official Docker image will
              share the three anonymous counts by default, after telling you first (or asking first,
              in the EU, EEA, UK and Switzerland). Builds from source stay off.
            </li>
            <li>It is anonymous. No prompts, no code, no file paths, no chat content, ever.</li>
            <li>
              Turn it off any time: run <span className="font-mono">dorkos telemetry disable</span>,
              set <span className="font-mono">DO_NOT_TRACK=1</span>, or use the Privacy and Data tab
              in settings.
            </li>
            <li>
              Crash reports, AI run summaries, and linking analytics to your account are separate
              choices. Each stays off until you turn it on. A bare{' '}
              <span className="font-mono">dorkos telemetry enable</span> turns on every channel,
              crash reports included; add <span className="font-mono">{'--channel <name>'}</span> to
              turn on just one.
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
              link analytics to your account (below).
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
              tasks, and chat connections. Just numbers, never their names or contents.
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
        </section>

        <section className="space-y-4">
          <h2 className="text-charcoal font-mono text-xl font-semibold">
            We tell you before any usage data sends
          </h2>
          <p className="text-warm-gray leading-relaxed">
            The very first time DorkOS starts, it prints a plain notice in its log: what it could
            share, a link to this page, and how to turn it on. Today no usage data is sent on that
            run, or on any run, until you say yes. On top of that, the code holds the three
            anonymous channels shut until the notice has actually been shown, so none of them can
            send before you have seen what it covers. Crash reports and AI run summaries send only
            after you turn them on.
          </p>
        </section>

        <section className="space-y-4">
          <h2 className="text-charcoal font-mono text-xl font-semibold">Marketplace installs</h2>
          <p className="text-warm-gray leading-relaxed">
            The install-count channel is off by default too. Turning it on helps us rank packages
            and spot broken installs. It follows the same no-PII rule and is documented in detail on
            the{' '}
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
              <span className="text-charcoal font-mono">durationMs</span>: how long it took, in
              milliseconds.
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
            This channel is off by default too. Turn it on and DorkOS sends a short list of named
            events, so we can see which features get used and where people get stuck. Each one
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
            to a DorkOS account and chose to link your usage data to it.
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
          </ul>
          <p className="text-warm-gray leading-relaxed">
            Before anything is sent, home directories and full file paths are stripped (so no
            username leaks), and anything that looks like a key, token, or password is redacted. To
            turn it on, use the Privacy and Data tab, run{' '}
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
            runtime, the input and output token counts, how long it took, and what it cost. It
            carries no prompt, no code, no file path, and nothing you or the agent said. It is off
            until you turn it on with <span className="font-mono">telemetry.aiMetadata: true</span>{' '}
            or the Privacy and Data tab.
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
          <TelemetryEventTable />
        </section>

        <section className="space-y-4">
          <h2 className="text-charcoal font-mono text-xl font-semibold">
            Linking analytics to your account (today, a separate opt-in)
          </h2>
          <p className="text-warm-gray leading-relaxed">
            Today, when you link DorkOS to a DorkOS account, a checkbox lets you tie this install’s
            usage data to that account. It is off by default and saved as{' '}
            <span className="font-mono">telemetry.linkAnalyticsToAccount</span>. If you tick it,
            DorkOS sends this install’s random id with the link request. Our analytics then treats
            your install, your account, and your signed-in visits to dorkos.ai (if you allow
            analytics cookies there) as one record. That record is no longer anonymous to us.
          </p>
          <p className="text-warm-gray leading-relaxed">
            On the builds we publish this will change: see{' '}
            <a href="#coming-soon" className="text-charcoal hover:text-brand-orange underline">
              Coming soon
            </a>
            .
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
              Open settings and use the <span className="font-mono">Privacy and Data</span> tab,
              which has a switch for each channel.
            </li>
          </ul>
          <p className="text-warm-gray leading-relaxed">
            You can also edit your config file at{' '}
            <span className="font-mono">~/.dork/config.json</span>:
          </p>
          <pre className="border-warm-gray-light/30 text-charcoal overflow-x-auto rounded-xl border bg-black/[0.03] p-4 text-sm">
            <code>{`{
  "telemetry": {
    "heartbeat": false,       // the daily ping (off by default)
    "install": false,         // marketplace install counts (off by default)
    "usage": false,           // feature-usage events (off by default)
    "errorReporting": false,  // scrubbed crash reports (off by default)
    "aiMetadata": false,      // AI run summaries (off by default)
    "userHasDecided": true
  }
}`}</code>
          </pre>
          <p className="text-warm-gray leading-relaxed">
            Set a value to <span className="font-mono">true</span> to turn a channel on, or{' '}
            <span className="font-mono">false</span> to turn it off. Today every channel defaults to{' '}
            <span className="font-mono">false</span>.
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
              The Mac and Windows apps ask GitHub for updates when they open and every 4 hours. Set{' '}
              <span className="font-mono">DORKOS_UPDATE_CHECK_DISABLED=1</span> to stop it;{' '}
              <span className="font-mono">DO_NOT_TRACK=1</span> stops it too. Check for Updates in
              the app menu still asks when you choose it.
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

        <section id="coming-soon" className="scroll-mt-32 space-y-4">
          <h2 className="text-charcoal font-mono text-xl font-semibold">
            Coming soon: new defaults for the builds we publish
          </h2>
          <p className="text-warm-gray leading-relaxed">
            We plan to change the default for the builds we publish. This is not in any release yet.
            Until it is, everything above holds: nothing sends until you say yes. Here is what each
            kind of install does today, and what it will do:
          </p>
          <div className="border-warm-gray-light/30 overflow-x-auto rounded-xl border">
            <table className="w-full min-w-[36rem] border-collapse text-left text-sm">
              <caption className="sr-only">
                The anonymous counts by kind of install: the default today and the coming default
              </caption>
              <thead>
                <tr className="border-warm-gray-light/30 border-b bg-black/[0.03]">
                  <th scope="col" className="text-charcoal p-3 font-semibold">
                    How you got DorkOS
                  </th>
                  <th scope="col" className="text-charcoal p-3 font-semibold">
                    Today
                  </th>
                  <th scope="col" className="text-charcoal p-3 font-semibold">
                    Coming soon
                  </th>
                </tr>
              </thead>
              <tbody>
                {COMING_DEFAULTS.map((row) => (
                  <tr key={row.build} className="border-warm-gray-light/30 border-b last:border-0">
                    <th scope="row" className="text-charcoal p-3 align-top font-medium">
                      {row.build}
                    </th>
                    <td className="text-warm-gray p-3 align-top">{row.today}</td>
                    <td className="text-warm-gray p-3 align-top">{row.next}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="text-warm-gray ml-5 list-disc space-y-1.5 leading-relaxed">
            <li>
              The change covers the three anonymous counts and the account link: the daily ping,
              install counts, feature-usage events, and linking them to your DorkOS account. Crash
              reports and AI run summaries stay off until you turn them on.
            </li>
            <li>
              In the EU, the EEA, the UK and Switzerland, the card will ask rather than tell. It
              will have two equal buttons, and nothing sends until you press one. DorkOS will guess
              your region from the language and time zone settings on your computer and in your
              browser, never from your IP address. If it cannot tell, you get the choice too.
            </li>
            <li>
              A server with no browser open decides from its own settings. Most containers report a
              time zone like <span className="font-mono">UTC</span>, which names no region, so most
              Docker installs will wait for a choice. An image that installs DorkOS from npm counts
              as npm.
            </li>
            <li>
              A <span className="font-mono">dorkos start</span> with no terminal (no TTY), such as a
              background service or most images built on npm, sends nothing until a later start in a
              terminal prints the notice, or the card shows in the app. The official Docker image
              keeps its own rule: the notice in the container log counts.
            </li>
            <li>
              If this install is linked to a DorkOS account, your counts will be linked to that
              account while sharing is on, with no second switch. The card will say so. The link
              uses a random account id, never your name or email. If your settings already have
              account linking off (the default today), it stays off, and the card shows it
              unchecked. Unlinking stops new links, but it does not undo an earlier one until a way
              to forget this install exists.
            </li>
            <li>
              A choice you already made is kept. If you said no, you stay off. An upgrade never
              changes your answer. If you never answered, you will see the new notice or card first;
              outside the EU, EEA, UK and Switzerland, sharing then starts.
            </li>
            <li>
              The off switches for the counts always win, on every build:{' '}
              <span className="font-mono">DO_NOT_TRACK=1</span>,{' '}
              <span className="font-mono">DORKOS_TELEMETRY_DISABLED=1</span>,{' '}
              <span className="font-mono">dorkos telemetry disable</span>, and the Privacy and Data
              tab in settings.
            </li>
            <li>None of it will ever carry your prompts, code, files or chats.</li>
          </ul>
          <p className="text-warm-gray leading-relaxed">
            Why the change: with everything off by default, only a handful of installs report. We
            cannot tell how many people use DorkOS each week, or whether they get to a first reply
            from an agent. Builds from source stay off, because the people who build from source
            often read the code before they trust it, and forks and test setups would muddy the
            counts. Your code and your chats never reach us as telemetry. They go to the AI service
            your agents use, and to us only if you include them in feedback.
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
