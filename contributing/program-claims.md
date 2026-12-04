# Program claims: claiming work from outside DorkOS

A session that runs outside DorkOS, such as a coding agent in a terminal, can claim a ticket or pull request with its own API key. DorkOS then holds the claim for it, the same way an agent's chat claims work with `work_claim`. This page covers what a program claim is, how a session gets a key, the three doors, and the rules behind them (DOR-5463).

## What a session must do to get a key

1. **The owner makes a program.** In the DorkOS app, open **Settings → Login & security → Programs** and make one. The Programs section shows once the owner account exists. Give it a name the owner will recognise ("Codex on the laptop"). Any level and either reach work: a claim asks for no permission. DorkOS shows the key **once**. Copy it then.
2. **Give the key to that session, and only that one.** `dorkos call` reads `DORKOS_API_KEY` first. If that is unset, it reads the file `<dork home>/api-key` (`~/.dork/api-key` on a normal install). It sends the key as `Authorization: Bearer <key>` on every call. For a session outside DorkOS, set the environment variable:

   ```bash
   export DORKOS_API_KEY=<the key>
   ```

   Don't use the shared `api-key` file for several sessions. Every session holding one key is the **same program**, so they can't hold claims apart from each other. Make one program per session.

3. **Don't run it from inside a DorkOS agent's shell.** A shell DorkOS started carries `DORKOS_AGENT_TOKEN`, and `dorkos call` sends it as `X-DorkOS-Agent`. A call that carries an agent's token is that agent, whatever key rides beside it, and the claim doors refuse it. Agents claim with `work_claim` in their own chat.
4. **Reach the right DorkOS.** `dorkos call` talks to `localhost` on `DORKOS_PORT` if set, otherwise on `server.port` from `<dork home>/config.json`, otherwise on 4242. Claiming and releasing are refused from a network sign-in (`403 not_from_network`); listing is not. A key also works from this computer and over Remote Access. Run the session on this computer.

The key is checked on every call, with login on or off. A key that DorkOS doesn't know, or that was revoked, turned off or has expired, gets `401`. It never falls back to the person at this computer.

### Text for a PR or a handoff note

> To claim work from a session outside DorkOS, the owner makes a program in Settings → Login & security → Programs (shown once the owner account exists). Any level and reach will do. Copy the key DorkOS shows once, and start the session with `DORKOS_API_KEY=<key>`, one program per session. The session then runs `dorkos call work-claims.create_program_claim --input '{"ref":"DOR-1234","note":"what I am doing"}'`, and claims again to renew. The session must not carry `DORKOS_AGENT_TOKEN`. Claiming is refused from a network sign-in, so run the session on this computer.

## The three doors

Each is a capability on the capability mount, so it has a REST path and is reachable by `dorkos call` (`POST /api/capabilities/{id}/invoke`).

| Capability                         | REST                                                                  | What it does                                                                       |
| ---------------------------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `work-claims.create_program_claim` | `POST /api/program-claims`, body `{ ref, note? }`                     | Claims the item, or renews this program's own claim                                |
| `work-claims.delete_program_claim` | `DELETE /api/program-claims?ref=` (encoded: `?ref=owner%2Frepo%2342`) | Releases this program's claim, `204`                                               |
| `work-claims.list_program_claims`  | `GET /api/program-claims?cursor=&limit=`                              | This program's own live claims, newest `claimedAt` first, `{ claims, nextCursor }` |

```bash
dorkos call work-claims.create_program_claim --input '{"ref":"DOR-1234","note":"fixing the login loop"}'
dorkos call work-claims.list_program_claims
dorkos call work-claims.delete_program_claim --input '{"ref":"DOR-1234"}'
# Who else holds or held it, chats included:
dorkos call work-graph.work_item_chats --input '{"ref":"DOR-1234"}'
```

`ref` is a ticket (`DOR-1234`) or a pull request (`owner/repo#42`, `PR #42`), in any case. The input names only the item, so a program can never claim as a chat or as another program. A claim's answer carries `lapsesAt`. Any call DorkOS verifies with that key keeps every claim the program holds alive, not just a claim call. To renew on purpose, or to change the note, claim again.

`list_program_claims` pages with `limit` (default 50, at most 200) and `nextCursor`. The cursor is sealed to the program that read the page: no other caller can use it.

**No MCP surface.** The outside MCP server sets `context.caller` only from a later step of the send work (spec `send-to-an-agent` item 10, D11), so a door there would see no program. Agents inside DorkOS claim through their chats.

## The rules

**The holder is a program.** A program's id is its API key's record id, and it reaches a handler only as `context.caller` (`services/core/capabilities/context/caller.ts`). That value is set by the server's one caller builder from a verified key, and it is frozen. It is never a request fact (ADR `261125-114705`, amendment 5). The work graph names a program `dork:program:<key record id>` (ADR `261122-124821`, amended).

