import type { Metadata } from 'next';
import Link from 'next/link';
import { company, formatCompanyAddress } from '@dorkos/shared/company';
import { siteConfig } from '@/config/site';
import { rssFeedAlternateTypes, twitterFromOpenGraph } from '@/lib/metadata';
import { LINK, List, P, RetentionTable, Section, Sub, Support } from './_notice/parts';

/*
 * The text below is the approved DorkOS Cloud privacy notice, published as
 * written. Only the company's name, address and support address are filled
 * in, and they come from `@dorkos/shared/company`, never typed here. Change the
 * wording only with the operator's approval: every sentence is a promise about
 * what the service does.
 */

const description =
  'What DorkOS Cloud keeps about you, why, for how long, who else handles it, and what you can do about it.';

/** The date shown at the top; each version carries its own. Set to the publish day at merge. */
const LAST_UPDATED = 'December 23, 2026';

export const metadata: Metadata = {
  title: 'Privacy notice for DorkOS Cloud',
  description,
  alternates: { canonical: '/cloud/privacy', types: rssFeedAlternateTypes },
  openGraph: {
    title: 'Privacy notice for DorkOS Cloud — DorkOS',
    description,
    url: '/cloud/privacy',
    siteName: siteConfig.name,
  },
  twitter: twitterFromOpenGraph({ title: 'Privacy notice for DorkOS Cloud — DorkOS', description }),
};

