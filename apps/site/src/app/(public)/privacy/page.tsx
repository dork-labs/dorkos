import type { Metadata } from 'next';
import Link from 'next/link';
import { company } from '@dorkos/shared/company';
import { AnalyticsPreferenceControl } from '@/layers/widgets/cookie-consent';
import { siteConfig } from '@/config/site';
import { rssFeedAlternateTypes, twitterFromOpenGraph } from '@/lib/metadata';

const description = 'How DorkOS handles your information and the choices you have.';

export const metadata: Metadata = {
  title: 'Privacy Policy',
  description,
  alternates: { canonical: '/privacy', types: rssFeedAlternateTypes },
  openGraph: {
    title: 'Privacy Policy — DorkOS',
    description,
    url: '/privacy',
    siteName: siteConfig.name,
  },
  twitter: twitterFromOpenGraph({ title: 'Privacy Policy — DorkOS', description }),
};

export default function PrivacyPolicyPage() {
  return (
    <main className="mx-auto max-w-3xl px-6 pt-32 pb-24">
      <article className="space-y-8">
        <header className="space-y-2">
          <h1 className="text-charcoal font-mono text-3xl font-bold">Privacy Policy</h1>
          <p className="text-warm-gray text-lg">Last updated: December 18, 2026</p>
          <p className="text-warm-gray leading-relaxed">
            DorkOS is made by {company.legalName}. When this page says “we,” that is who we mean.
          </p>
        </header>

        <section className="border-warm-gray-light/30 space-y-3 rounded-xl border p-6">
          <h2 className="text-charcoal font-mono text-base font-semibold">The short version</h2>
          <ul className="text-warm-gray ml-5 list-disc space-y-1.5 leading-relaxed">
            <li>
              The DorkOS app runs on your computer. Agents send information to the AI services you
              choose. Optional DorkOS-managed connections also send account actions and selected
              notifications through our servers and Composio. You choose which accounts and agents
              can use them.
            </li>
            <li>
              This website collects almost nothing: your email if you subscribe, plus your name and
              email if you choose to make an account. We also count basic page visits. In the EU and
              UK we ask first with a banner. Everywhere else it is on by default, and you can switch
              it off in one click below. Either way, if you say no we still count you, but
              anonymously, with no cookies.
            </li>
            <li>
              We do not run ads, we do not sell your data, and we do not track you around the web.
            </li>
          </ul>
        </section>

        <section className="space-y-4">
          <h2 className="text-charcoal font-mono text-xl font-semibold">
            The app, website, and hosted services
          </h2>
          <p className="text-warm-gray leading-relaxed">
            DorkOS includes an app you run, this website, and optional hosted services. Each handles
            different information. Connecting an account or turning on notifications can send
            information beyond your computer, as explained below.
          </p>
          <p className="text-warm-gray leading-relaxed">
            If you have a DorkOS Cloud account, the services we run for you under it are covered by
            the{' '}
            <Link href="/cloud/privacy" className="text-charcoal hover:text-brand-orange underline">
              privacy notice for DorkOS Cloud
            </Link>
            .
          </p>
        </section>

        <section className="space-y-4">
          <h2 className="text-charcoal font-mono text-xl font-semibold">
            The DorkOS app: it runs on your machine
          </h2>
          <p className="text-warm-gray leading-relaxed">
            Your installation keeps local files, settings, and session records on your computer. An
            agent sends prompts, code, and other information it needs to the AI service you choose.
            That service handles the information under its own terms and privacy policy.
          </p>
          <p className="text-warm-gray leading-relaxed">
            Information from connected accounts can become part of an agent’s work. For example, an
            email result may be sent to your chosen AI service. A notification sent to a room or
            messaging channel can be visible to other people there. Choose accounts, agents, and
            destinations with this in mind.
          </p>
          <p className="text-warm-gray leading-relaxed">
            Optional usage telemetry is separate from the information needed to run hosted features.
            The settings below control telemetry. They do not disable account access or a
            notification you enabled. The app can share a small daily ping and anonymous marketplace
            install counts so we can see roughly how many people run DorkOS. It sends a random
            install id, the DorkOS version, your platform and chip type, which runtimes you have on,
            whether the tunnel and cloud link are enabled, and rough counts. It never sends your
            prompts, code, file paths, hostname, username, or session content as telemetry.
          </p>
          <p className="text-warm-gray leading-relaxed">
            When feature-usage data is on, the app tells us when it starts, when you start a new
            chat, when you finish or skip setup, and once a day that it is running. If you installed
            with a command copied from this site, that command may carry a short random install tag.
            Your computer keeps the tag either way. It leaves only with the setup event, and only if
            feature-usage data is on.
          </p>
          <p className="text-warm-gray leading-relaxed">
            Crash reports and AI run summaries (the model, token counts, time, and cost of each
            agent turn) are separate choices, each off until you turn it on. Feature-usage events,
            crash reports, and AI run summaries go to dorkos.ai, which passes them to PostHog, our
            analytics service. The daily ping and install counts stay in our own database. Every
            channel carries the same random install id.
          </p>
          <p className="text-warm-gray leading-relaxed">
            If you send feedback from the app, it carries your message, anything you chose to
            include (such as a picture or recent chat messages), and the same install id.
          </p>
          <p className="text-warm-gray leading-relaxed">
            From version 0.148.0, the Mac app, the Windows alpha, npm and the official Docker image
            share the daily ping, install counts and feature-usage data by default, after a notice
            or a card tells you first. In the EU, the EEA, the UK and Switzerland, or when DorkOS
            can’t tell where you are, nothing is sent until you choose. Builds from source send
            nothing unless you say yes. If this install is linked to a DorkOS account, that data is
            tied to your account from the next time you link, while sharing is on, unless your
            settings already have account linking off. A choice you already made is kept. You can
            turn the anonymous counts off any time: run{' '}
            <span className="font-mono">dorkos telemetry disable</span>, set the environment
            variable <span className="font-mono">DO_NOT_TRACK=1</span> (which turns off every
            channel), press Turn off sharing on the card, or use the Privacy and Data tab in
            settings. Crash reports and AI run summaries are separate choices, each off until you
            turn it on. The{' '}
            <Link href="/telemetry" className="text-charcoal hover:text-brand-orange underline">
              telemetry page
            </Link>{' '}
            shows the exact payload, word for word, and what each kind of install does.
          </p>
        </section>

        <section className="space-y-4">
          <h2 className="text-charcoal font-mono text-xl font-semibold">
            Optional DorkOS-managed connections
          </h2>
          <p className="text-warm-gray leading-relaxed">
            You can choose DorkOS-managed access when connecting a supported service. DorkOS uses
            Composio to link your service account and carry out approved actions. Composio holds the
            service account’s login access in its vault. Our servers hold the project key used to
            make those requests. Agents do not receive those credentials.
          </p>
          <p className="text-warm-gray leading-relaxed">
            Some supported services ask for account details such as an API key or password. You
            enter them on a secure form on dorkos.ai. Our servers pass these details to Composio
            without saving them. Agents and local DorkOS installations never receive them.
          </p>
          <p className="text-warm-gray leading-relaxed">
            When an agent uses this access, the action’s inputs pass through our servers and
            Composio to the connected service. The result returns through the same path. Inputs and
            results can include email text, documents, task details, or other information needed for
            that action.
          </p>
          <p className="text-warm-gray leading-relaxed">
            We store records needed to connect the right account and enforce your choices. These
            include your DorkOS account and linked installation, connected service references, agent
            access, and notification settings. We also record action names, request identifiers,
            status, timing, and usage information. Action receipts do not store an action’s input or
            result content.
          </p>
          <p className="text-warm-gray leading-relaxed">
            You choose which agents can perform approved actions. Receiving notifications requires a
            separate choice of activity and destination. Granting action access does not also grant
            notification access.
          </p>
        </section>

        <section className="space-y-4">
          <h2 className="text-charcoal font-mono text-xl font-semibold">
            Notification content and retention
          </h2>
          <p className="text-warm-gray leading-relaxed">
            For managed notifications, Composio sends selected account activity to our servers. We
            keep an encrypted delivery copy so your linked installation can collect it later. Our
            service can decrypt that copy to deliver it. This encryption does not hide the content
            from DorkOS.
          </p>
          <p className="text-warm-gray leading-relaxed">
            The delivery window ends seven days after our servers receive the event. Retries and
            transfer to your installation do not restart that window. We clear the hosted content
            sooner when your installation confirms it has stored the event. That confirmation does
            not mean an agent has acted on it or a person has read it.
          </p>
          <p className="text-warm-gray leading-relaxed">
            Your installation keeps its own protected delivery copy until delivery is recorded,
            cancelled, or the original window ends. Clearing a delivery copy does not erase a
            message already delivered to an agent, room, messaging service, or AI service.
          </p>
          <p className="text-warm-gray leading-relaxed">
            Scheduled cleanup clears expired content in bounded batches, so an outage or backlog can
            delay physical deletion. Expired content cannot start a new delivery. We keep separate
            event identifiers and delivery status for a 30-day cleanup window to prevent duplicate
            processing.
          </p>
        </section>

        <section className="space-y-4">
          <h2 className="text-charcoal font-mono text-xl font-semibold">
            Using your own service account
          </h2>
          <p className="text-warm-gray leading-relaxed">
            If you use your own Composio project, your installation contacts Composio directly.
            DorkOS hosting does not carry those account actions or buffer those direct
            notifications. Composio and the connected service still handle the information. Your
            local setup holds the project key and notification signing secret.
          </p>
          <p className="text-warm-gray leading-relaxed">
            Other service routes can have different data paths. Review their setup and the service’s
            privacy policy before granting access. Ordinary Slack and Telegram conversations use
            your Messaging setup; account notifications have separate permissions.
          </p>
        </section>

        <section className="space-y-4">
          <h2 className="text-charcoal font-mono text-xl font-semibold">
            Stopping access and deleting data
          </h2>
          <p className="text-warm-gray leading-relaxed">
            You can remove an agent’s access, remove a notification, or disconnect an account in the
            app. These choices stop new authorized use once the relevant change takes effect. An
            installation that is offline may need to reconnect to receive a hosted permission
            change. A request already sent to another service cannot be recalled.
          </p>
          <p className="text-warm-gray leading-relaxed">
            Disconnecting asks Composio to remove the linked account. Cleanup can remain pending if
            a service is unavailable or the required access has been revoked. Removing one
            notification does not remove another notification that shares the same service setup.
          </p>
          <p className="text-warm-gray leading-relaxed">
            Removing access does not erase every record. DorkOS can retain account history, usage
            records, security records, and temporary delivery records. It does not erase messages
            already delivered or records held by Composio, your connected service, or your AI
            service. Use those services’ controls for their records.
          </p>
          <p className="text-warm-gray leading-relaxed">
            To delete the anonymous usage data an install sent, press{' '}
            <strong>Forget this install</strong> in Settings › Privacy &amp; data. It gives the
            install a new random id and asks us to delete what the old one sent. It sends only the
            old id, and only when you press it. It never deletes feedback you sent, and it does not
            cover crash reports. Deleting can take several days or more. It is not available yet for
            a computer that is or was linked to a DorkOS account; deleting the account removes that
            data.
          </p>
        </section>

        <section className="space-y-4">
          <h2 className="text-charcoal font-mono text-xl font-semibold">
            The website: what we collect
          </h2>

          <div className="space-y-3">
            <h3 className="text-charcoal text-lg font-medium">
              If you subscribe to the newsletter
            </h3>
            <p className="text-warm-gray leading-relaxed">
              We ask for your email address and nothing else. We send one confirmation email, and
              you are only subscribed after you click the link inside it. We keep your email so we
              can send you release notes, about twice a month. One click unsubscribes you. Your
              email lives in our database and in Resend, the service that delivers the emails.
            </p>
          </div>

          <div className="space-y-3">
            <h3 className="text-charcoal text-lg font-medium">If you create a DorkOS account</h3>
            <p className="text-warm-gray leading-relaxed">
              An account is optional. You only need one to link a device or use signed-in features.
            </p>
            <ul className="text-warm-gray ml-5 list-disc space-y-1.5 leading-relaxed">
              <li>
                We collect your name, email, and password. Your password is stored scrambled
                (hashed), never as plain text. You can also sign in with GitHub or Google instead.
              </li>
              <li>
                While you are signed in, we keep a session. For security, that session record
                includes your IP address and browser type.
              </li>
              <li>
                If you link a device, we save its name, operating system, and DorkOS version so you
                can see and manage your linked devices.
              </li>
              <li>
                If analytics is on and you are signed in, we tie your website activity to a random
                account ID (never your name or email) so we can see how signed-in people use DorkOS.
                If analytics is off, we do not.
              </li>
              <li>
                When you link a device, its usage data can be linked to your account. On the builds
                we publish, it follows your sharing choice, unless your settings already have
                account linking off; on a build from source, it is off unless you or an earlier
                version turned it on. Turn it on or off in Settings › Privacy &amp; data. Turning it
                back on takes effect the next time you link the device. Turning off usage sharing or
                unlinking the device also stops it. Unlinking stops new links, but it does not undo
                an earlier one. When it is on, the device’s usage data, your account, and your
                signed-in website activity become one analytics record.
              </li>
              <li>
                You can delete your account from your account page. This removes the account and its
                active hosted account-access data. Required security and audit records, temporary
                cleanup records, and records held by other services can remain. We also ask PostHog
                to erase the analytics record tied to your account.
              </li>
            </ul>
          </div>

          <div className="space-y-3">
            <h3 className="text-charcoal text-lg font-medium">
              When you install from the Marketplace
            </h3>
            <p className="text-warm-gray leading-relaxed">
              If you turn on install counts in the app, we count installs so we can show how popular
              a package is. We record the package name, whether the install worked, how long it
              took, and your install’s random id, the same one every app channel uses.
            </p>
            <p className="text-warm-gray leading-relaxed">
              We do not record your name, IP address, username, computer name, or which folder you
              installed into. The count is anonymous unless you link the device’s usage data to your
              account.
            </p>
          </div>

          <div className="space-y-3">
            <h3 className="text-charcoal text-lg font-medium">What about analytics and cookies?</h3>
            <p className="text-warm-gray leading-relaxed">
              We use PostHog, a privacy-friendly analytics tool, to understand how the website is
              used. We count page visits, desktop app downloads, and a few clicks, like copying the
              install command. When you open the marketplace, the visit event notes whether a search
              was active and roughly how many packages matched, not the search words. If a page
              breaks, we record the error type and where in our code it happened, never the error
              text. Page addresses are recorded without their search words. There is no recording of
              your screen, and we do not log what you type, with one exception: when you sign up for
              the newsletter, the signup event notes your email’s domain (like gmail.com), never the
              rest of the address. We do not use tracking that follows you to other sites. If you
              allow analytics cookies, PostHog also sees your IP address and uses it to estimate
              your approximate location, such as your country and city.
            </p>
            <p className="text-warm-gray leading-relaxed">
              How we ask depends on where you are. In the EU, the EEA, the UK, and Switzerland, we
              show a banner and count nothing with cookies until you accept. Everywhere else,
              analytics is on by default, and you can turn it off with the switch below or from the
              banner if you see one.
            </p>
            <p className="text-warm-gray leading-relaxed">
              Here is the honest part: if you decline, ignore the banner, or turn analytics off, we
              still count your visit, but anonymously. No cookies, no stored ID, and no way to
              connect today’s visit to tomorrow’s. We use a privacy-preserving code that is
              reshuffled every day, so the count cannot be traced back to you. We also honor your
              browser’s Do Not Track and Global Privacy Control signals: if either is on, the cookie
              version stays off automatically.
            </p>
            <p className="text-warm-gray leading-relaxed">
              When you open a desktop app download link, our server counts it: which app (Mac or
              Windows), whether a build was ready, the name of the site that sent you (never the
              page), and a campaign tag if the link had one. Each count carries a random one-time
              ID, no cookie, and not your IP address. If Do Not Track or Global Privacy Control is
              on, we do not count it at all.
            </p>

            <p className="text-warm-gray leading-relaxed">
              If analytics cookies are on when you copy the one-line installer or the{' '}
              <span className="font-mono">npx</span> command, the copied command ends with a short
              install tag, like <span className="font-mono">--ref=k3j4mnb8x2qa.hn</span>. The tag is
              new for each copy. It holds a random code and, if the link that brought you had one,
              its campaign tag. We record the same tag with your copy. If you later turn on
              feature-usage data in the app, we can count how many copies led to an install by
              matching the tag. Matching the tag ties that one copy to that one install. The tag on
              its own does not merge your website visits with the app or with an account; linking
              usage data to your account, above, does. Your name, email, and IP address are never
              part of it. Without analytics cookies, or with Do Not Track or Global Privacy Control
              on, the command you copy has no tag. The desktop downloads and{' '}
              <span className="font-mono">npm install -g</span> never carry one.
            </p>

            <AnalyticsPreferenceControl />

            <p className="text-warm-gray leading-relaxed">
              The cookies we set are the basic ones: a login cookie if you sign in, a small cookie
              that remembers UI preferences like whether a sidebar is open, and the analytics cookie
              only if you have it on. We do not use ad cookies, and we do not sell cookie data. Our{' '}
              <Link href="/cookies" className="text-charcoal hover:text-brand-orange underline">
                Cookie Policy
              </Link>{' '}
              has the full list.
            </p>
          </div>
        </section>

        <section className="space-y-4">
          <h2 className="text-charcoal font-mono text-xl font-semibold">What we never do</h2>
          <ul className="text-warm-gray ml-5 list-disc space-y-1.5 leading-relaxed">
            <li>We never sell your data.</li>
            <li>We never run ads.</li>
            <li>We never track you across other websites.</li>
            <li>
              Your installation does not upload its whole session history or codebase to us for
              managed connections. Our hosted service processes the action and notification content
              described above when you use it.
            </li>
          </ul>
        </section>

        <section className="space-y-4">
          <h2 className="text-charcoal font-mono text-xl font-semibold">Other services</h2>
          <p className="text-warm-gray leading-relaxed">
            Composio, each connected service, and the AI service you choose have their own terms and
            privacy practices. Their retention, deletion, and model-training rules can differ. This
            policy does not promise that another service deletes its logs or never uses data for
            training.
          </p>
        </section>

        <section className="space-y-4">
          <h2 className="text-charcoal font-mono text-xl font-semibold">Your choices</h2>
          <ul className="text-warm-gray ml-5 list-disc space-y-1.5 leading-relaxed">
            <li>Turn cookie-based analytics off (or on) with the switch above, any time.</li>
            <li>Unsubscribe from any email with one click.</li>
            <li>
              Delete your account from your account page, subject to the retention limits above.
            </li>
            <li>
              Email us to ask what we hold or to have it removed:{' '}
              <a
                href={`mailto:${company.emails.contact}`}
                className="text-charcoal hover:text-brand-orange underline"
              >
                {company.emails.contact}
              </a>
              .
            </li>
          </ul>
        </section>

        <section className="space-y-4">
          <h2 className="text-charcoal font-mono text-xl font-semibold">Kids</h2>
          <p className="text-warm-gray leading-relaxed">
            DorkOS is a tool for developers. It is not meant for children under 13, and we do not
            knowingly collect their information.
          </p>
        </section>

        <section className="space-y-4">
          <h2 className="text-charcoal font-mono text-xl font-semibold">When this changes</h2>
          <p className="text-warm-gray leading-relaxed">
            When we update this page, we will change the date at the top. If it is a big change, we
            will say so clearly. No quiet edits.
          </p>
        </section>

        <section className="space-y-4">
          <h2 className="text-charcoal font-mono text-xl font-semibold">Contact</h2>
          <p className="text-warm-gray leading-relaxed">
            Questions about your privacy? Email us at{' '}
            <a
              href={`mailto:${company.emails.contact}`}
              className="text-charcoal hover:text-brand-orange underline"
            >
              {company.emails.contact}
            </a>
            .
          </p>
        </section>
      </article>
    </main>
  );
}