**The `program` caller bar.** Each door declares `http.callerBar: 'program'` (`context/program-bar.ts`). The registry runs it before the input is read, whatever the door. It passes only when `context.caller` is a program. It refuses an agent's header, an agent's token sent as a bearer (which fails the key check, `401`), an approval-token retry, a browser session alone, and a call with no caller, each with the same `403 program_key_required` sentence, logged by its code only. A session cookie beside a key never gets that far: the session gate answers `401`. Compose refuses the bar with `audience: 'person'`, with an MCP surface, with a network mode and with a confirm-first hold (`declarations/narrow-declarations.ts`). The doors declare no network mode, so the mount's `not_from_network` holds.

**One claim space per owner.** `work_program_claims` has the primary key (owner account, item): all of one owner's programs share one lock. A claim on an item another of the owner's programs holds is refused `409 claim_held` ("Held by someone else."), naming no one. Across claim spaces nothing is refused. A program's claim never blocks an agent's chat (`work_claims`, one claim space per agent), and a chat's never blocks a program. Instead, each claim's answer lists the **other live holders** as private spans: `{ holder: 'chat' | 'program', startDay, label }`, where the label is "a chat" or "a program key". A chat's `work_claim` answer lists them the same way. Never a chat id, a title, a note or a program's name.

**Which refs match across chats and programs.** A program's `ref` is read as a ticket or a pull request in any spelling (`DOR-1234`, `PR #42`, `owner/repo#42`, a GitHub or Linear URL) and stored in its canonical form, so programs match each other in every spelling. A chat's claim key matches only when it is a ticket (`DOR-1234`) or a pull request written `PR #42` (`parseClaimKey`). A chat's `owner/repo#42` key is a free key: it never matches a program's claim on that pull request, and it records no edge. Reading it as that pull request would change what DOR-4972 records, so that is a change of its own.

**Release.** Only the holding program can release its claim. Another program's claim, or an item only a chat holds, is `403 forbidden` ("That belongs to someone else.", the shared refusal every door gives for someone else's thing), and that claim stays. An item nobody holds is `404 not_found`. The release takes the ref in the query (`?ref=`), never the path: Remote Access refuses an encoded `/` in a URL path (DOR-4212), and a pull request's ref holds one. A program can neither claim into nor release from an agent's claim space.

**Time.** A claim lapses two hours after the program's last verified call, the same limit as a chat's (`CLAIM_IDLE_LIMIT_MS`). The renewal listens where a key is verified (`onProgramKeyVerified`, `services/core/auth/session-gate.ts`), so it covers `/api`, a stream upgrade and `/mcp` alike. Only the program's own calls count, by the rule `context.caller` follows (`lib/http/program-call.ts`): a call carrying an agent's token is that agent's, and an approval retry has no caller, whatever key rides beside either. A claim already past the limit is not revived. Revoking a program ends its claims at once (`program.revoke` calls `onRevoked`). If that fails, the revoke still succeeds, and the sweep ends them. A key turned off or expired, which tells nobody, has its claims ended by the sweep (`program-claim-wiring.ts`), which runs at boot, every ten minutes, and before every list. That key can't make a call, so it can't renew.

**History.** Each claim and each end is an edge, `dork:program:<id>` `claims` or `released` the item, written in the lock's own transaction with W6's span index and time rule (`program-claim-links.ts`, recorded by `recordProgramClaim` in `services/work-graph/index.ts`). A lapse ends at the time it lapsed. A key's end is written by `program-removed` and reads as `released`.

**Who sees what in `work_item_chats`.** Every readable span carries `holder: 'chat' | 'program'`. Only the owner reads a program's span: the program's name (never its key's first characters or id), its note while it still holds the claim, and the times. A span whose key is gone reads as `program: { name: null, removed: true }`, never as nothing. Every other reader, agents and unnamed callers alike, gets the private span: the days, no note, no name, merged with the chats' private spans.

## Where the code is

- `apps/server/src/services/conversations/claims/program-claim-service.ts`: the lock, renewal, lapse and the key's end
- `apps/server/src/services/conversations/claims/program-claim-capabilities.ts`: the three doors
- `apps/server/src/services/conversations/claims/claim-others.ts`: the other live holders, as private spans
- `apps/server/src/services/core/capabilities/context/program-bar.ts`: the bar
- `apps/server/src/services/work-graph/reads/work-item-chats.ts`: program spans in the read
- `packages/db/src/schema/session/work-program-claims.ts`: the table
- `packages/shared/src/program-schemas.ts`: the wire shapes