export default function CloudPrivacyPage() {
  return (
    <main className="mx-auto max-w-3xl px-6 pt-32 pb-24">
      <article className="space-y-8">
        <header className="space-y-2">
          <h1 className="text-charcoal font-mono text-3xl font-bold">
            Privacy notice for DorkOS Cloud
          </h1>
          <p className="text-warm-gray text-lg">Last updated: {LAST_UPDATED}</p>
        </header>

        <P>
          This page is about <strong>DorkOS Cloud</strong>: the services {company.legalName} runs
          for you when you have a DorkOS Cloud account. It says what we keep about you, why, for how
          long, who else handles it, and what you can do about it.
        </P>
        <P>
          <strong>The free DorkOS app and the dorkos.ai website</strong> are covered by the{' '}
          <Link href="/privacy" className={LINK}>
            DorkOS privacy policy
          </Link>
          . The app runs on your own computer, and we do not see what you do in it.
        </P>

        <section className="border-warm-gray-light/30 space-y-3 rounded-xl border p-6">
          <h2 className="text-charcoal font-mono text-base font-semibold">The short version</h2>
          <List>
            <li>
              We keep what we need to run your account, bill you correctly and keep the service
              safe.
            </li>
            <li>
              <strong>We never keep what you say to an AI model</strong> through DorkOS Cloud, or
              what it says back. We keep counts, times and costs.
            </li>
            <li>We do not sell anything about you, and we do not use it for advertising.</li>
            <li>
              You can download your account data and delete your account from your account page.
            </li>
            <li>DorkOS Cloud is for adults (18 or older) in the United States.</li>
          </List>
        </section>

        <Section title="What we keep, and why">
          <Sub title="Your account">
            <List>
              <li>
                <strong>Your name, email address and profile picture</strong>, if you add one. So
                you can sign in and we can write to you.
              </li>
              <li>
                <strong>Your password</strong>, stored only as a scrambled hash we cannot reverse.
                Or, if you sign in with <strong>Google or GitHub</strong>, the link to that account
                and the sign-in tokens that provider gives us. Or, if you add a{' '}
                <strong>passkey</strong>, its public key, the name you gave it, and technical
                details such as what kind of device made it.
              </li>
              <li>
                <strong>A record of each change to how you sign in</strong>, including an earlier
                email address. So you can undo a change that was not you.
              </li>
              <li>
                <strong>Two-step sign-in settings</strong>, if you turn it on. The secret and backup
                codes are stored encrypted.
              </li>
              <li>
                <strong>Your sign-in sessions</strong>, with the IP address (your internet address)
                and browser each one started from. So you stay signed in, and so you and we can spot
                a sign-in that was not you.
              </li>
              <li>
                <strong>Sign-in attempts</strong>, counted by IP address, to slow down anyone
                guessing passwords. We keep only the latest count for each address.
              </li>
              <li>
                <strong>API keys</strong> your computers use to reach DorkOS Cloud, stored as
                hashes, with the first few characters so you can tell them apart, and when each was
                last used.
              </li>
              <li>
                <strong>Keys you make for outside agents</strong>, stored as hashes, with the label
                you gave each one, its last four characters so you can match it to your agent, when
                it was made and last used (by day), and when it ends.
              </li>
            </List>
          </Sub>

          <Sub title="The computers you link">
            <P>
              When you link a computer running DorkOS to your account, we keep the name you give it,
              its operating system, its DorkOS version, and when it last checked in. So you can see
              and remove your computers, and so we can unlink one that has gone quiet. We do not
              keep anything about the files or projects on it.
            </P>
          </Sub>

          <Sub title="Early access">
            <List>
              <li>
                <strong>An invitation.</strong> If we invite you to the DorkOS Cloud preview, we
                keep the email address we invited while the invitation is open. If it ends unused,
                or we withdraw it, we delete the address 30 days later. If you accept it, the record
                stays with your account.
              </li>
              <li>
                <strong>Your request.</strong> If you ask for early access, we keep the request,
                when you made it, and the note you wrote, if any. Only the people who run the
                preview read the note.
              </li>
            </List>
          </Sub>

          <Sub title="Billing and credits">
            <List>
              <li>
                <strong>Your plan, your subscription and your credit balance</strong>, and a ledger
                of every charge, credit and refund. So you are billed correctly, and so we can
                answer a question about a bill.
              </li>
              <li>
                <strong>Usage numbers</strong> that turn into charges: how much AI-model use and
                community storage each account used, and when.
              </li>
              <li>
                <strong>Stripe handles your payment details.</strong> Your card number goes to
                Stripe, not to us. When you pay, Stripe asks for your name and billing address.
                Before a purchase, we check that the billing address Stripe already holds for you,
                if there is one, is in the United States; on a first purchase we rely on your
                statement that you are. We keep Stripe’s ids for you, and copies of the messages
                Stripe sends us about your payments. Those can include your name, email address,
                phone number, billing and shipping address, tax id, your card’s brand, last four
                digits and expiry date, the name on the card or bank account and your bank’s
                details, links to your invoices and receipts, the amounts, and, when you set up a
                way to pay, the IP address and browser you did it from.
              </li>
              <li>
                <strong>Invitations.</strong> If you invite someone to your organization, we keep
                their email address with the invitation.
              </li>
            </List>
          </Sub>

          <Sub title="AI models through DorkOS Cloud">
            <P>
              When your agents use AI models through DorkOS Cloud, your prompt goes from your
              computer through our server to the AI provider, and the answer comes back the same
              way. <strong>We pass it through. We do not store or log it.</strong>
            </P>
            <P>
              What we keep about each request is: which account sent it, which model and provider it
              used, how many tokens (pieces of text) went in and came out, what it cost, and when it
              started and ended. Each session’s access key also records which of your computers it
              was made for. While a request is running, we keep a short fingerprint of the start of
              the conversation (a one-way code that cannot be turned back into text). We delete it
              when the request is closed. A request that is abandoned and never closed keeps it.
            </P>
            <P>
              When a request arrives without a valid key, we count it against the IP address
              (internet address) it came from, so nobody can hammer the service. We delete those
              counts after about an hour.
            </P>
            <P>
              The AI provider that runs the model receives the prompt and the answer, because that
              is how it answers you. Our model supplier sees an id for your account, never your name
              or email, and we remove any user id your app adds before the request leaves us.{' '}
              <strong>
                We instruct our model supplier not to keep your prompts and answers and not to train
                on them
              </strong>
              , and to pass them only to model companies that agree to the same.
            </P>
          </Sub>

          <Sub title="Managed connections">
            <P>
              When you connect an app (such as your email or calendar) through a managed connection,
              the sign-in for that app is held by <strong>Composio</strong>, the company that runs
              the connections. We do not hold that app’s password or tokens.
            </P>
            <P>
              We keep which app you connected, from which computer, the label you gave it,
              Composio’s id for the connection, and its status. If you ask for events, we keep the
              filter you set. Each time an agent uses a connection we keep a receipt: which agent,
              which action, when, and whether it worked.{' '}
              <strong>We do not keep what the agent sent or what came back.</strong> If you
              disconnect a connection, we keep its record, marked as disconnected, until you delete
              your account.
            </P>
            <P>
              If you ask for events from a connected app (for example, “tell my agent when an email
              arrives”), we hold the event’s text, encrypted, until your computer collects it, and
              for <strong>no more than 7 days</strong>. We keep a note that the event happened,
              without its text, for 30 days.
            </P>
          </Sub>

          <Sub title="Hosted communities">
            <P>
              For a community you run on Spaces, DorkOS Cloud keeps numbers and dates (how much
              storage, how many people and agents, when the last post was, any hold), never what
              anyone said in it.
            </P>
          </Sub>

          <Sub title="Signing in to a community with your DorkOS account">
            <P>
              The first time you sign in to a community on Spaces with your DorkOS account, we show
              you what Spaces will receive and ask you to allow it. If you allow it, we keep a
              record of that and do not ask again. You cannot withdraw it on its own yet; it is
              deleted with your account. Each time you sign in, we tell Spaces your name, your email
              address, a link to your profile picture if you have one, that your email address is
              confirmed, and an id for you that is made only for Spaces and is not your account id.
              We do this only for a confirmed email address. Signing out of a community does not
              sign you out of DorkOS Cloud.
            </P>
          </Sub>

          <Sub title="Pages you publish, and the people who open them">
            <P>
              When you publish a page with DorkOS Publish, we keep its files, its title and who may
              open it: the email addresses and whole domains you let in, and a password if you set
              one (only a scrambled form of it, never the password).
            </P>
            <P>
              When someone asks to open a page by email, we keep their email address with the
              one-time link we send them, and, once they open the page, with a pass that lets them
              back in for a short while. We send the link through <strong>Resend</strong>. We send a
              link to open a page only to an address someone types on that page, and only when they
              ask for one; adding an address to a page’s list sends nothing. Every such email to
              someone on a list has a link to stop them, for that page or for every page, and we
              keep that link with a one-way code of their address. We keep a list of who opened each
              page and when, so that you, the page’s owner, can see who read it. Nobody else can see
              that list. When someone opens a page with its password, or with its link when anyone
              with the link may open it, the list of who opened the page doesn’t name them. We
              record only that the page was opened, and when.
            </P>
            <P>
              To stop the email form being misused, we count requests by IP address and by a one-way
              code of the email address, never the address itself.
            </P>
            <P>
              When you delete your DorkOS Cloud account, your pages stop being shown straight away,
              and we delete them 7 days later. We delete every email address on your pages’ lists
              and in their lists of who opened them, and every place your account’s email address
              appears on other people’s pages. If an address bounces, its owner marks our email as
              spam, or they ask us to stop all our email, we keep a one-way code of it, so we never
              email it again. If they ask us to stop email about one page, we keep a one-way code of
              it for that page until the page is deleted. Someone who opened a page by email can ask
              us, at <Support />, to delete the links, passes and opens that name their address.
            </P>
          </Sub>

          <Sub title="Keeping the service safe">
            <P>
              To stop fraud and runaway spending, we keep counts about each account, such as how
              many payments have settled and how much it spent each day. When usage looks like
              abuse, we record a signal with ids, counts and times. Never the content of a request.
            </P>
          </Sub>

          <Sub title="What you told us about yourself">
            <P>
              <strong>Your statement that you are 18 or older and in the United States</strong>,
              with the date and the version of the wording. We ask for it before you buy anything,
              start a community or ask for early access. We do not record your IP address or browser
              with it. When you delete your account, the statement is deleted with it; the log of
              what happened to your account keeps only that you made one, and which wording.
            </P>
          </Sub>

          <Sub title="Records of what happened to your account">
            <P>
              We keep a log of important actions on accounts: a sign-in setting changed, an account
              deleted, an action by one of our staff. Each entry says who did what, to which
              account, and when. It is how we can show what happened if something goes wrong.
            </P>
          </Sub>

          <Sub title="Emails">
            <P>
              We send email through <strong>Resend</strong>, for example: account emails (confirming
              your address, resetting your password, confirming a deletion, two-step sign-in),
              security notices when how you sign in changes or other devices are signed out, a note
              when your data download is ready, notices about a linked computer about to be unlinked
              or a key about to expire, notices about your pages, your managed connections and your
              communities, a notice when your credit for community storage runs out, notices about
              plan changes we grant you, early-access invitations, and one email when paid plans
              open if you asked for early access. Resend handles your address and the email itself.
            </P>
          </Sub>

          <Sub title="Technical logs">
            <P>
              Our server writes logs to find faults. They record the kind of request, the path and
              the type of error. We built them to leave out request bodies, email addresses and
              keys.
            </P>
          </Sub>

          <Sub title="Usage statistics">
            <P>
              Our servers send <strong>PostHog</strong> a short note when certain things happen in
              your account, so we can see which parts of DorkOS Cloud people use. The notes come
              from our servers, not from your browser, and are linked to your account by its account
              number, a code we make up, not your email address.
            </P>
            <P>
              A note says what happened and a few broad facts about it: your account was created,
              you linked a computer, you made a space, you invited someone to an organization, a
              plan started, changed or ended, you allowed a managed connection, or you opened a chat
              on your computer from your hub. The facts are kinds and ranges: the plan, a range of
              seats, members or agents rather than the exact number, a price range rather than the
              price, which app a connection is for and what it may do, and the month an organization
              was made. Your organization and each space are counted under a scrambled code we make
              from their ids with a secret key, different for each organization, so PostHog cannot
              tell which ones they are.
            </P>
            <P>
              The notes never hold your name or email address, anything you or your agents write or
              say, card or payment details or our payment company’s references for your billing, or
              the names or addresses of your spaces or computers. They hold no IP address of yours:
              our servers send them, so the only address PostHog sees is our server’s.
            </P>
            <P>
              There is no setting to turn these notes off while you have an account. Deleting your
              account stops them, and we ask PostHog to delete them (below).
            </P>
          </Sub>

          <Sub title="Error reports">
            <P>
              When something goes wrong in DorkOS Cloud or on these account pages, we send a report
              of the error to PostHog. A report holds the kind of error, its message and where in
              our code it happened, with addresses, keys, codes and other identifiers taken out. It
              also holds the page or API path, without anything after the “?”, and a request number
              you can quote to us. It holds no IP address of yours: our servers send it, so the only
              address PostHog sees is our server’s. It holds no account id, name or email, and it
              isn’t linked to your usage statistics. PostHog keeps error reports until its own
              retention period ends; because a report names no account, deleting your account does
              not remove it (see How long we keep it).
            </P>
          </Sub>

          <Sub title="Cookies">
            <P>
              The DorkOS Cloud account pages use cookies only to sign you in, keep you signed in,
              finish a two-step sign-in or an email confirmation, and complete a managed
              connection’s sign-in. They have no analytics, no advertising and no tracking scripts.
            </P>
          </Sub>
        </Section>

        <Section title="What we never keep">
          <List>
            <li>What you or your agents say to an AI model, or what it says back.</li>
            <li>
              What an agent sends or receives through a managed connection, apart from event text
              waiting for your computer, as above.
            </li>
            <li>Your card number.</li>
            <li>Anything inside a hosted community’s messages or files.</li>
          </List>
        </Section>

        <Section title="Who else handles it">
          <P>
            We use a small number of companies to run DorkOS Cloud: to host the servers and
            database, send email, take payments, run AI models and run managed connections. This
            notice names the ones you deal with most: Fly.io runs our servers, Stripe takes
            payments, Resend sends email, Composio runs managed connections, and PostHog keeps our
            usage statistics and error reports. Each one handles your data only to provide its
            service to us. Write to us at <Support /> for the full list, what each one handles and
            where.
          </P>
          <P>
            We also share information when the law requires it, for example to answer a valid legal
            order, and to protect people from harm. We give it only to US authorities through US
            legal process, except in an emergency where someone is in danger.
          </P>
          <P>
            <strong>
              We do not sell your personal information, and we do not share it for advertising.
            </strong>{' '}
            If the company or the service is ever sold, your information would go with it, under the
            same promises.
          </P>
        </Section>

        <Section title="How long we keep it">
          <RetentionTable />
        </Section>

        <Section title="Your rights and how to use them">
          <P>You can do most of this yourself, from your DorkOS Cloud account page:</P>
          <List>
            <li>
              <strong>Download your data.</strong> The export gives you your account details, your
              sign-in methods, your API keys (never the keys themselves), your linked computers, and
              the log of what happened to your account. For anything it leaves out, such as your
              billing records or your statement that you are 18 or older and in the United States,
              write to us.
            </li>
            <li>
              <strong>Correct it.</strong> Write to us, and we will fix your name or email address.
            </li>
            <li>
              <strong>Delete your account.</strong> You confirm it by email. Then we:
              <ul className="mt-1.5 ml-5 list-[circle] space-y-1.5">
                <li>delete your account, sign-ins, sessions, linked computers and API keys;</li>
                <li>
                  end any subscription straight away (payments are not refunded, as the{' '}
                  <Link href="/cloud/terms" className={LINK}>
                    Terms for DorkOS Cloud
                  </Link>{' '}
                  say);
                </li>
                <li>
                  remove your name, email, phone and address from your Stripe record and detach your
                  cards; Stripe keeps its invoices, as the law requires;
                </li>
                <li>
                  keep the ledger and billing records for at least 7 years. The ledger stops naming
                  you. Copies of Stripe’s messages about past payments carry the details they were
                  sent with until those details are removed, 90 days after each message arrived;
                </li>
                <li>
                  ask PostHog to delete your usage statistics, and ask again a little later to catch
                  any still on their way;
                </li>
                <li>keep the log of actions on your account, by id only, for 1 year.</li>
              </ul>
              <span className="mt-1.5 block">
                If you are the only owner of an organization other people belong to, or still own a
                hosted community, we ask you to hand it on first.
              </span>
            </li>
          </List>
          <P>
            You may also have rights under your state’s law, such as the right to know what we hold,
            to have it deleted or corrected, and to not be treated differently for asking. We give
            these to every account holder, wherever they live in the United States. Write to us to
            use them. We may ask you to confirm the request from the email address on the account,
            so nobody else can use your rights. Someone you authorize can ask for you, with your
            written permission. If we say no, you can ask us to look again by replying, and we will
            tell you why. Where a law sets a deadline for our answer, we meet it.
          </P>
        </Section>

        <Section title="How we protect it">
          <List>
            <li>Every connection to DorkOS Cloud uses HTTPS (an encrypted connection).</li>
            <li>
              Passwords and the secret part of API keys are stored only as hashes. Two-step sign-in
              secrets and waiting event text are encrypted.
            </li>
            <li>
              Hosted communities run on separate servers, with a separate database and separate
              keys.
            </li>
          </List>
          <P>
            No system is perfectly secure, and we do not claim a security certification. If a breach
            affects your personal data, we tell you as the law requires.
          </P>
        </Section>

        <Section title="Age">
          <P>
            <strong>DorkOS Cloud is for adults, 18 or older.</strong> We do not knowingly collect
            anything about anyone under 18. If we learn that an account belongs to someone under 18,
            we delete it.
          </P>
        </Section>

        <Section title="Where your data is">
          <P>
            DorkOS Cloud is offered to people in the United States, and it runs in the United
            States. If you use it from somewhere else, your data is mostly stored and handled in the
            United States. Some of the companies that handle data for us, such as the companies that
            run AI models, may handle it elsewhere; write to us to ask where each one is.
          </P>
        </Section>

        <Section title="Who is responsible">
          <P>
            <strong>{company.legalName}</strong>, a {company.entityType} organized in{' '}
            {company.jurisdiction}, runs DorkOS Cloud and decides how your DorkOS Cloud data is
            used. {formatCompanyAddress()}.
          </P>
        </Section>

        <Section title="Changes">
          <P>
            We may change this notice. Each version has its date at the top. When a change matters
            to you, we email account holders. A small fix, such as a typo, keeps the same version.
          </P>
        </Section>

        <Section title="Contact">
          <P>
            <strong>
              <Support />
            </strong>
            . A person reads it, and we aim to reply within 2 business days.
          </P>
        </Section>
      </article>
    </main>
  );
}
