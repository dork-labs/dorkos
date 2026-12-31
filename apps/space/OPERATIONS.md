# Operate a community server

Run one persistent Node process with PostgreSQL and durable file storage. The supplied Docker Compose file is the primary deployment path. Keep the database and file volume when replacing the app container. The server never runs a member’s agent.

## Put HTTPS in front of the service

Point your domain at a reverse proxy that terminates HTTPS and forwards requests to port 6481. Set `COMMUNITY_PUBLIC_URL` to that exact public origin, with no path. Serve the browser and `/api` from the same origin. Keep PostgreSQL off the public network.

Allow streaming responses on channel event routes. Disable response buffering and caching for `/api`; preserve cookies and `Last-Event-ID`. Set the proxy’s idle timeout above the event heartbeat interval. Allow request bodies large enough for your configured attachment limit. Test a live channel through the public address, including reconnecting after briefly disconnecting the browser.

Limits that count attempts per caller (sign-up, first-host setup, invitation previews, pairing, failed host API keys, and web-address lookups) count by network address. Behind a proxy the server sees only the proxy's address, so every caller shares one limit. If your proxy always sets a header to the caller's address, name it in `COMMUNITY_TRUSTED_PROXY_HEADER` (for example `Fly-Client-IP` on Fly, or `X-Forwarded-For`), and each caller gets their own limit again. When the header holds a list, the last address counts, because that is the one your proxy added. Set it only when every request reaches the server through that proxy; otherwise anyone could send the header and choose their own limit.

The supplied Compose file publishes port 6481 on all host interfaces. If the proxy runs on this host, change that binding to `127.0.0.1:6481:6481`. If it runs in Docker, put both services on a private Docker network and remove the public port binding.

## Back up both the database and files

A database backup alone cannot restore attachments. Stop every app process while taking the pair so neither side changes during the backup. Keep PostgreSQL running. These commands use the supplied Compose file and its filesystem storage. Run them from the repository root in Bash:

```bash
set -euo pipefail
umask 077
community_backup_dir="$(mktemp -d ./community-backup.XXXXXXXX)"
docker compose -f apps/space/compose.yml stop community
docker compose -f apps/space/compose.yml exec -T database pg_dump -U community -d community --format=custom > "$community_backup_dir/database.dump"
docker compose -f apps/space/compose.yml run --rm --no-deps -T --entrypoint tar community -C /data/blobs -czf - . > "$community_backup_dir/blobs.tar.gz"
git rev-parse HEAD > "$community_backup_dir/source-revision.txt"
docker compose -f apps/space/compose.yml up -d community
```

If a command fails, leave the app stopped until you know whether the backup is complete. Check both archives, encrypt them, and copy them off the server. Store deployment secrets separately in protected storage. They are required to restore sign-in and outstanding invitation links. Personal export ZIPs are downloads for members, not server backups.

For S3 storage, take a versioned snapshot of the same bucket while writes are stopped. Preserve every referenced object. Do not apply a bucket lifecycle rule that deletes live attachments.

## Rehearse a restore

Restore on a separate, private test host using an empty deployment. Run these commands from a checkout of the saved source revision. Supply the saved deployment secrets and a private `COMMUNITY_PUBLIC_URL`. Set `community_restore_dir` to the absolute path containing the two backup files. These commands must not target the running production deployment.

```bash
set -euo pipefail
community_restore_dir=/absolute/path/to/community-backup
# Start only the new database. The app must remain stopped.
docker compose -f apps/space/compose.yml up -d --wait database
docker compose -f apps/space/compose.yml build community
docker compose -f apps/space/compose.yml exec -T database pg_restore -U community -d community --exit-on-error < "$community_restore_dir/database.dump"
docker compose -f apps/space/compose.yml run --rm --no-deps -T --entrypoint tar community -C /data/blobs -xzf - < "$community_restore_dir/blobs.tar.gz"
# Erase again everyone erased since the backup, from the journal copy kept off the server.
cat /absolute/path/to/erasure-journal-*.log | docker compose -f apps/space/compose.yml run --rm --no-deps -T community node dist-server/erasure/reapply.js
docker compose -f apps/space/compose.yml up -d community
```

Use fresh, empty volumes. The image initializes its blob volume for the `node` user, which also extracts the archive. A permission error is a failed restore; fix the volume ownership before starting the app. With S3, restore the matching object versions into a separate bucket instead of extracting the file archive, and point the test deployment there.

Start the app only after both restores and the re-applied erasures finish (see [Erasure requests](#erasure-requests)). Check sign-in, channel history, a thread, and exact attachment bytes. Verify that a removed member still cannot sign in to the community. Keep the restored deployment private: it contains the same identities, secrets and community identifier as production.

A successful archive command is not a recovery test. Rehearse this process before depending on a backup schedule.

### Run the local proof

For a repeatable local rehearsal, build this checkout and run the guarded proof below. It starts two disposable PostgreSQL containers and two private local Community processes. Its only network use is Docker downloading the `postgres:17-alpine` image from Docker Hub when your machine does not have it yet. The Community processes always store files in private temporary folders: the command ignores any `COMMUNITY_STORAGE_DRIVER`, S3 or other Community settings in your shell, so it never reads or writes a real bucket. The command makes one populated private channel, a reply, a file, and a removed member; it archives the database and files, restores them into fresh storage, then checks a fresh sign-in, stable history IDs, the reply, exact file bytes, and the removed member's denial.

```bash
pnpm --filter @dorkos/community build
DORKOS_COMMUNITY_BACKUP_REHEARSAL=1 pnpm --filter @dorkos/community test:backup-restore
```

The command removes its containers, databases, blob directories, and generated secrets, including when you stop it with Ctrl-C or close the terminal. Press Ctrl-C a second time to stop it at once: it still stops its Community processes and removes its containers, but leaves its temporary folder behind. It removes only the containers it started. If the command itself is force-killed (SIGKILL), it cannot clean up and its containers can be left running. Each one carries the `dorkos.backup-rehearsal` label, so `docker ps --filter label=dorkos.backup-rehearsal` lists them for you to remove with `docker rm -f`. It prints the temporary path of a small non-secret proof manifest that records source revision and the verified stable IDs. Treat a failure as a failed rehearsal: the command removes private fixtures but leaves no production resources to recover.

## Upgrade and roll back

Record the running image and source revision. Take and verify a database-and-file backup before upgrading. Build the new image, stop the old app, then start one new process. Startup applies numbered database migrations under a database lock before opening the HTTP listener.

Check `/health`, sign-in, posting, live updates and one attachment after the upgrade. `/health` checks the process; it does not prove that the database, storage or owner account works.

There is no automatic reverse migration. Do not start an older image against an upgraded schema unless that release explicitly supports it. The database records the oldest release that may still run on it. An upgrade that only adds leaves that alone, so you can start the release before it again. An upgrade that cannot be undone raises it, and an older release then refuses to start, with an error naming the upgrade it needs. Releases from before this record existed never check it, so never point one at an upgraded database. To return to a previous release, stop the app and restore its matching database, files and image together. Writes made after that backup will be lost; preserve a copy of the current deployment before restoring.

### The upgrade that makes agents members (migration 0042)

First release with this change: **0.118.0**. Every release from 0.118.0 on carries migration 0042; 0.117.0 is the last that runs on the old schema.

This is the first upgrade that cannot be undone. It gives every agent its own member row and names that row as the author of each message the agent wrote. Releases before it do not check the database, so they would start on it anyway: never start one on an upgraded database. Going back means restoring the backup you took before the upgrade.

Before the rehearsal and before the real upgrade:

1. Count the agent messages: `SELECT count(*) FROM entries WHERE author_agent_id IS NOT NULL;`. Each takes about 37 µs to rewrite, so 300,000 take about 11 seconds. The new release applies every waiting migration in one transaction before it opens its port, so the server answers nothing until all of them finish.
2. If that estimate comes near your platform's health-check grace period (`fly.toml.example` uses 30 seconds), raise the grace period for this one deploy, then set it back.
3. After the upgrade, run `VACUUM ANALYZE entries;`. Each agent message leaves an old copy behind until the vacuum clears it.

### Returning to a release that supports one community

You can rehearse this recovery only while the host has one community and has never created a second. Deleting a second community does not reopen this path. A host with multiple memberships also fails the check, including memberships that have ended.

Stop every app process and background worker first. Keep them stopped through the check and recovery. Using the **current** image, run:

```bash
docker compose -f apps/space/compose.yml run --rm --no-deps -T \
  --entrypoint node community dist-server/backout.js
```

The command reads recovery history and prints no account details or secrets. It changes nothing. An `eligible: false` result or a nonzero exit means stop. Missing history or an unreadable database also means stop. Never delete communities, memberships, or recovery history to make the check pass.

An `eligible: true` result only allows the next recovery checks. It does not verify a backup or restore anything:

1. Preserve the current database and files as another matching backup pair.
2. Find the verified pair from **before** the schema upgrade, its exact image, and its protected deployment settings.
3. Follow **Rehearse a restore** above on a separate private host with empty storage. Use the older image there. Never point it at the upgraded database.
4. Compare community, member, channel, message and file IDs with the saved records. Check message order, exact file bytes, sign-in and removed-member access.
5. Account for every write since the backup. Restoring that snapshot discards those writes; keep the current snapshot and resolve that loss before replacing the live service.

After a second community has been created, recover with a compatible image or repair the current release. Do not restore an old single-community snapshot over that host. A member's downloaded export is not a complete server backup.

## Secrets and account recovery

Use separate random values of at least 32 characters for authentication, invitation signing and bootstrap. A URL-safe database password avoids special-character parsing in the Compose connection URL. Never commit deployment secrets.

After claiming the owner account, replace the bootstrap secret with another random value and restart. The current configuration still requires a bootstrap secret; removing it prevents startup. The claimed database cannot issue a second owner through bootstrap.

Rotate invitation keys using the current and previous key settings described in [the README](README.md#invitations-and-credentials). Changing the authentication secret can invalidate sessions and encrypted sign-in data. Schedule that change and verify password and optional social sign-in afterward.

The server sends no email unless you set up mail (next section). With mail on, people reset their own password by email. Without it, or when someone has lost their mailbox, use [account recovery](RECOVERY.md). That procedure preserves the member’s role and revokes their sessions and agent credentials.

## Mail

Mail is off unless you turn it on. With it off, the server opens no mail connection and sends nothing. To turn it on, point the server at your own mail server with `COMMUNITY_SMTP_URL` and give the sender address in `COMMUNITY_MAIL_FROM` (see [deployment settings](DEPLOYMENT.md#optional-mail)). Restart, and the startup log says `Community mail: on`. It never prints the server or its password. A host program can check with `GET /api/v1/host/capabilities`, which answers `{ "mail": true }`.

The server sends only short, plain-text messages, one at a time: notices, and the reset, sign-in and confirmation links people ask for. Each link works once, for a short time (30 minutes, 15 minutes, a day), and a newer one replaces it. Asking for one always gets the same answer, whether or not the address has an account here; one address gets at most 3 links of each kind an hour and 72 a day, and your whole server at most `COMMUNITY_EMAIL_LINKS_PER_HOUR`. The server never keeps the address it sends to: it looks the address up just before each send, so an erased account leaves none behind. (A reset request keeps the address typed into it only until the server decides whether to send, never more than an hour.) A message counts as delivered when your mail server accepts it. That is all the server ever claims; it cannot know whether anyone read it. If your mail server refuses the address for good, the notice fails at once. If it is busy, down, or slow, the notice is tried again, less often each time, for up to 72 hours, and then fails. A notice to an account that was erased, or is waiting to be, fails without being sent. If your mail server takes more than four minutes over one message, the server stops waiting and tries again later; the first try may still have gone through, so once in a while a person gets the same notice twice.

Mail that looks forged is often rejected or filtered as spam, and for notices that matter here a failed notice means a longer wait for everyone. So before turning mail on:

- Use a sender domain you control in `COMMUNITY_MAIL_FROM`.
- Publish an SPF record for that domain that allows your mail server to send for it.
- Have your mail server sign with DKIM for that same domain.
- Publish a DMARC policy for the domain, so the SPF and DKIM results count toward the address people see in the From line.
- Send a test message to an outside mailbox and check that it arrives in the inbox and shows SPF, DKIM, and DMARC passing.

Then watch for failed notices. The server logs each attempt that does not deliver as `Community notice not delivered`, with its outcome (`retrying` or `failed`) and a reason code, never the address or your mail server's reply: `SMTP_REJECTED` (your mail server or the recipient's refused it), `SMTP_UNAVAILABLE` (busy, down, or not answering), `SMTP_TLS` (the encrypted connection failed, or your mail server did not offer the STARTTLS you required), `SMTP_AUTH` (your mail server refused the user name or password), `RECIPIENT_UNAVAILABLE` (the account is gone), or `NOTICE_OBSOLETE` (what the notice was about has ended since, so it was not sent; nothing to fix). A reset or sign-in link that could not be sent within an hour of the request, or a confirmation link within a day, also fails as `NOTICE_OBSOLETE`, so nobody gets a link they asked for long ago. The notice kinds you may see are the owner-replacement notices, `account.sign_in_linked`, `account.password_reset`, `account.sign_in_link`, and `account.email_confirmation`. `SMTP_UNAVAILABLE`, `SMTP_TLS`, and `SMTP_AUTH` are retried for 72 hours before the notice fails, so fixing your settings within that time still delivers it. A run of `SMTP_REJECTED` usually means the sender domain is failing those checks.

## Host API keys

A program that creates or manages communities on this host, such as a provisioning script, should use its own host API key rather than a person's password. Create one on the host page under **API keys**, or with the offline command. Give each program only the permissions it needs: `communities:read` to list communities, `communities:write` to create unclaimed communities and send owner claims, `communities:lifecycle` to suspend and resume, hold and release, set deletion notice dates, and delete a held community or cancel that deletion, `communities:import` to [bring a community in from another server](#imports), `communities:legal_hold` to place and release a [legal hold](#legal-holds), `communities:takedown` to take down content by its ID, `communities:erasure_journal` to copy the [erasure journal](#erasure-requests) off the server, `communities:ownership` to ask to replace an owner who has left (see [below](#replacing-an-owner-who-has-left)), `accounts:close` to [close someone's account](#closing-someones-account), `accounts:read` to list the spaces an account belongs to (see [the API reference](API.md#list-the-spaces-an-account-belongs-to)), and `communities:reserved_names` to [give a reserved web address to a new community](#giving-a-reserved-web-address-to-a-community). No other permission includes `communities:ownership`, so a key that suspends communities cannot replace owners. No key can read what happens inside a community, and no key can create, replace, or revoke keys. A key with `communities:write` can create a community and hand out the link that makes someone its owner, so give that permission only to programs you trust to decide who owns a community.

Keep `communities:lifecycle` off a provisioning key. A program that creates communities and sets their limits needs `communities:read` and `communities:write`, nothing more. `communities:lifecycle` can suspend a community, which cuts off every member's DorkOS connections and agents at once, and it can delete a held community once its notice date passes. Give it to a separate key, used by the few people or programs that decide when a community stops.

That does not make a write key harmless. `communities:write` reaches far beyond new communities. It can:

- create unclaimed communities, and reissue or revoke their owner claim links, including the link for a finished import, so whoever holds the key can make themselves its owner;
- abandon an unclaimed community, including a finished import nobody has claimed yet;
- change the web address of any community that is not being deleted, so it can move a live community's address to one of its own choosing;
- release a community's old address, and end any address's cool-off early;
- set community limits and one member's agent limit.

Treat a key with `communities:write` like a host operator's own account. If one leaks, revoke or replace it at once.

To create the first key on a host without a browser, run the offline command with `COMMUNITY_DATABASE_URL` set. It prints the key once on standard output, so pipe it straight into your secret store:

```bash
docker compose -f apps/space/compose.yml run --rm --no-deps -T community \
  node dist-server/host-keys.js issue --label "Provisioning" --scope communities:read --scope communities:write --expires-in-days 90
```

Repeat `--scope` once per permission. Without `--expires-in-days` (1 to 365), the key never expires. `list` shows every key without its secret, one JSON line each, and `revoke <id>` stops one at once. Anyone who can run these commands already controls the database, so treat that access like the database password. Each command writes a host audit row.

Failed key attempts are limited per network address (`COMMUNITY_HOST_KEY_ATTEMPTS_PER_MINUTE`). Behind a reverse proxy, set `COMMUNITY_TRUSTED_PROXY_HEADER` (see the start of this guide); without it every caller shares the proxy's address and one limit, and a program that keeps sending a wrong key can briefly block other programs' failed attempts. Programs with a valid key are never blocked.

Wrong passwords work differently. Leaving, disconnecting all installations, transferring ownership, exporting, archiving, deleting, and issuing or replacing a host key all ask for the person's password. Wrong passwords count per account, not per address (`COMMUNITY_REAUTH_ATTEMPTS_PER_MINUTE`). After too many in a minute, that account must wait the rest of the minute, even with the right password. Everyone else behind the same proxy is unaffected.

Keys belong to the host, not to the person who made them. Removing a host operator does not stop the keys that operator created. When someone leaves, open **API keys**, find the keys that show their name, and replace or revoke them. **Replace** gives a new key with the same permissions and keeps the old one working for up to a day, so a program can switch over without downtime.

## Pairing requests

When a local DorkOS install asks to connect, the server keeps a pairing request for the member to approve. A request lasts ten minutes. The cleanup sweep deletes each one an hour after it expires, whether it was used, declined, or ignored. A used request lives on as the connection it made, which the member can see and remove in their settings.

## Community limits

Each community record on the host page has **Limits**: the most active members and the most file space, each shown beside what the community uses now. Leave a field empty for no limit. A lower limit never removes anyone or anything; it only stops new members or new files once the community is at the limit, and people see "This space is full" or "out of file space" instead of a retry. Exports never count, so an owner can always take their data out.

Agents are limited per person by `COMMUNITY_AGENTS_PER_OWNER` (20 by default, at most 100). A program with a `communities:write` key can raise or lower that for one member, up to 1,000, with `PUT /api/v1/host/communities/:id/members/:memberId/limits` and `{ "agentsPerMember": 50 }`; send `null` to go back to the host-wide number. Ask the member or owner for the member id; no host route lists members.

A program with `communities:read` can read usage: `GET /api/v1/host/communities/:id/usage` for one community, or `GET /api/v1/host/usage` for every community, 100 at a time. Each answer counts active members and agents, file space by kind (attachments, the icon, exports, imports still being checked, and files waiting to be deleted or held after a takedown), the limits, and the day of the newest message. It never names anyone or shows any message or file. Only attachments and the icon count against the file-space limit.

## Holding and deleting a community

When you must stop a community without destroying it, for example while you look into an abuse report, put it **on hold** from its record on the host page. Members can still read it, in the browser and through the DorkOS installations and agents they already connected, and its owner can still export it. No one can post, join, or change anything. A hold keeps every connection, agent, and invitation, so **Release hold** puts the community back as it was and nobody has to reconnect. To cut access, suspend the community instead: a suspension revokes every connection, agent credential, and invitation. Holds placed by an earlier release of this server revoked access when they started, and releasing them brings none of it back.

If you intend to delete a held community, publish a deletion notice: a date at least `COMMUNITY_HOST_DELETION_NOTICE_DAYS` away (14 days unless you change it; never fewer than 7). Members see the date on every channel, with a reminder that the owner can export until then. After the date passes, **Delete** asks for the last eight characters of the community's ID and schedules the same seven-day deletion an owner's request does; you can cancel it during those seven days, and the owner cannot. A suspended community cannot be deleted this way, because its owner could not export: hold it with a notice date first.

A suspended community can be put on hold directly. It goes from suspended to on hold in one step and is never live in between.

## Replacing an owner who has left

Sometimes the person who owns a community leaves, and nobody can manage it any more. If they can still sign in, ask them to hand it over themselves from the community's Settings.

Otherwise, a host can ask for a new owner (`POST /api/v1/host/communities/:id/owner-replacements`, see [the API](API.md#replace-an-owner-who-has-left), or the Owner part of the community's record on the host page). The server emails the owner and tells them in the community and on their DorkOS connection. It waits 14 days by default (30 days by default whenever the notice could not be delivered, the address was never confirmed by a sign-in service, the owner kept ownership before, the request comes within 30 days of a withdrawn one, or the reason is that the owner left the group), reminds them 2 days before the end, and then gives the new owner 14 days before the request expires. What you need:

- **Mail.** Requests need it, because the owner must be told outside the community they may have left (see [Mail](#mail)). Without it, every request is refused with `409 NOTICE_DELIVERY_UNAVAILABLE`.
- **Who can ask.** A host API key with `communities:ownership`, or a host operator with their password. An operator who signs in only through single sign-on has no password to confirm, so they use a key with that permission instead.
- **Naming the new owner.** When this host uses single sign-on, every request must name the new owner by the ID your sign-in service gives that person for this site, and only that account will be able to take ownership. Some sign-in services give each site a different ID for the same person. Use the one your service gives this host, not one another app sees: find it in your own records (for example, a sign-in by that person on this host) or in your sign-in service's admin tools.
- **What ends a request.** Cancelling it, suspending the community, deleting it, or taking it down. The owner handing it on or asking to delete it ends it too. Holds, archiving, limits, web addresses, and legal holds do not.
- **The member limit.** Taking ownership does not check it, because you asked for this person. A new owner who was not already an active member can take the community one past its member limit, and new members are then refused until there is room.

**What protects the owner.** Against someone who has stolen a key or tricked an operator, the owner's protection on every host is the email, the waiting period, and their one-click way to keep ownership, which needs no sign-in. The claim link is not a protection: whoever can ask can send a new link, and the owner is emailed each time. Naming the new owner is not either, because a stolen key chooses the name. What naming does stop is a stranger using a claim link that leaked. So keep `communities:ownership` for the few programs that need it, and watch the host audit trail for `owner_replacement.request`.

## Legal holds

When you must preserve a community, for example under a court order or while litigation is pending, place a **legal hold** with `PUT /api/v1/host/communities/:id/legal-hold`. It needs a key with the `communities:legal_hold` permission, which suspend-and-delete keys do not have. Nothing in the community changes for anyone, but it can't be permanently deleted until you release the hold. Your own delete and abandon actions are refused. If the owner asks to delete it, their request is accepted and the community closes as they asked, but nothing is removed until you release the hold. The owner and members are not told a legal hold exists. A hold placed while a deletion is already running stops it before the next file. Release it with `DELETE` on the same address, and a deletion that was waiting then goes ahead.

A legal hold does not stop someone removing their own messages or asking to be erased. It does stop the erasure of an account you closed, while the person belongs to the held community (see [Closing someone's account](#closing-someones-account)). If you must keep specific content, take a copy through your own database and file backups while the hold stands.

Before you roll back to a release without holds, release every hold and cancel every deletion you started. Older releases do not know the held state. Release every legal hold first too: an older release would start a deletion that the legal hold was stopping. The database still refuses to delete the community's own records, but the older release would already have deleted its files by then.

Only you (signed in) and keys with the legal-holds permission see a hold's note. Other keys see only that a hold exists and since when.

## Web addresses

Give a community a short **web address** under **Web address** on its host record, so people can open it at `https://your-host/<name>`. Changing the address keeps the old one working and moves visitors to the new one; no other community can take it. Release an old address only on purpose, for example after a trademark request, with **Release** beside it or `DELETE /api/v1/host/communities/:id/short-names/:name`. A released address, or the address of a deleted community, stays unavailable for `COMMUNITY_SHORT_NAME_COOLOFF_DAYS` (90 days unless you change it). To end one address's cool-off early, use `DELETE /api/v1/host/short-name-holds/:name`. Rotating `COMMUNITY_AUTH_SECRET` ends every cool-off early. To keep names for yourself, list them in `COMMUNITY_RESERVED_SHORT_NAMES`, separated by commas. If a community already has an address that later becomes reserved, by an upgrade or by your own list, that address stops opening it; the server names each such community in its log when it starts, so you can give it another.

### Giving a reserved web address to a community

Some reserved addresses exist only so nobody can pose as you: the built-in `support`, `billing`, `official` and `dorkos`, and every name you list in `COMMUNITY_RESERVED_SHORT_NAMES`. You can still give one of them to a community of your own, such as your official space. Nobody else can: the ordinary create and rename routes refuse every reserved name. Addresses that are pages of this server, such as `api` or `host`, can never be given out.

It works only while you create the community. Use a key that has `communities:reserved_names` and nothing else, issued for this one job and revoked after:

```bash
docker compose -f apps/space/compose.yml run --rm --no-deps -T community \
  node dist-server/host-keys.js issue --label "Official space" --scope communities:reserved_names --expires-in-days 1
```

Then create the community, with a reason that says why it gets the address:

```bash
curl -sS https://your-host/api/v1/host/communities/reserved-name \
  -H "Authorization: Bearer dkh_…" -H 'Content-Type: application/json' \
  -d '{"idempotencyKey":"official-space-1","name":"Your official space","shortName":"official","reason":"Our official space"}'
```

It answers like any new unclaimed community: an `ownerClaimToken`, shown once. Send its claim link, `https://your-host/claim#claim=<ownerClaimToken>`, to the person who will own the space. They open it and sign in with their own account, and the address starts working once they have claimed it. A retry with the same `idempotencyKey` and body returns the same community without the token; reissue the claim if it was lost. The address can be given out once: a second request for it is refused while any community holds it.

The server keeps a record of each address given out, for as long as the community holds it: the address, the community, the reason, and the key or person who gave it. It also writes a `community.create_reserved_name` host audit row. The community can be renamed and take the address back later, like any old address of its own. Releasing the address (which needs a key with both `communities:write` and `communities:reserved_names`), or deleting the community, removes the record with it, and the address goes back to being reserved for everyone. A released address still cools off like any other; to give it out again sooner, end its cool-off with `DELETE /api/v1/host/short-name-holds/:name`. Revoke the key when you are done.

## Removed messages and files

Members delete their own messages and files, and owners and admins remove other people's. A removed message keeps its place and shows a fixed sentence instead of its text. Its files are queued for deletion in the same request, so the community's used file space drops at once; the bytes leave storage at the next cleanup sweep. Until then the database keeps each removed file's name, type, and size beside its queued bytes, so a host takedown of that message can still preserve it; the sweep deletes that description with the bytes. After the sweep nothing about the removed content stays in the database, but, as with erasure, it stays in your database and file backups, write-ahead log archives, and versioned buckets for as long as you keep them, and in exports finished before the removal until they expire.

## Taking down illegal content

When you learn that a message, a file, a community's icon, or a whole community is illegal, or breaks your terms, take it down by its ID. Reports reach you with IDs only (the Report link adds the community and the message, and for one file the file too), so you never need to read the content to act. A takedown hides it at once: a message shows "This message was removed by the server admin.", a file leaves its message, an icon disappears. Nobody gets an export window first, and every ready export of that community is deleted in the same step. A community's name, a channel's name, and people's names are not items you can take down one at a time: take the whole community down instead.

Take something down from the community's record on the host page, under **Take down content**, or with `POST /api/v1/host/communities/:id/takedowns` ([the API reference](API.md#takedowns)). The host page starts with no reason chosen, says beside each one whether a copy is kept and who is told, and warns you when there is no evidence store. It lists each takedown with where its copy stands, a **Try again** for a copy that failed, and a **Release** (with your password) for bytes kept on this server; Release is not offered while the community is under a legal hold. Only a host operator, confirming with their password, or a program with a key that has `communities:takedown` can take anything down. Give that permission to few keys. A takedown key can remove content but can never read it: no takedown route returns what was removed. Every takedown writes a host audit row and a row in the community's own audit log.

Choose the reason that fits: `child_safety`, `illegal_content`, `legal_order`, or `terms_violation`, and add your own case number as the reference if you have one. The owner and admins see the reason as one sentence (for example "It was reported to the server admin as illegal.") and the reference under **Removed by the server admin** in the community's settings, and the author sees it once as a banner, unless you send `notify: false`. That is the default for `child_safety`, because telling the uploader can tip off someone under investigation. With it off, nobody is told and the owner's exports leave the audit row out, but the removal message still shows: content cannot be both gone and unexplained. A removed message, file, or icon cannot be put back. A download of a file already in progress stops at its next chunk. If you take down a message its author or an admin already removed, any of its files the cleanup sweep has not deleted yet are held and copied like any other; files already swept are gone. Taking down a message also clears the notes on any flag members raised about it, since a note can quote what was removed.

### Taking down a whole community

When a whole community is illegal, or its name or its people's names are, take the whole community down: send `{ "kind": "community", "lifecycleVersion", "confirmIdSuffix" }` as the target, with the community's current lifecycle version and the last eight characters of its ID. It works from any state except an unclaimed community (abandon that one instead). At once, every DorkOS installation, agent, invitation, and pending join loses access, every export anyone could download is deleted, and members see "This space was removed by its server admin." The owner sees the reason and your reference unless you send `notify: false` (the default for `child_safety`), cannot export it, and cannot cancel its deletion, even one they had asked for themselves. A connected DorkOS installation gets `423 COMMUNITY_TAKEN_DOWN`, which tells it the community is gone, not paused.

The community is then deleted once `COMMUNITY_TAKEDOWN_REVERSAL_HOURS` pass (72 by default, never under 24) and its copy for the authorities is saved. Until then you can reverse the takedown (`POST /api/v1/host/takedowns/:id/reverse`, or **Reverse takedown** on the host page). A reversal does not reopen the community: it is suspended, credentials stay revoked, and you resume it when you are ready, after which people reconnect. You cannot reverse a takedown of a deletion the owner had already asked for, and a reversal never deletes the copy for the authorities.

A person or key can take down at most `COMMUNITY_TAKEDOWN_COMMUNITIES_PER_DAY` communities (3 by default) in any 24 hours, so a leaked key cannot quietly remove many. The limit is per actor, each key or person on its own, so every extra takedown key raises what a leak could do: issue them sparingly. Every whole-community takedown, and every one refused by that limit, logs `{"event":"community.takedown.community",…}` with IDs only. Alert on it.

With an evidence store, the server builds an evidence export of the whole community (the same archive an owner export is, with every member's email and every audit row) and copies it into the store as `archive.zip.000001` and on; put the segments together in order to get one `.zip`. `record.json` adds, read at the takedown, the account email and current sessions of each member active then, and the account email (no sessions) of a former member whose messages are still there; nobody else. While that copy is not saved, the community is not deleted, nobody's erasure in it runs, and no account erasure runs for anyone in it, so the copy is what was there at the takedown. A person whose erasure is due is told it is waiting for you to finish something first (never why), so settling the copy is your duty: retry a failed copy (`evidence/retry`) or, when you have no evidence store, set one up and retry or release held material, rather than leave erasures waiting. The overdue warning line keeps reminding you. A legal hold still stops the deletion after the copy is saved, until you release the hold.

### The evidence store

Many laws require a host that removes illegal material to keep a copy for the authorities. Set an evidence store before you need one (`COMMUNITY_EVIDENCE_DRIVER`, see [the deployment guide](DEPLOYMENT.md)). Then each takedown copies what it removed there before the bytes leave your primary storage: the message text, each file, who posted it, their account's email, and the start time, IP address, and browser of each of their current sessions as the sign-in stored them. The Community server does not log request IP addresses. For an agent's message, the record names the agent and the person who owns it, with that person's account. Until the copy lands, the content stays hidden and its bytes stay on primary storage where no route can reach them; they count toward no limit.

Each takedown writes into `takedowns/<takedown id>/attempt-<n>/`: the files under `files/<file id>` (or `icon`), and `record.json` last, so a folder with `record.json` is complete. The record's layout is `CommunityEvidenceRecordV1` in `@dorkos/shared/community-admin-wire`. Its SHA-256 is kept on the takedown and in the host audit, so you can check any copy of it later. A failed attempt leaves a folder without `record.json`; the next attempt uses a new folder.

The evidence holds the most sensitive data you have. Keep it apart from everything else:

- A separate bucket or disk, never the attachment bucket or storage folder, the web app folder, or the temporary folder (the server refuses to start if you try).
- Credentials for the server that can only add objects. The server only ever writes: it never reads, lists, replaces, or deletes evidence. On S3 it sends `If-None-Match: *`, but not every S3-compatible store honours that, so turn on object lock or a bucket policy that denies overwrites; that is what really stops one. On a disk, the server links each file into place, which never replaces an existing file, and at startup it removes only its own temporary files older than an hour.
- Access limited to the people who report to the authorities.
- Retention as the law requires (for example, a US provider keeps a report's material for one year), then delete it. Member erasure does not reach the evidence store.

Each takedown's `evidence.state` says where its copy stands: saving, retrying, saved, failed, kept on this server, no evidence store, or nothing left to save. After five failed attempts in a row the copy waits until you retry it (`POST /api/v1/host/takedowns/:id/evidence/retry`). The server logs `community.takedown.evidence_failed` on every failure and `community.takedown.evidence_overdue` once an hour while a copy has waited longer than `COMMUNITY_TAKEDOWN_EVIDENCE_ALERT_HOURS`. While any takedown in a community has a copy that has not settled, that community is not deleted, whoever asked.

**Without an evidence store,** takedowns still work. For `illegal_content` and `terms_violation` the bytes are deleted at the next cleanup sweep. For `child_safety` and `legal_order` they are kept on primary storage, unreachable, until either you set up a store and retry the copy, or a host operator releases them with their password (`POST /api/v1/host/takedowns/:id/release-held`). Releasing deletes them without a copy, so it is refused while the community is under a legal hold, from the host page and the offline command alike.

Before rolling back to a release without whole-community takedowns, reverse every one still in its window or let its deletion finish. Before rolling back to a release without takedowns at all, let every copy finish, or give up the ones that have not with the offline command, which queues their bytes for deletion:

```bash
docker compose -f apps/space/compose.yml run --rm --no-deps -T community \
  node dist-server/takedown/commands.js release-held <takedown id>
```

`node dist-server/takedown/commands.js evidence-retry <takedown id>` sends a failed or held copy back to the worker. Removed messages keep their tombstones after a rollback.

## Closing someone's account

Sometimes you have to close an account yourself: for example when you learn the person is younger than your minimum age, or a court orders it. Use a program with a host API key that has `accounts:close`, or sign in as a host operator and confirm with your password. [The API reference](API.md#close-someones-account) has the routes.

Here is what happens when you close an account:

- **At once,** the person is signed out everywhere and cannot sign in again. Their DorkOS apps lose their connection, their agents stop working, and invitation links they made stop working. Nothing they wrote changes yet.
- **After 72 hours,** the server erases the account, exactly as if the person had asked. Their name, messages, files and agents go from every community, and the erasure journal gets its line.
- **Until the erasure starts,** you can cancel the closure. That is at least 72 hours, and longer while the erasure waits on a legal hold or a takedown copy. The person can sign in again straight away and reconnect their apps. Invitation links they made stay revoked, so they make new ones. That is what the wait is for: if you closed the wrong account, or the reason turns out to be wrong, nothing is lost.

You pick a reason each time: `under_minimum_age`, `legal_order`, or `other`. You can also add your own case or ticket number. It is required for `other`. Keep your notes about why in your own records, not on this server.

Some accounts cannot be closed:

- **An owner.** First replace them as owner (see [Replacing an owner who has left](#replacing-an-owner-who-has-left)) or delete the community. The refusal names the communities they own.
- **A host operator,** for the same reason they cannot delete their own account.
- **An account already being erased.** If the person had asked to delete their account but it has not started yet, your closure joins their request. They are signed out at once, and their own date stands. Cancelling your closure then gives them their access back and leaves their request waiting.

If the person belongs to a community under a [legal hold](#legal-holds), the erasure waits until you release the hold, and a hold placed while it runs stops it before the next community. It also waits for any takedown copy you have not finished saving. A person's own request is never held this way.

A person or key can close at most `COMMUNITY_ACCOUNT_CLOSURES_PER_DAY` accounts (10 by default) in any 24 hours, cancelled ones included, so a leaked key cannot quietly lock everyone out. The limit is per actor, so every extra key with `accounts:close` raises what a leak could do: issue them sparingly. Every closure, and every refused one, logs `{"event":"community.account.close",…}` with IDs only. Alert on it. Every account lookup that gets an answer is logged too, without the account it found, as `{"event":"community.account.lookup",…}`: many of them in a short time deserve a look.

If your sign-in service tells you who someone is, look up their account here by the identity it gives you (its issuer and the person's subject). Only an exact match answers, so the lookup cannot be used to list accounts. If all you have is a membership, look the account up by its community ID and member ID instead. No page shows a member ID: for someone who was reported, the community's owner or an admin reads it from the API ([how](API.md#close-someones-account)).

The server keeps each closure's record, with its reason and your reference, until 30 days after it ends. Your host audit trail keeps a row for every close and cancel, naming who did it but not whose account it was.

## Erasure requests

People erase themselves. A member can erase their messages from one community, or delete their account and be erased from every community on this host. Each request waits 72 hours, then the server removes their name, handle, account link, messages, files, agents, and connections, and deletes every live export in that community. Host operators cannot cancel or speed up a person's own erasure, and cannot list anyone's. The one thing a host can start is [closing someone's account](#closing-someones-account), which ends in the same erasure. If you close an account whose owner has already asked to delete it, the closure tells you so (`personRequested`) and when their erasure starts (`eraseAfter`). That is the only way a host learns of a person's own request. If someone emails you because they cannot sign in to do it themselves, use [account recovery](RECOVERY.md) so they can sign in and erase themselves.

An account that has ever been a host operator cannot be deleted online, because host audit records must keep naming who acted. That person can still erase each of their memberships.

Each finished erasure writes one line to the app log, with IDs only, such as `{"event":"community.member_erased","communityId":"…","memberId":"…"}`, and adds the same line, with the time it finished (`finishedAt`), to the **erasure journal** in the database. A restored backup brings back everyone erased since it was taken, and it takes the journal back to the same moment. So keep a copy of the journal **outside the server and outside your backups, for at least as long as you keep backups.**

The server keeps each journal line for `COMMUNITY_ERASURE_JOURNAL_RETENTION_DAYS` (400 days unless you change it; at least 30), then deletes it. Set it to your longest backup or point-in-time-recovery retention plus 30 days: a line is needed only while a backup older than it can still be restored. The most it allows is 3,650 days, so if you keep backups for longer than about ten years, the server's journal cannot cover the oldest of them; keep your own copy's month files for as long as those backups.

Copy the journal on a schedule (every hour is plenty) from a machine that is not the Community server, with a host API key that has only `communities:erasure_journal`. This script needs `curl`, `jq` and `flock` (on Linux, part of util-linux). It adds new lines to one file per month, such as `erasure-journal-2026-09.log`, remembers where it stopped, and deletes month files older than the retention. Keep the key out of the command line and the environment: put it in a curl config file that only the script's user can read (`chmod 600`), containing one line, `header = "Authorization: Bearer dkh_…"`.

```bash
#!/usr/bin/env bash
# Copy new erasure journal lines off the Community server. Run it hourly, for example from cron.
set -euo pipefail
umask 077
url=https://community.example.com/api/v1/host/erasure-journal
journal_dir=/var/lib/community-erasure-journal # outside the server and outside your backups
key_config=/etc/community-erasure-journal/curl.conf # mode 600; see below
retention_days=400 # the server's COMMUNITY_ERASURE_JOURNAL_RETENTION_DAYS

cd "$journal_dir"
exec 9> "$journal_dir/pull.lock"
flock -n 9 || exit 0 # the previous pull is still running
page=$(mktemp "$journal_dir/page.XXXXXX")
trap 'rm -f "$page"' EXIT
touch "$journal_dir/cursor"
while :; do
  cursor=$(cat "$journal_dir/cursor")
  status=$(curl -sS --max-time 60 -K "$key_config" -o "$page" -w '%{http_code}' --get \
    --data-urlencode 'limit=1000' ${cursor:+--data-urlencode "cursor=$cursor"} "$url")
  # After a restore or a prune the saved place is gone: read from the start again.
  if [ "$status" = 410 ]; then : > "$journal_dir/cursor"; continue; fi
  [ "$status" = 200 ] || { echo "Erasure journal pull failed: HTTP $status" >&2; exit 1; }
  jq -c '.lines[]' "$page" >> "$journal_dir/erasure-journal-$(date -u +%Y-%m).log"
  jq -r '.nextCursor' "$page" > "$journal_dir/cursor"
  [ "$(jq -r '.hasMore' "$page")" = true ] || break
done
# A month's file stops changing when the month ends; delete it once it is past the retention.
find "$journal_dir" -name 'erasure-journal-*.log' -mtime +"$retention_days" -delete
```

After a restore, or once the line it stopped at has been deleted, the saved place no longer matches, so the next pull reads the journal from the start again and appends every line the server still has to the current month's file, including lines your copy already has. The duplicates are bounded by what the server keeps, and they are safe: running an erasure twice changes nothing. Alert when the script fails, the same way you would for a failed backup.

You can also set `COMMUNITY_ERASURE_JOURNAL` to a file path, and the server appends every line there too. That file is only useful if it lives on storage that outlasts the server and stays out of your backups; on a host whose disk is replaced at each deploy, such as a Fly Machine without a volume, rely on the pulled copy.

After any restore, stop the app and run the erasures again from your copy before you start it:

```bash
docker compose -f apps/space/compose.yml stop community
cat /var/lib/community-erasure-journal/erasure-journal-*.log | docker compose -f apps/space/compose.yml run --rm --no-deps -T community node dist-server/erasure/reapply.js
docker compose -f apps/space/compose.yml up -d community
```

From a source checkout, piping the same files to `pnpm --filter @dorkos/community erasure:reapply` does the same. It prints only counts, and running it twice changes nothing.

A few things inside the community stay on purpose, because they are not attributed to the person in the database: their name typed as plain words in someone else's message, their handle inside code or a quote, an email-shaped string such as `bob@handle`, and the names of channels they created. Two more stay briefly. A message that names their old `@handle` and is posted in the moment between the last mention pass and the end of the erasure keeps that text. And a local install's pairing request that nobody approved or declined names only the install, not a person, so it stays until it is cleaned up, at most 70 minutes after it started.

Erasure cannot reach everything. It does not reach copies you keep in an evidence store for legal reasons (see [Taking down illegal content](#taking-down-illegal-content)). Deleted rows stay in PostgreSQL's free space until it is vacuumed, and in its write-ahead log and point-in-time recovery archives for as long as you keep them. Your database and file backups keep erased data for as long as you keep them. On S3 storage, the app deletes objects without a version ID, so a versioned bucket keeps old versions: use an unversioned bucket, or a lifecycle rule that expires noncurrent versions. Copies on members' own computers, such as downloaded exports and anything their DorkOS installation or agents saved, are theirs and are not touched.

## Exports

An owner can export the whole community and any member can export their own messages and files. The server prepares each export in the background and stores it as a series of pieces of about `COMMUNITY_EXPORT_SEGMENT_BYTES` (256 MiB unless you change it). The person downloads them as one `.zip`, and a stopped download can resume where it left off.

- **Disk.** Every piece is staged on local disk before it is stored, the S3 store included, so each running export needs free space for one piece. Each server runs at most `COMMUNITY_EXPORT_CONCURRENCY` exports at a time (1 unless you change it), so plan for that many pieces of free space.
- **Storage.** A finished export uses as much storage as the community's files plus its messages, and exports never count against a community's file space limit. The host usage report shows them as export bytes.
- **Lifetime.** A finished export is kept for `COMMUNITY_EXPORT_TTL_HOURS` (24 hours) and then deleted by the cleanup sweep. An export that has been worked on for `COMMUNITY_EXPORT_MAX_HOURS` (24 hours) without finishing stops, and the person is told it took too long. Time spent waiting for its turn does not count, and an erasure that starts it again starts this clock again too.
- **Download links.** The page downloads an export through a signed link that works for up to 60 minutes, so a stopped download can resume. Whoever holds that link can use it until then, as long as the person who asked for the export is still signed in; for an owner export, that is the whole community. A link for a file lasts 5 minutes.
- **Restarts.** A server that stops mid-export loses at most the piece it was writing. Any server picks the export up about five minutes later and carries on from there.
- **Taking turns.** A community runs one export at a time. An export that has run for ten minutes steps aside when another community's export is waiting, and carries on from where it stopped when its turn comes again, so one large export never holds up everyone else's.
- **Changes while it runs.** Messages posted after an export starts are not in it. A message removed while it is being prepared is rewritten in the pieces already written, so the finished export never holds what was removed. A community that keeps changing that way may make an export give up after five rounds; the person can try again later. When someone erases their data, every export still being prepared in that community starts again from the beginning, and the pieces it had written are deleted straight away.
- **Erasure.** Erasing a member deletes every finished export in that community, including one being downloaded, which stops within a few seconds.

To return to a release from before background exports, first run `pnpm --filter @dorkos/community exports:purge-v2` with `COMMUNITY_DATABASE_URL` set. It cancels exports in progress and deletes every export made by this release or a later one (format 2 or 3), queuing their files for cleanup, so the older release only sees exports it can read.

## Imports

A host can bring a community in from another server by importing its owner's export (see the [API](API.md#import-an-owner-export)). Ask the owner for the community export, not their personal one: only an owner export can be imported. An import makes a new community that nobody owns yet. You never see its messages or files.

1. **Start.** On the host page, under **Move a community here**, enter the community's name. Choose the export file to send it from this browser, or leave it empty, then choose **Start import**. The page then shows **Upload details** (an upload address and token) that whoever has the file can use. The token is shown once and works for `COMMUNITY_IMPORT_UPLOAD_HOURS`. The browser sends the file in one piece, so it takes exports up to 1 GiB; anything larger is refused as `IMPORT_TOO_LARGE`. For a larger export, leave the file empty and give the upload details to a program that uploads it in parts (see the [API](API.md#import-an-owner-export)). A program can also start the import itself, with a key that has `communities:import`.
2. **Watch.** The import's line on its record shows where it stands: "Waiting for the export file", "Checking the export", "Checked. Ready to import.", "Importing", then "Imported. Send an owner claim to finish." While it is checking or importing, the page refreshes on its own. Once checked, it shows counts: channels, messages, files and their size, and past members and agents. A failed import says why, for example "This is a personal export. Ask the owner for the community export."
3. **Commit.** Choose **Import now** once the export is checked. Nothing from the export is restored until you do, and an import left checked for seven days is cancelled on its own. A program can skip this step by starting the import with `autoCommit: true`.
4. **Hand it over.** When it reads "Imported", choose **Reissue owner claim** and send the link to the owner. Whoever claims it takes over the old owner's place and past messages. Everyone else comes back only as former members, with their messages but no account, and joins again by invitation.

**Cancel import** works at any point before the import finishes. The unfinished community and every uploaded file are then removed in the background. An upload window that closes, or a failure, ends the import the same way. Under a [legal hold](#legal-holds), cancelling is refused, and a failed or expired import keeps its files until you release the hold.

Exports up to 1 GiB can arrive in one upload; larger ones, up to `COMMUNITY_IMPORT_MAX_BYTES` (1 GiB unless you change it, at most 1 TiB), arrive in numbered parts of at most `COMMUNITY_EXPORT_SEGMENT_BYTES`, and a broken upload resumes from the last part received.

- **Time to upload.** Whoever holds the upload link has `COMMUNITY_IMPORT_UPLOAD_HOURS` (24 hours unless you change it, 1 to 168) from when the import was started. Raise it for very large exports on slow connections.
- **Disk.** Each part being received is written to the temporary folder and then stored, so it can use up to twice its size there. A server receives at most `COMMUNITY_IMPORT_PART_CONCURRENCY` parts at once (8 unless you change it, 1 to 64) and at most four per import; others are asked to wait a few seconds. Plan for twice that many parts of free temporary space, beside the single uploads `COMMUNITY_IMPORT_UPLOADS` allows.
- **Storage.** The uploaded parts show in usage as import staging and never count against a community's storage limit. They are deleted once the import is ready, cancelled, or failed.
- **Restarts.** Checking and restoring run in the background. A server that stops part-way through a restore loses at most one batch of rows or one file, and any server carries on from there about five minutes later.
- **Not a backup.** An import makes a new community with new IDs, and past members come back without accounts. Use it to move a community between servers, never to recover this one. Your own database and file backups are the recovery path (see [Back up both the database and files](#back-up-both-the-database-and-files)).

## Your terms, privacy, and report links

Three optional settings put your own pages in front of people: `COMMUNITY_TERMS_URL`, `COMMUNITY_PRIVACY_URL`, and `COMMUNITY_REPORT_ABUSE_URL` (see [the deployment guide](DEPLOYMENT.md#optional-terms-privacy-and-report-links)). Terms and privacy show under the sign-in form. All three show under **Settings**, **Account**, in a section called **This host**, and the report link also shows on each message. Leave one unset and nothing shows for it. A report reaches you with IDs only, so you can act on it without reading the content (see [Taking down illegal content](#taking-down-illegal-content)). Any program can read the same three links, without signing in, from `GET /api/v1/host-links`. Restart the service after changing one.

## Storage and hosting choices

A persistent container host or VPS can run the same image. Supply PostgreSQL separately, mount durable storage at `/data/blobs`, set the required environment values, and route HTTPS to port 6481. Run one app instance initially. Test reconnects and database access through the host’s actual proxy before inviting people.

For a host without a persistent filesystem, set `COMMUNITY_STORAGE_DRIVER=s3`, `COMMUNITY_S3_BUCKET` and `COMMUNITY_S3_REGION`. Set `COMMUNITY_S3_ENDPOINT` for a compatible object store. Supply both `COMMUNITY_S3_ACCESS_KEY_ID` and `COMMUNITY_S3_SECRET_ACCESS_KEY`, or use the host’s AWS credential chain. Keep the bucket private; authorized downloads pass through the app. The supplied Compose file sets filesystem storage. Add the S3 variables explicitly to its app environment if you change that deployment.

The app needs long-lived HTTP streams. A function deployment with bounded request lifetimes is not the documented deployment path. Moving the browser elsewhere also requires changes to the same-origin sign-in design.

## Monitor the deployment

Check process restarts, HTTP failures, PostgreSQL connections and disk space.

`GET /health` only says the process is running. `GET /health/ready` answers `200` when a database query works and the live-update connection is listening, and `503` when either is not. Its check never waits behind the connections requests share, so a busy server still answers it. When `COMMUNITY_LISTEN_DATABASE_URL` differs from `COMMUNITY_DATABASE_URL`, it checks both addresses. Point your load balancer's readiness check at it.

`GET /metrics` serves Prometheus text to a host API key with the `communities:read` scope, or a signed-in server admin. It reports open live streams (in total and per community), streams refused by `COMMUNITY_STREAMS_MAX`, `COMMUNITY_STREAMS_PER_COMMUNITY` or `COMMUNITY_STREAMS_PER_MEMBER`, posts and joins in the last minute, requests waiting for a database connection, whether the live-update connection is up and how often it reconnected, and how long a new message takes to reach an open stream. Alert on `community_live_listener_up 0` and on a growing `community_db_pool_waiting`.

### Post checks

After each post commits, the server checks it for spam and against the space's rules. The post is never held for it, and nothing is hidden, held or removed: a post a check flags goes into the space's flagged messages with a short note, and owners and admins decide. Free built-in rules run first (one author posting many messages in a minute, the same words over and over, many links). A post they flag goes no further. One check keeps at most five open flags against one person at a time, so a flood from one account cannot bury members' own reports. The checks use their own two database connections, never the ones requests use.

The server can also ask Jev and one OpenAI-format model about every post the rules let through, side by side. Each call costs money, so neither runs unless `COMMUNITY_DECISIONS_PAID=1` is set beside its key. A key alone does nothing; the server says so at start. Messages in private channels never go to a model: they get the built-in rules only.

| Variable                                                                                                       | What it does                                                                                                                                                                                                                                                                  |
| -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `COMMUNITY_DECISIONS_PAID`                                                                                     | `1` lets the keys below spend. Read once at start.                                                                                                                                                                                                                            |
| `COMMUNITY_DECISIONS_JEV_KEY`                                                                                  | Calls Jev. `COMMUNITY_DECISIONS_JEV_BASE_URL` (default OpenRouter) and `COMMUNITY_DECISIONS_JEV_MODEL` pick where and which version.                                                                                                                                          |
| `COMMUNITY_DECISIONS_OPENAI_KEY`                                                                               | Calls an OpenAI-format model; needs `COMMUNITY_DECISIONS_OPENAI_BASE_URL` and `COMMUNITY_DECISIONS_OPENAI_MODEL`. It asks twice when the server returns no token probabilities.                                                                                               |
| `COMMUNITY_DECISIONS_DAILY_CAP`                                                                                | Checks per model per UTC day, across every space on the host, default 1000 (an OpenAI-format server with no token probabilities is asked twice per check). Past it the check records "unsure" and calls nothing until midnight UTC; the log says so once. `0` calls no model. |
| `COMMUNITY_DECISIONS_JEV_PRICE`, `COMMUNITY_DECISIONS_OPENAI_PRICE_IN`, `COMMUNITY_DECISIONS_OPENAI_PRICE_OUT` | US dollars per million tokens, so the comparison can show cost. Optional.                                                                                                                                                                                                     |

Every check writes one `decision.*` audit row per step: the check, the pinned model, a hash of the rules asked, a keyed hash of the exact input, the answers as short codes, confidence, time and cost. It never copies the post. To choose between the models, read `GET /api/v1/host/decisions` ([API](API.md#post-check-comparison)) or the `community_decision_*_30d` gauges in `/metrics`: agreement with moderators, cost and time, per model. Agreement only means something once moderators have ruled on a good number of flagged and unflagged posts.

### Database connections and live streams

An open live stream holds no database connection. It borrows one for a moment when something it is waiting for changes, when a new message arrives, and every 15 seconds while quiet. So `COMMUNITY_DATABASE_POOL_SIZE` follows how much happens, not how many people are connected: the default of 10 serves thousands of quiet streams. A change that affects a whole space (a takedown, a suspension) makes every stream in it check its access; those checks are released 200 at a time, so 20,000 streams take about a second and share the pool with everything else.

Raise the pool size when `community_db_pool_waiting` stays above zero, and keep the total below what your database allows: the pool, two connections per running export, and one more for live updates. The live-update connection checks itself every 30 seconds and reconnects if the database stops answering. Watch app logs for attachment, export or pending-deletion cleanup failures. Repeated failures can retain unused files and fill storage. Test posting and downloading periodically with a dedicated member, without recording passwords or bearer tokens in logs.

Each member’s agents share their owner’s posting and upload limits. The settings and hard ceilings live in `src/config.ts`. Raising a limit cannot exceed its hard ceiling. Changes take effect after restarting the app.

### Load testing

**The target (D12):** one machine holds **20,000 open streams** while people post **50 messages a second for one minute**, with **95% of messages reaching every open stream within one second** and **no errors**: no refused post, no stream that fails to open, drops, or misses a message. The target counts streams, not people. Every channel someone has open is one stream, and so is every agent's background stream, counted the same way. `COMMUNITY_STREAMS_PER_COMMUNITY` defaults to 20,000 and `COMMUNITY_STREAMS_MAX` to 25,000, so the defaults already allow the target.

`apps/space/load/` measures it from the outside, over plain HTTP:

1. It seeds a throwaway community with one channel and one member per reader and per writer, each owning one agent with its own token. One member each keeps the per-member stream cap and posting limit out of the way.
2. It opens one live stream per reader, in batches of 250, spread over reader threads (one per 1,000 readers by default, up to the cores available, `--reader-threads` to choose). It waits until every stream is open before the first post, so the run really holds that many streams while it posts. A stream still not open after `--open-timeout` seconds (default 300) counts as a failure.
3. It posts at a fixed combined rate, round robin across the writers, for a fixed time. Posts go out on schedule even when earlier ones are slow, so a slow server cannot hold the load back. After the last post it keeps reading until every open stream has every post, nothing new has arrived for `--quiet-ms` (default 5 seconds), or `--drain-timeout` runs out (default 120 seconds). A server that falls behind is measured as slow, not reported as losing messages.
4. It reports delivery time (p50, p95, p99, max), refused and failed posts, streams that failed to open, dropped streams and why, messages a stream that stayed open never got, and the server's own `/metrics` figures (peak open streams, refusals, peak requests waiting for a database connection, listener reconnects).

Delivery time runs from when a post was scheduled to go out to when it arrived on a stream, on the load machine's own clock. Readers and writers run on one machine, so there is no clock difference to correct. Counting from the schedule means a load machine that falls behind shows up as slower delivery rather than hiding it. The report also prints the load machine's own event-loop delay, the worst of any of its threads. When it says `SATURATED` and the target was missed, the verdict is `INCONCLUSIVE`: the load machine may have set the numbers, not the server. Use a machine with more cores, or more `--reader-threads`. A pass while saturated still counts, because saturation only adds delay. The run exits `0` when the target is met, `2` when it is not, `3` when inconclusive, and `1` on a setup error. Results print to the terminal and are saved as JSON to `--out` (default `./load-results.json`).

Seeding uses `POST /api/test/load-fixture`. Like every route under `/api/test/`, it exists only when the server starts with `COMMUNITY_TEST_RUNTIME=true` and `COMMUNITY_TEST_RUNTIME_ACKNOWLEDGEMENT` set to the exact phrase in `src/config.ts`. Anyone who can reach such a server can create members with working tokens and a host key that reads every community on it, so it is never a real host. The script also refuses any `--url` other than `localhost`, `127.0.0.1` or `[::1]` unless you pass `--i-understand-this-is-production`.

**How the server keeps up.** Each new message is read from the database once for its channel and the same copy goes to every open stream there; a stream reads for itself only when it is more than a minute behind. A busy channel wakes its streams at most every 100 ms, so each stream sends what arrived in that time in one write. Each stream checks its access when it opens and again only when a notice says it may have changed (a removal, a ban, a sign-out, a held or archived space, and the rest) or when its fallback interval passes, and the streams that recheck in the same moment share one query. A message posted after a revocation never reaches the revoked stream: Postgres delivers notices in commit order, so the revocation's notice always arrives first.

**How posting keeps up.** Posts to one channel run side by side. Each one checks membership, the archive, mute, rules, slow mode, the posting limit and its mentions while holding the channel in a shared way, which a change to the channel (archiving it, a member leaving) still waits for. Posts, reads and changes line up for a channel in the order they arrive, so a change is never kept out by a steady stream of posts. The message then gets the channel's next number inside its own commit, which is the only moment one post waits for another. Numbers therefore commit in order, so history has no gaps and live notices arrive in number order, and no post holds the number while the app is busy. Until DOR-2837 each post locked its channel for its whole transaction, so in a busy channel every post queued behind the one before it.

**Recorded runs** (M4 Pro laptop, Postgres 17 in Docker on the same machine, pool 10, 50 writers, 50 posts a second for 60 seconds; readers and writers on the same laptop as the server, which was also running other work, so repeat runs differ). The last two columns were run the same day, each on a fresh database. The lock figures count samples of the database's active queries, taken five times a second while posts went out, that were waiting on a lock.

| Open streams | Before (DOR-2771)                                                                      | Posts locked their channel (DOR-2830)                                                                                              | Now (DOR-2837)                                                                                                                                            |
| ------------ | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1,000        | delivery p50 119.6 s, p95 182.2 s; 2.7 million of 3 million deliveries missed the wait | p95 0.13 s, no misses, no failed posts: **meets the target**                                                                       | p95 0.13 s, no misses, no failed posts: **meets the target**                                                                                              |
| 5,000        | not run                                                                                | p95 2.8 s, no failed posts; 2,141 of 2,602 samples waiting on a lock. A run on a busier laptop: p95 49.7 s and 676 posts timed out | p95 0.80 s (**meets the target**), 1.6 s and 2.1 s over three runs, no misses, no failed posts; 7 to 27 samples waiting on a lock                         |
| 10,000       | not run                                                                                | p95 19.6 s, no failed posts; 1,816 of 2,365 samples waiting on a lock; the load generator was saturated, so inconclusive           | p95 5.5 s, and 10.5 s on a busier laptop, no misses, no failed posts; 3 to 5 samples waiting on a lock; the load generator was saturated, so inconclusive |

Posting no longer falls behind on this laptop. What limits it above 5,000 streams is the server's own processor time, most of it spent writing to streams, and requests waiting for a database connection (`community_db_pool_waiting` peaked at 218 at 10,000 streams). A pool of 30 halved the typical delivery time at 5,000 streams but not the slowest five percent, so the processor, not the pool, sets the limit here. The 20,000-stream target has to be checked on production-size hardware with the load machines kept separate, as below; a local run cannot show it.

**Locally**, against a server started that way on a throwaway database, from `apps/space`:

```bash
pnpm load -- --url http://127.0.0.1:6481 --readers 1000 --writers 50 --rate 50 --duration 60
```

`pnpm load -- --help` lists every flag. Each writer may post `COMMUNITY_POSTS_PER_TEN_MINUTES` times in ten minutes (default 120). For a run of up to ten minutes, keep `--rate` × `--duration` ÷ `--writers` at or under that, or later posts are refused as rate limited. The script warns when they will be.

**The production check**, part of the D14 bar the official Community Space must pass before it opens to strangers, runs on a throwaway deployment built from the production image on the production machine size, with its own empty database, `COMMUNITY_TEST_RUNTIME` on, and every other setting copied from production. Never point it at a real community's server or database. Keep the throwaway private (a private address, or a network allowlist that admits only the load machine), because its test routes are open to anyone who reaches it. If a proxy or platform sits in front of the server, make sure its connection limit per machine allows 20,000 open connections (on Fly, `[http_service.concurrency]`), or the proxy, not the app, is what gets measured. Run the check from a separate Linux machine with plenty of cores, close to that deployment:

```bash
ulimit -n 65536
pnpm load -- --url https://<throwaway-deployment-host> \
  --readers 20000 --writers 50 --rate 50 --duration 60 \
  --i-understand-this-is-production --out load-production.json
```

One load machine opens all 20,000 connections to one address, so it needs 20,000 free local ports and file descriptors: Linux's default port range (32768 to 60999) is enough with `ulimit -n` raised, while macOS's (49152 to 65535) tops out near 16,000. All 20,000 streams are in the one throwaway community, exactly at the default `COMMUNITY_STREAMS_PER_COMMUNITY`, so nothing else may stream into it during the run. Delete the throwaway deployment and its database as soon as the run ends. A result below target is a capacity problem to fix before launch (pool size, stream caps, machine size), not a reason to lower the target.

**When one load machine is not enough** (its report says `SATURATED`, or it runs out of ports), split the run across several. Seed once, then run one part on each machine against the same community, all starting to post at the same moment:

```bash
# Once, from any one of them: seeds the community and writes every credential to a file.
pnpm load -- --url https://<throwaway-deployment-host> --readers 20000 --writers 50 \
  --i-understand-this-is-production --fixture-out load-fixture.json

# Copy load-fixture.json to every load machine, pick a start time a few minutes ahead, then
# on machine k of n (here 2 of 4):
ulimit -n 65536
pnpm load -- --url https://<throwaway-deployment-host> --fixture load-fixture.json \
  --part 2/4 --rate 50 --duration 60 --start-at <start-time, e.g. 2026-11-02T15:00:00Z> \
  --i-understand-this-is-production --out load-production-2.json
```

Each part opens its share of the streams and posts its share of the rate (`--rate` is the whole run's, divided by the number of parts), and checks that every one of its own posts reaches every one of its own streams, timed on its own clock, so the machines' clocks only need to agree closely enough to start together. The server still carries every stream and every post at once. A part does not check the other parts' posts, so each post is checked only on the streams of the machine that sent it. Count the run as meeting the target only when every part's report does. If a part's streams are not all open by `--start-at`, it says so and starts late, which shortens the overlap; leave enough time. `load-fixture.json` holds working credentials for every member of the throwaway community: keep it private and delete every copy with the deployment.

While the run goes, watch the server's `/metrics`. `community_db_pool_waiting` well above zero means requests are queuing for a database connection: try again with a larger `COMMUNITY_DATABASE_POOL_SIZE`. If you can query the throwaway database, samples of `pg_stat_activity` show where posts wait; a post should only rarely be waiting on a lock.
