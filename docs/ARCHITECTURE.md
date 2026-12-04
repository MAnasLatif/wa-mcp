# Architecture

The design of the server, and how it is deployed and recovered. Requirements and decisions are in [SRS.md](SRS.md). Journeys are in [USERFLOW.md](USERFLOW.md).

Everything described here is implemented. What was measured or tried is named as such; what was tried with which client is in the README and in [#25](https://github.com/MAnasLatif/wa-mcp/issues/25).

## Overview

```mermaid
flowchart LR
    clients["MCP clients"] -->|"Streamable HTTP"| access
    owner["Owner's browser"] -->|"HTTPS"| pages

    subgraph server["One server process"]
        access["Access: OAuth and tokens"] --> tools["MCP tools"]
        tools --> policy["Permissions and confirmation"]
        policy --> accounts["Account manager"]
        pages["Temporary pages: sign-in, approval and webhooks"] --> policy
        pages --> accounts
        accounts --> storage["Session storage"]
        accounts -->|"New messages"| webhooks["Webhook dispatcher"]
        pages --> webhooks
    end

    accounts --> a["Browser, account A"]
    accounts --> b["Browser, account B"]
    a --> whatsapp["WhatsApp Web"]
    b --> whatsapp
    storage --> volume["Data volume of the host"]
    webhooks --> volume
    webhooks -->|"Signed HTTPS POST"| endpoint["Owner's endpoint"]
```

## Parts

| Part | Responsibility | State |
|---|---|---|
| Configuration | Read and validate environment variables at startup | Implemented |
| Access | Authenticate every client and give it its permissions | Implemented: OAuth and a static token |
| HTTP endpoint | Check the host, origin, token and size of every request before the protocol sees it | Implemented |
| MCP tools | Validate input, and separate reading, writing and destructive actions | Implemented: 79 tools |
| Permissions and confirmation | The only place that decides whether an action may run | Implemented |
| Account manager | Life cycle, isolation and recovery of each account | Life cycle and isolation implemented |
| WhatsApp adapter | The only part that uses whatsapp-web.js | Implemented |
| Session storage | Keep, restore and lock accounts and sessions on the data volume | Implemented |
| Media | Short-lived links and unmodified inline content | Implemented |
| Temporary pages | QR codes, pairing codes, approvals, client consent and webhook setup, in one shared look (`src/server/html-page.ts`) | Implemented |
| Webhooks | Store webhooks in SQLite, match new messages, sign and deliver them | Implemented |

Dependencies point one way: tools, then policy, then accounts, then storage. Tools never reach WhatsApp directly, so no tool can skip permissions or confirmation.

## Configuration

`src/config` reads environment variables once at startup. It reports every problem together, names the variable, and never prints a value. The process ends with exit code 1 when anything is invalid. The variables are listed in [`.env.example`](../.env.example).

## HTTP endpoint

`src/server` serves `/health` and `/mcp`, and the paths `/media/`, `/approve/`, `/sign-in/`, `/webhooks/`, `/disable/`, `/oauth/`, `/.well-known/oauth-*` and `/local/sign-in`, which are described below. `/health` answers without a token and reveals only that the process runs. `/mcp` checks the host, the origin and the token, in that order, and then hands the request to the MCP SDK, with a limit of 24 MiB, so that files can be sent.

The SDK keeps no state between requests, so every request gets its own protocol server and clients cannot affect each other. Both the current and the previous protocol revision are served. Outside development, only the host in `PUBLIC_URL` is accepted. TLS is ended by a reverse proxy or the hosting provider.

Logs are lines of JSON. They hold identifiers, states and counts, and never tokens, paths that are not known, or content.

## Accounts

`src/accounts` manages accounts and knows nothing about a browser. `src/whatsapp` connects one account through whatsapp-web.js, with its own browser process and profile.

- Connecting and disconnecting an account run one after another, so a profile is never open twice and no browser is left behind.
- Events of an earlier session are ignored.
- An account that fails is closed and reports why. Other accounts are not affected.
- whatsapp-web.js runs its event handlers detached. A rejection that nobody handles is logged and does not end the process, because it would disconnect every account.
- A QR code is returned only as an image or on the sign-in page, never as text, and stops being offered after ten codes without a sign-in.

Profiles stay in the volume at `/data`, which must be protected like a password.

- After a lost connection or a failed start, an account that should be connected tries again by itself after 5 seconds, 15 seconds, 45 seconds, 2 minutes and 5 minutes, and then gives up (decision D31). A successful connection starts the count over. A sign-out or an expired code needs the owner, and a conflict means that WhatsApp Web was opened elsewhere, so neither is retried. The owner's own connect or disconnect, and stopping the server, cancel a pending try. `wa_list_accounts` shows the reason and `nextRetryAt`.
- Removing an account waits for approval outside the conversation. It signs the account out of WhatsApp, within 15 seconds or by closing the browser, deletes its profile folder, and removes it from the list.

Tested with a real account: after its browser process was killed, it was connected again 11 seconds later without a QR code, after the first try at 5 seconds. A test account that was not signed in was removed through an approval, and its profile folder was gone.

## Reading

Tools reach WhatsApp only through `AccountManager.port(id)`, which returns the `WhatsAppPort` of a connected account. Its plain data types live in `src/accounts/whatsapp-port.ts`, and only `src/whatsapp/web-port.ts` implements them with whatsapp-web.js. So one account can never read another, and no tool depends on the library.

- Every list has an offset and a limit of at most 100. Messages are counted from the newest, returned oldest first within a page, and at most 1,000 back.
- Text and captions are returned unchanged. Every result with text from WhatsApp carries a notice that it is untrusted data.
- Every call into WhatsApp Web has a limit of 30 seconds, so that no tool waits forever.
- A crashed tab of WhatsApp Web closes the session as a lost connection. Before, every later call into it waited forever.
- whatsapp-web.js 1.34.8 returns whole contact objects. With 1,139 contacts that crashed the tab, so the server reads only the needed fields inside WhatsApp Web: 33 ms and 193 KB.
- A newly linked device has only recent messages. When a chat has fewer than requested, the server asks the phone for older ones, and the oldest page says so.
- The library cannot read the about text with current WhatsApp Web, so `about` is null then.

Measured with one real account: listing 96 chats took 0.4 to 0.8 seconds, a group with its members 0.3 seconds, and 1,012 contacts 0.3 seconds.

## Files

`wa_get_media` returns the file of a message exactly as WhatsApp delivered it. The port reads it with whatsapp-web.js `downloadMediaStream` in chunks of 1 MB, because large messages from the browser crashed its tab before.

- Files of at most 4 MB also come inline: JPEG, PNG, GIF and WebP as image content, every other file as an embedded resource. Larger files are not read at all.
- Every file also gets a link, `PUBLIC_URL/media/<token>`, that works for 15 minutes. The token is 32 random bytes, names one message of one account, and is never logged. At most 1,000 links are kept.
- A link is served only on the public host, with GET or HEAD. The file streams to the browser, and a download stops when no chunk arrives for 60 seconds.
- The browser always downloads the file: `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff` and a sandboxing CSP. Only types that a browser shows without running anything keep their type; HTML, SVG and every other type become `application/octet-stream`. The sender's file name loses control characters, path separators and leading dots, and is cut at 120 characters.

WhatsApp removes files from its servers after some weeks. With a real account, voice notes and stickers 27 to 41 days old could not be downloaded by either method of the library; the tool then says that WhatsApp no longer has the file.

## Dependencies

whatsapp-web.js depends on releases with known vulnerabilities. `pnpm-workspace.yaml` replaces those that have a fix. `extract-zip` has none and is not installed, because it only unpacks a browser that Puppeteer downloads, and this server never downloads one. `cross-spawn` is not installed either: only the `stdio` entry of the MCP client SDK loads it, and the tests, which alone use that SDK, connect over HTTP. Check these replacements whenever whatsapp-web.js is updated.

## Trust boundaries

| Boundary | Rule |
|---|---|
| Client to server | Every request is authenticated, and limited to the permissions of that client |
| Tool input | Validated against a schema before use |
| WhatsApp to server | Received content is untrusted data, never instructions |
| Server to host | Sessions sit on the data volume, readable only by the server's user. The host protects the disk |
| Account to account | Separate browser and profile folder |
| Approval | Given by the owner outside the conversation, so that a client cannot grant it |
| Server to webhook endpoint | Only endpoints that the owner set, on public addresses, with signed deliveries |

## Threat model

What an attacker wants is the WhatsApp accounts: to read their chats, to send in the owner's name, or to take over a session. The tables list, for each trust boundary, the threats, the protections and the tests that hold them. An open threat has an issue; an accepted one is explained in the README under Limitations.

### Client to server

The attacker has no token, or has stolen it.

| Threat | Protection | Tests |
|---|---|---|
| Calls without the token, or with a guessed one | Every `/mcp` request needs `MCP_ACCESS_TOKEN`, at least 32 characters, compared as SHA-256 digests in constant time. The guide creates 256 random bits | `access.test.ts`, `http-server.test.ts` (wrong, empty and other schemes) |
| A large body to exhaust memory before the token check | The token is checked first, and the connection closes without reading the body. Bodies are limited to 24 MiB | `http-server.test.ts` (401 without reading, 413) |
| A web page in the owner's browser calls the server, also through DNS rebinding | Only the host and origin of `PUBLIC_URL` are accepted, and `localhost` only in development | `http-server.test.ts` (host and origin) |
| The token is read on the network | HTTPS through Caddy or the tunnel. `PUBLIC_URL` must use `https` outside this computer | `configuration.test.ts` |
| A stolen token of an OAuth client | It gives only what the owner allowed that client, for at most an hour. Using an old refresh token or a code twice takes everything from the client, and `wa_revoke_client` does so at once | `oauth-store.test.ts`, `oauth-route.test.ts` |
| A stolen static token | It gives every tool for every account, until the owner changes it and restarts. Risky actions still need a PIN from the owner's own chat. **Accepted:** clients that can use OAuth should (README, Limitations) | `access.test.ts` |
| A code or a decision sent to a false client | Redirect addresses match exactly what the client registered, and an unknown one never gets a redirect. Codes need PKCE with S256, last a minute and work once. Answers name this server, and other resources are refused | `oauth-route.test.ts` |
| A client with a misleading name | Anyone can register a client. **Accepted:** the consent page says that the client chose its name, and shows where the browser goes next. The page shows the client's request only after a PIN from the owner's own chat, and nothing is allowed without it | `oauth-route.test.ts` |
| A client that asks for managing, which the owner allows by pressing Enter | The page never chooses managing by itself, also when the client asks, and says what it allows | `oauth-route.test.ts` |
| A permission that outlives a logout in the client | Some clients do not revoke at logout. `wa_list_clients` shows where each client returns, and when it was allowed and last renewed, so that the owner can revoke the stale ones; the README says so. Unused permissions end after 30 days | `oauth-route.test.ts` |
| Guessing a PIN on the consent page, or filling the owner's chat with PINs | A PIN is 6 random digits and works once, for 5 minutes. Five wrong PINs end the request. A link sends at most 3 PINs and the server at most 10 in 10 minutes, so a stranger can delay connecting a client for a few minutes, but never guess a PIN (D37, D45) | `oauth-route.test.ts`, `owner-check.test.ts` |
| Filling the volume or the memory with registrations | 30 registrations an hour, 100 clients, and bodies of at most 16 KB. Only clients that the owner never approved make room | `oauth-route.test.ts`, `oauth-store.test.ts` |

### A malicious or misled client

A client holds the token. It may be compromised, or instructed by a received message.

| Threat | Protection | Tests |
|---|---|---|
| Deleting, writing to a new number or to several chats, removing an account, or other actions that are hard to undo | They need a PIN from the owner's own chat, on a page that no client can use alone. The page runs the action that was stored when the client asked, once | `approval-store.test.ts`, `approval-tools.test.ts`, `group-tools.test.ts`, `channel-tools.test.ts` |
| Guessing a PIN on an approval or webhook page | Five wrong PINs end the request or the link. The PIN is compared in constant time, and the browser that typed it gets a session that only the link's own path receives, kept as a hash and ended with the link (D46) | `approval-store.test.ts`, `owner-check.test.ts`, `webhook-tools.test.ts` |
| A false approval page, on another address, to catch a PIN | The real page is always on the address of `PUBLIC_URL`, and a PIN works only on the link it was sent for. **Accepted:** the owner checks the address before typing a PIN (README, Limitations) | None |
| A misled client writes to strangers through an approved contact | Only a PIN from the owner's own chat approves a contact, for one account, and the page lists every number. The approval covers that contact alone, and clients can only take it back. **Accepted:** after approval, messages to that contact rely on the client's own prompt, like an existing chat | `approval-tools.test.ts`, `approved-contacts.test.ts` |
| Sending the same message again and again | A repeat within 10 minutes is refused, and an unknown result is never repeated | `send-journal.test.ts`, `send-tools.test.ts` |
| A single message to an existing chat that the owner did not want | Tools are marked as not read-only, so the client asks the owner. **Accepted:** an owner can turn those prompts off (README, Limitations) | `tool-annotations.test.ts` |
| Using an account or an action that the owner did not allow | The guard in `src/server/tool-guard.ts` is the only place that decides. A tool that the client may not use does not exist for it, and every `account_id` is checked before the tool runs. A tool that is not marked counts as a change | `tool-guard.test.ts`, `oauth-route.test.ts` |
| A client with browser tools opens an owner link itself, for example after a prompt injection | Its result says `human_only`, and the server instructions say never to open such links. The page needs a PIN that arrives in the owner's own WhatsApp chat as a security message. `AccountManager.port()` wraps every port in `shieldPort`, which hides these messages by ID and by their prefix, from every read, answers not found for every change or reply to them, and refuses texts with the prefix; the webhook listener drops them too. A PIN works for 5 minutes, once, for the action it names. Until the PIN, the page shows only its title and the PIN step, so a client that opens it learns nothing (D46). **Accepted:** a client that disconnects every account makes owner pages wait until the owner connects one again | `shielded-port.test.ts`, `owner-check.test.ts`, `webhook-tools.test.ts`, `approval-tools.test.ts`, `oauth-route.test.ts` |
| A change the owner did not make goes unnoticed | After a webhook is added, changed or deleted, or an app is allowed, an alert goes to the owner's own chat, hidden from clients, with a one-time Disable link for 24 hours. A GET only shows the page; the button pauses the webhook or revokes the app without a PIN | `alerts.test.ts`, `webhook-tools.test.ts`, `oauth-route.test.ts` |
| A page or anyone fills the owner's chat with PINs | A link sends at most 3 PINs, the server at most 10 in 10 minutes, and a new PIN deletes the previous one | `owner-check.test.ts` |

### WhatsApp to server

The attacker sends a message or a file to a connected account.

| Threat | Protection | Tests |
|---|---|---|
| A message with instructions for the AI | Every result with received text says that it is untrusted data. Risky actions need the owner. **Accepted:** this reduces the risk but cannot remove it (README, Limitations) | `read-tools.test.ts`, `detail-and-compose-tools.test.ts` (notice) |
| A file that runs in the owner's browser | Media links always download, with `nosniff`, a sandboxing CSP, and HTML, SVG and unknown types sent as `application/octet-stream`. File names lose control characters, separators and leading dots | `media-response.test.ts`, `media-tools.test.ts` |
| A received file that exploits Chromium | Chromium runs with its own sandbox, through `chromium-seccomp.json`, only loads WhatsApp Web, and runs as the user `node` in a container without capabilities. On a host that blocks the sandbox anyway, the log warns | `browser.test.ts` (detection), `deploy-files.test.ts` (profile) |
| Text that breaks the approval page | Every value on the page is escaped, and the page runs no script | `approval-tools.test.ts` |
| A huge chat or contact list that stops the server | Lists have pages of at most 100, every call into WhatsApp Web has 30 seconds, and a crashed tab closes only its own account | `read-tools.test.ts`, `web-port.test.ts`, `web-session.test.ts` |

### Links and pages

| Threat | Protection | Tests |
|---|---|---|
| Guessing a media or approval link | Tokens of 32 random bytes, valid for 15 or 10 minutes, never logged | `media-links.test.ts`, `approval-store.test.ts` |
| A media link that reaches someone else | **Accepted:** anyone with the link can download the file for 15 minutes. The link goes only to the client that asked | `media-links.test.ts` (expiry) |
| A form posted from another site | Approval posts must come from the public origin, with at most 4 KB, and the page cannot be framed | `approval-tools.test.ts` |
| Guessing or reusing a sign-in link, which shows the code that links a phone to the account | Tokens of 32 random bytes, valid for 10 minutes, never logged, and useless once the account is signed in or removed. The page runs no script, loads nothing from elsewhere and cannot be framed | `sign-in-links.test.ts`, `sign-in-route.test.ts`, `sign-in-page.test.ts` |
| A stranger links their own WhatsApp to receive the PINs | No page adds the first account. Only `/local/sign-in` does, and it answers only a direct call from the same machine, with no forwarding header, and with `MCP_ACCESS_TOKEN`. Later accounts are added by a client that may manage, and every PIN page names the account it goes to | `local-sign-in.test.ts` |
| A client asks for a pairing code for someone else's number | The code links that number to this server only if its owner types it on their phone, and WhatsApp says on the phone what it does. **Accepted:** the same as showing someone a QR code | `sign-in-route.test.ts` |

### Server to webhook endpoints

The attacker wants the account's messages to reach an endpoint of their choice, or wants to use the server to reach what only it can reach.

| Threat | Protection | Tests |
|---|---|---|
| A misled client adds a webhook to an endpoint of the attacker | Clients only get a link. Only the browser that typed a PIN from the owner's own chat sees the page and saves an endpoint, headers or a secret, and five wrong PINs end the link. A client may choose chats, which still reach only the owner's endpoint | `webhook-tools.test.ts` |
| A webhook that reaches the cloud metadata service, the host or a private network | Only https, and every address of the name must be public, checked again before each delivery. The request connects only to the checked addresses, and redirects are not followed. `http` and local addresses only in development | `endpoint.test.ts`, `webhook-tools.test.ts` |
| A forged or replayed delivery at the owner's endpoint | The owner's headers, such as a token, travel only over https. With the owner's secret, each delivery is also signed with HMAC-SHA256 over its ID, time and body, as Standard Webhooks describes; the README shows how to check it and to refuse old times and repeated IDs. **Accepted:** without a secret, the receiver relies on its token alone | `endpoint.test.ts` (test vector), `dispatcher.test.ts` |
| A delivery leaks the content of a message to whoever reads the endpoint's logs | Deliveries carry only IDs and times; the owner's system reads the message through MCP with its own permissions | `dispatcher.test.ts` |
| A header value, the secret or the endpoint reaches a client or the log | They are never shown again after the page, not even on it. Tools show only header names and the host of the endpoint, and logs only IDs, states and counts. The owner's headers cannot replace the headers that the server sets | `headers.test.ts`, `webhook-tools.test.ts`, `dispatcher.test.ts` |
| An endpoint that hangs, fails or floods the disk | 10 seconds for each try, at most 16 deliveries at a time, at most 1,000 waiting for each webhook, and the webhook is turned off after five failed deliveries in a row. Finished deliveries are dropped after a week | `dispatcher.test.ts`, `webhook-store.test.ts` |
| A page with the setup form posted from another site | The same checks as the approval page: the public origin, no script, no framing, and at most 128 KB | `webhook-tools.test.ts` |

### Server to host

The attacker reaches the host, the volume or a backup.

| Threat | Protection | Tests |
|---|---|---|
| Copying a session from the volume or a backup, which signs in without the phone | The volume belongs to the server's user, folders have mode 700 and files 600. **Accepted:** the host protects its disk and backups; the guide says to keep backups as private as a password, and the owner can sign any session out on the phone under Linked devices | `account-store.test.ts` (modes) |
| Root on the host | **Accepted:** root can read the volume and the memory of the process. Use a host that only the owner can reach | None |
| Escaping the container | The process runs as `node`, without capabilities, with `no-new-privileges`, behind `tini` | Manual: `docker inspect` of the Compose setup |
| Two servers on one volume, which damages the sessions | A lock that is renewed every 5 seconds. A second server refuses to start | `volume-lock.test.ts`, `startup.test.ts` |
| Tokens, passwords or messages in the logs | Logs hold identifiers, states and counts; configuration errors name only the variable | `logger.test.ts`, `http-server.test.ts`, `configuration.test.ts` |

### Account to account

| Threat | Protection | Tests |
|---|---|---|
| One account reads or sends through another | Each account has its own browser and profile folder, and tools reach WhatsApp only through `AccountManager.port(id)` | `account-manager.test.ts` |
| One failing account stops the others | A failed session closes alone, and an unhandled rejection is logged instead of ending the process | `account-manager.test.ts`, `web-session.test.ts` |

### Supply chain

| Threat | Protection | Tests |
|---|---|---|
| A compromised dependency | Locked dependencies, `pnpm audit` in CI, and replacements for releases with known flaws (Dependencies) | CI |
| A changed workflow action | Actions are pinned to commit SHAs, and every job starts without permissions | `actionlint` |
| A changed image | Every image has an SBOM and signed build provenance, which `gh attestation verify` checks | Release workflow |
| WhatsApp blocks the number | **Accepted:** the library is unofficial (README, Limitations) | None |

## Session storage

Sessions stay on the data volume that Docker mounts at `/data` (decisions D21 and D25). No third-party storage is used.

```mermaid
flowchart TD
    start["Server starts"] --> lock{"server.lock renewed in the last 20 seconds?"}
    lock -->|"Yes, and renewed again while waiting"| refuse["Refuse to start: another server uses the volume"]
    lock -->|"No, or expired"| take["Take the lock and renew it every 5 seconds"]
    take --> listen["Answer requests"]
    listen --> restore["Read accounts.json"]
    restore --> reconnect["Connect again each account marked connect"]
```

| File on the volume | Content |
|---|---|
| `accounts.json` | ID, name and whether each account connects at startup |
| `server.lock` | A random owner and the time of the last renewal |
| `approved-contacts.json` | The contacts that the owner approved for each account, with the number as approved and the time (D42) |
| `oauth.json` | The registered clients, what the owner allowed each, and hashes of refresh tokens and client secrets |
| `webhooks.db` | Webhooks with the owner's headers and secrets, their chosen chats, and their deliveries, in SQLite. A delivery holds only the IDs of a message |
| `session-<account id>/` | The browser profile that whatsapp-web.js `LocalAuth` keeps, so a session survives a restart without a copy step |

- The folder is set to mode 700 and the files to 600 at startup.
- `accounts.json` is written to a temporary file and renamed, so a crash never leaves half a list. Writes run in order, and a clean stop waits for the last one. A failed write is logged, and the server keeps running.
- An account connects at startup when the owner connected it and did not disconnect it. A sign-out or an expired QR code clears the mark, because only the owner can sign in again. A conflict or a lost connection keeps it.
- A damaged `accounts.json` is renamed to `accounts.json.damaged-<time>` and reported, and the server starts without accounts. The session folders stay, so nothing is lost.
- Only one server may use a volume. A clean stop deletes the lock, so a restart takes the volume at once. After a crash, the next server waits until the old lock expires, about 20 seconds, and takes it over. A server that loses its lock stops.
- Chromium writes the host name into the profile's `SingletonLock`. A recreated container has a new host name, so the server deletes those marks before it opens a profile. The volume lock makes this safe.
- A session folder is deleted only when the owner removes the account or WhatsApp confirms a logout.
- `webhooks.db` has a versioned schema, applied in one transaction at startup. A damaged database is renamed to `webhooks.db.damaged-<time>` and reported, and the server starts without webhooks.

Measured with the Docker image and one processor, for an account signed in with a phone: after `docker compose down` and `up`, it was connected again 17 seconds after the start. After the server process was killed, Docker restarted the container and the account was connected again after 37 seconds, of which about 20 were the wait for the old lock. Neither needed a new QR code. A second container on the same volume refused to start after 20 seconds, with exit code 1.

Backups are snapshots of the disk, made by the host, or one archive that `tar` writes through a pipe from the stopped container. A pipe, because the server's user cannot write into a folder of the host that belongs to root. To move a server, stop it and restore the archive into the new server's volume before its first start.

## Sending

Ordinary sends and changes need a preview and the client's own prompt (decision D27). Every tool that sends or changes is marked as not read-only, so clients ask the owner before it runs, and its description asks the client to show the account, the chat and the content first.

- A message, a file or a forward goes only to a chat in the account's chat list, to a contact that the owner approved for the account, or to the account's own chat, which reaches nobody else (decisions D29 and D42). Any other chat is a new recipient, which needs approval outside the conversation: for one message with `wa_send_to_new_chat`, or ahead of time, without a message, with `wa_approve_contacts`. Either approval lets later messages to that contact go with the client's own prompt.
- A send is recorded in a journal before it is handed to WhatsApp, keyed by a hash of the account, the chat, the content and the reply. The same send within 10 minutes is refused, unless the client sets `allow_repeat`. The journal keeps no content.
- whatsapp-web.js waits until WhatsApp's server has the message. If that takes more than 30 seconds, or any error follows the hand-over, the result is reported as unknown and recorded. The server never repeats it, and a repeat asks the client to read the chat first.
- Files are sent from base64, up to 16 MB, as WhatsApp chooses or as a document, voice note or sticker. Requests may therefore be 24 MB, but only after the token was checked.
- Edits are allowed only on the account's own messages; WhatsApp accepts them for 15 minutes.
- A video sent from the packaged Chromium arrives as a video. WhatsApp Web packs it again before it uploads it, so its bytes change slightly (an MP4 of 30,382 bytes came back with 30,085); a document is sent unchanged.

- An event goes, like a poll, only to an existing chat and once. It has no call link, and it cannot be changed or canceled afterwards (decision D34). Answering an event is an ordinary change.
- A channel's picture and allowed reactions change through `wa_update_channel`. The library's codes for reactions are 0 for none, 1 for the six basic ones and 2 for all.

Tested with a real account, in its own chat: an event was sent in 0.8 seconds and read back with its name, description, times and place; answering it took 0.66 seconds, and taking the answer back 0.63 seconds. A temporary channel took a new picture in 0.83 seconds and each reaction setting in about 0.67 seconds, and was then deleted through an approval.

Measured with a real account, in its own chat: a video of 30 KB took 1.6 seconds, a message 1.3 seconds, a reaction or an edit about 0.65 seconds, a star 0.27 seconds, and a document of 2 KB 4.2 seconds. The document came back through `wa_get_media`, inline and through its link, with the same SHA-256 as the original.

## Library coverage

whatsapp-web.js 1.34.8 has 176 public methods, many of them duplicates, such as `Client.archiveChat` and `Chat.archive`. Tools group related methods by risk, so that a client can approve each group separately, instead of offering one tool for each method.

Tested with a real WhatsApp Business account, in its own chat:

- A poll, a vote, its details with the vote and the receipts, a location and a contact card all worked, in 0.3 to 0.8 seconds.
- Status updates of 14 contacts, 4 labels, blocked contacts, common groups and the own profile picture were read.
- whatsapp-web.js returns nothing instead of an empty list for a message without reactions, so the port reads that as none.
- `Client.getPinnedMessages` fails with current WhatsApp Web, so pins are read through the chat.
- Pinning and unpinning failed inside WhatsApp Web in the account's own chat. The tool says so; pinning in other chats is not verified.

Groups and contacts follow D27: changing a group's settings, its picture or invite, joining, adding members, answering join requests, unblocking, saving a contact and the own profile are ordinary. Removing members, admin changes, leaving, blocking, creating a group with members and deleting a saved contact wait for the owner's approval. A tool that does both, such as `wa_manage_group_members`, is marked as destructive. With the real account, which is an admin of none of its six groups, every invite request got a clear refusal, and an invalid invite code was reported as such. Changes to groups, contacts and the profile were tested only with fakes, because they would reach other people.

Channels, statuses and chat deletion follow D27 and D28: following, creating and changing a channel and accepting an admin invitation are ordinary; a status, a channel post, deleting a status or a chat, and inviting, removing or handing over channel admins wait for approval. A status and a channel post use the send journal, so an unknown result is never repeated. With the real account, a channel search found 19 channels and the posts of one were read with `wa_read_messages`. Customer notes failed inside the library: whatsapp-web.js 1.34.8 looks for a notes setting that current WhatsApp Web no longer has, so the tools say so. Posting, following, creating and deleting were tested only with fakes.

### Every method of the library

`src/whatsapp/library-coverage.ts` holds this list, and a test fails when the installed library has a method that it does not name, when it names a tool that does not exist, or when this table differs.

| Method | Tool, or why there is none |
|---|---|
| `Client.inject` | Used by the server itself, not by a tool. |
| `Client.initialize` | `wa_connect_account` |
| `Client.requestPairingCode` | `wa_request_pairing_code` |
| `Client.cancelPairingCode` | Not offered: connecting the account again gives a QR code again. |
| `Client.attachEventListeners` | Used by the server itself, not by a tool. |
| `Client.initWebVersionCache` | Used by the server itself, not by a tool. |
| `Client.destroy` | `wa_disconnect_account` |
| `Client.logout` | `wa_remove_account` |
| `Client.getWWebVersion` | Used by the server itself, not by a tool. |
| `Client.setDeviceName` | WhatsApp names the linked device; the server does not rename it. |
| `Client.sendSeen` | `wa_update_chat` |
| `Client.sendMessage` | `wa_send_message` |
| `Client.sendReaction` | `wa_react_to_message` |
| `Client.sendChannelAdminInvite` | `wa_manage_channel` |
| `Client.searchMessages` | `wa_search_messages` |
| `Client.getChats` | `wa_list_chats` |
| `Client.getChannels` | `wa_list_channels` |
| `Client.getChatById` | `wa_get_chat` |
| `Client.getChannelByInviteCode` | `wa_get_channel_by_invite` |
| `Client.getContacts` | `wa_list_contacts` |
| `Client.getContactById` | `wa_get_contact` |
| `Client.getMessageById` | `wa_get_message_details` |
| `Client.getPinnedMessages` | `wa_get_pinned_messages` |
| `Client.getInviteInfo` | `wa_get_invite_info` |
| `Client.acceptInvite` | `wa_join_group` |
| `Client.acceptChannelAdminInvite` | `wa_manage_channel` |
| `Client.revokeChannelAdminInvite` | `wa_manage_channel` |
| `Client.demoteChannelAdmin` | `wa_manage_channel` |
| `Client.acceptGroupV4Invite` | An invite sent as a message also has a link; join with wa_join_group. |
| `Client.setStatus` | `wa_update_my_profile` |
| `Client.setDisplayName` | `wa_update_my_profile` |
| `Client.getState` | Used by the server itself, not by a tool. |
| `Client.sendPresenceAvailable` | Typing and online state are not offered; WhatsApp Web keeps its own. |
| `Client.sendPresenceUnavailable` | Typing and online state are not offered; WhatsApp Web keeps its own. |
| `Client.archiveChat` | `wa_update_chat` |
| `Client.unarchiveChat` | `wa_update_chat` |
| `Client.pinChat` | `wa_update_chat` |
| `Client.unpinChat` | `wa_update_chat` |
| `Client.muteChat` | `wa_update_chat` |
| `Client.unmuteChat` | `wa_update_chat` |
| `Client.markChatUnread` | `wa_update_chat` |
| `Client.getProfilePicUrl` | `wa_get_profile_picture` |
| `Client.getCommonGroups` | `wa_get_common_groups` |
| `Client.resetState` | Used by the server itself, not by a tool. |
| `Client.isRegisteredUser` | `wa_find_number` |
| `Client.getNumberId` | `wa_find_number` |
| `Client.getFormattedNumber` | Formatting a phone number is left to the client. |
| `Client.getCountryCode` | Formatting a phone number is left to the client. |
| `Client.createGroup` | `wa_create_group` |
| `Client.createChannel` | `wa_create_channel` |
| `Client.subscribeToChannel` | `wa_follow_channel` |
| `Client.unsubscribeFromChannel` | `wa_follow_channel` |
| `Client.transferChannelOwnership` | `wa_manage_channel` |
| `Client.searchChannels` | `wa_list_channels` |
| `Client.deleteChannel` | `wa_manage_channel` |
| `Client.getLabels` | `wa_list_labels` |
| `Client.getBroadcasts` | `wa_list_status_updates` |
| `Client.getBroadcastById` | `wa_list_status_updates` |
| `Client.revokeStatusMessage` | `wa_delete_status` |
| `Client.getLabelById` | `wa_list_labels` |
| `Client.getChatLabels` | Use wa_list_labels with a label_id to see the chats of a label. |
| `Client.getChatsByLabelId` | `wa_list_labels` |
| `Client.getBlockedContacts` | `wa_list_blocked_contacts` |
| `Client.setProfilePicture` | `wa_set_profile_picture` |
| `Client.deleteProfilePicture` | `wa_set_profile_picture` |
| `Client.addOrRemoveLabels` | `wa_set_chat_labels` |
| `Client.getGroupMembershipRequests` | `wa_get_membership_requests` |
| `Client.approveGroupMembershipRequests` | `wa_manage_group_members` |
| `Client.rejectGroupMembershipRequests` | `wa_manage_group_members` |
| `Client.setAutoDownloadAudio` | A setting of the WhatsApp Web session; the server keeps WhatsApp's defaults. |
| `Client.setAutoDownloadDocuments` | A setting of the WhatsApp Web session; the server keeps WhatsApp's defaults. |
| `Client.setAutoDownloadPhotos` | A setting of the WhatsApp Web session; the server keeps WhatsApp's defaults. |
| `Client.setAutoDownloadVideos` | A setting of the WhatsApp Web session; the server keeps WhatsApp's defaults. |
| `Client.setBackgroundSync` | A setting of the WhatsApp Web session; the server keeps WhatsApp's defaults. |
| `Client.getContactDeviceCount` | The number of a contact's devices is not useful to a client. |
| `Client.syncHistory` | `wa_read_messages` |
| `Client.createCallLink` | Calls are out of scope (SRS section 4). |
| `Client.sendResponseToScheduledEvent` | `wa_respond_to_event` |
| `Client.saveOrEditAddressbookContact` | `wa_save_contact` |
| `Client.deleteAddressbookContact` | `wa_save_contact` |
| `Client.getContactLidAndPhone` | Used by the server itself, not by a tool. |
| `Client.addOrEditCustomerNote` | `wa_set_customer_note` |
| `Client.getCustomerNote` | `wa_get_customer_note` |
| `Client.getPollVotes` | `wa_get_message_details` |
| `Message.reload` | Used by the server itself, not by a tool. |
| `Message.getChat` | `wa_get_chat` |
| `Message.getContact` | `wa_get_contact` |
| `Message.getMentions` | Mentioned IDs are in the message text; read a contact with wa_get_contact. |
| `Message.getGroupMentions` | Mentioned IDs are in the message text; read a contact with wa_get_contact. |
| `Message.getQuotedMessage` | `wa_get_message_details` |
| `Message.reply` | `wa_send_message` |
| `Message.react` | `wa_react_to_message` |
| `Message.acceptGroupV4Invite` | An invite sent as a message also has a link; join with wa_join_group. |
| `Message.forward` | `wa_forward_message` |
| `Message.downloadMedia` | `wa_get_media` |
| `Message.downloadMediaStream` | `wa_get_media` |
| `Message.delete` | `wa_delete_message` |
| `Message.star` | `wa_star_message` |
| `Message.unstar` | `wa_star_message` |
| `Message.pin` | `wa_pin_message` |
| `Message.unpin` | `wa_pin_message` |
| `Message.getInfo` | `wa_get_message_details` |
| `Message.getOrder` | Orders and payments are not offered; WhatsApp Web shows them only to some business accounts. |
| `Message.getPayment` | Orders and payments are not offered; WhatsApp Web shows them only to some business accounts. |
| `Message.getReactions` | `wa_get_message_details` |
| `Message.edit` | `wa_edit_message` |
| `Message.editScheduledEvent` | WhatsApp Web no longer has the module that whatsapp-web.js 1.34.8 uses to edit events (#79). |
| `Message.getPollVotes` | `wa_get_message_details` |
| `Message.vote` | `wa_vote_poll` |
| `Chat.sendMessage` | `wa_send_message` |
| `Chat.sendSeen` | `wa_update_chat` |
| `Chat.clearMessages` | `wa_delete_chat` |
| `Chat.delete` | `wa_delete_chat` |
| `Chat.archive` | `wa_update_chat` |
| `Chat.unarchive` | `wa_update_chat` |
| `Chat.pin` | `wa_update_chat` |
| `Chat.unpin` | `wa_update_chat` |
| `Chat.mute` | `wa_update_chat` |
| `Chat.unmute` | `wa_update_chat` |
| `Chat.markUnread` | `wa_update_chat` |
| `Chat.fetchMessages` | `wa_read_messages` |
| `Chat.sendStateTyping` | Typing and online state are not offered; WhatsApp Web keeps its own. |
| `Chat.sendStateRecording` | Typing and online state are not offered; WhatsApp Web keeps its own. |
| `Chat.clearState` | Typing and online state are not offered; WhatsApp Web keeps its own. |
| `Chat.getContact` | `wa_get_contact` |
| `Chat.getLabels` | Use wa_list_labels with a label_id to see the chats of a label. |
| `Chat.changeLabels` | `wa_set_chat_labels` |
| `Chat.getPinnedMessages` | `wa_get_pinned_messages` |
| `Chat.syncHistory` | `wa_read_messages` |
| `Chat.addOrEditCustomerNote` | `wa_set_customer_note` |
| `Chat.getCustomerNote` | `wa_get_customer_note` |
| `GroupChat.addParticipants` | `wa_manage_group_members` |
| `GroupChat.removeParticipants` | `wa_manage_group_members` |
| `GroupChat.promoteParticipants` | `wa_manage_group_members` |
| `GroupChat.demoteParticipants` | `wa_manage_group_members` |
| `GroupChat.setSubject` | `wa_update_group` |
| `GroupChat.setDescription` | `wa_update_group` |
| `GroupChat.setAddMembersAdminsOnly` | `wa_update_group` |
| `GroupChat.setMessagesAdminsOnly` | `wa_update_group` |
| `GroupChat.setInfoAdminsOnly` | `wa_update_group` |
| `GroupChat.deletePicture` | `wa_set_profile_picture` |
| `GroupChat.setPicture` | `wa_set_profile_picture` |
| `GroupChat.getInviteCode` | `wa_get_group_invite` |
| `GroupChat.revokeInvite` | `wa_update_group` |
| `GroupChat.getGroupMembershipRequests` | `wa_get_membership_requests` |
| `GroupChat.approveGroupMembershipRequests` | `wa_manage_group_members` |
| `GroupChat.rejectGroupMembershipRequests` | `wa_manage_group_members` |
| `GroupChat.leave` | `wa_leave_group` |
| `Channel.getSubscribers` | The followers of a channel are personal data that only its admins see; not offered. |
| `Channel.setSubject` | `wa_update_channel` |
| `Channel.setDescription` | `wa_update_channel` |
| `Channel.setProfilePicture` | `wa_update_channel` |
| `Channel.setReactionSetting` | `wa_update_channel` |
| `Channel.mute` | `wa_update_chat` |
| `Channel.unmute` | `wa_update_chat` |
| `Channel.sendMessage` | `wa_post_to_channel` |
| `Channel.sendSeen` | `wa_update_chat` |
| `Channel.sendChannelAdminInvite` | `wa_manage_channel` |
| `Channel.acceptChannelAdminInvite` | `wa_manage_channel` |
| `Channel.revokeChannelAdminInvite` | `wa_manage_channel` |
| `Channel.demoteChannelAdmin` | `wa_manage_channel` |
| `Channel.transferChannelOwnership` | `wa_manage_channel` |
| `Channel.fetchMessages` | `wa_read_messages` |
| `Channel.deleteChannel` | `wa_manage_channel` |
| `Contact.getProfilePicUrl` | `wa_get_profile_picture` |
| `Contact.getFormattedNumber` | Formatting a phone number is left to the client. |
| `Contact.getCountryCode` | Formatting a phone number is left to the client. |
| `Contact.getChat` | `wa_get_chat` |
| `Contact.block` | `wa_block_contact` |
| `Contact.unblock` | `wa_block_contact` |
| `Contact.getAbout` | `wa_get_contact` |
| `Contact.getCommonGroups` | `wa_get_common_groups` |
| `Contact.getBroadcast` | `wa_list_status_updates` |
| `Broadcast.getChat` | `wa_list_status_updates` |
| `Broadcast.getContact` | `wa_get_contact` |
| `ClientInfo.getBatteryStatus` | Not available with multi-device WhatsApp. |

## Sign-in page and pairing code

QR codes are shown only on this page (decision D41): it replaces the code as WhatsApp does, and says when the scan and the sign-in are complete. A phone cannot scan its own screen, so a pairing code is offered too (SRS section 6).

- `wa_get_sign_in_code` waits up to 10 seconds for a code, and returns a link, `PUBLIC_URL/sign-in/<token>`. The token is 32 random bytes and is never logged. An account has one link at a time, so asking again gives the same page. It works for 10 minutes, and stops once the account is signed in or removed. At most 100 links are kept.
- The page shows the current QR code as inline SVG on a white ground, which phones read in either theme, or the pairing code once there is one. After the scan it says "Scan complete" while WhatsApp signs in, and then "Sign-in complete". It loads itself again every 10 seconds with a `refresh` meta tag, so it needs no script. It uses the headers of the approval page: `default-src 'none'`, no framing, no caching, and no referrer to other sites. It follows the system theme, uses relative sizes, and gives the QR code a text alternative.
- `wa_request_pairing_code` asks WhatsApp for an 8-character code for the account's own number, while the account waits for sign-in. WhatsApp shows a notification on that phone and replaces the code about every three minutes; the server keeps the latest one for the page and for `wa_get_sign_in_code`. A request waits at most 30 seconds.

Tested with a real number: the page opened through the public address with its QR code and headers, a pairing code came in 0.9 seconds, the page and `wa_get_sign_in_code` then showed it, and the link answered 404 after the test account was removed.

## OAuth and permissions

The server is its own authorization server, as the MCP authorization specification describes it (decision D36). It is always on; `MCP_ACCESS_TOKEN` keeps working for clients that cannot use OAuth, with every permission.

```mermaid
sequenceDiagram
    participant Client as MCP client
    participant Server
    actor Owner
    Client->>Server: /mcp without a token
    Server-->>Client: 401 and where the metadata is
    Client->>Server: Metadata, then register
    Client->>Owner: Opens /oauth/authorize
    Owner->>Server: Send PIN, then the PIN from the own chat
    Server-->>Owner: The client's request
    Owner->>Server: Accounts and actions
    Server-->>Client: Code, through the owner's browser
    Client->>Server: Code and PKCE verifier
    Server-->>Client: Access token and refresh token
    Client->>Server: /mcp with the access token
    Server-->>Client: Only the allowed tools
```

| Endpoint | Standard |
|---|---|
| `/.well-known/oauth-protected-resource` and `/.well-known/oauth-protected-resource/mcp` | RFC 9728 |
| `/.well-known/oauth-authorization-server` | RFC 8414 |
| `/oauth/register` | Dynamic client registration, RFC 7591, with or without a client secret |
| `/oauth/authorize` | Code with PKCE S256, resource indicator (RFC 8707) and issuer (RFC 9207) |
| `/oauth/token` | Codes and refresh tokens |
| `/oauth/revoke` | RFC 7009 |

- A code lasts one minute, an access token one hour, and a refresh token 30 days from its last use. A refresh token is replaced on every use. Codes and access tokens live only in memory, so after a restart a client refreshes.
- The owner chooses the accounts in one place, reading or also sending and changing, and, under More options, managing. Only an account that is the only one is chosen in advance; reading and sending wait for the owner's choice. Managing gives all accounts, because it can add and remove any. The server sets the default account for reading to the only account that the client can use, and to none when it can use several (D44).
- Every request builds its tools anew for its client, from what the owner allows at that moment, so a change or a revocation counts at once.
- Reading tools use the client's default account when `account_id` is left out. Sending and changing always name it.
- Removing an account takes it from every client. A client that loses its last account has none, and never all.
- The consent page alone names the client's address in `form-action`, because browsers otherwise block the redirect after the form.

Tested with the official MCP client SDK, which discovered the server, registered, signed in, and refreshed by itself after a restart. Tested in Chromium against a throwaway server: the page fits a width of 360 pixels, a wrong PIN was refused, allowing led back to the client with a code, the token listed 23 tools and none that sends or manages, and denying led back with an error. Each of 18 checks was then broken on purpose: the tests noticed 16, and the other two are repeated by a second check. ChatGPT, Codex and Claude Code themselves were not connected yet (#16).

## Approval outside the conversation

Deleting, a new recipient and several recipients need the owner's approval outside the conversation (section 8 and D27). The tool only stores the action and returns a link; the owner decides on a page that no client can use alone (decision D30).

```mermaid
sequenceDiagram
    participant Client as MCP client
    participant Server
    actor Owner
    Client->>Server: wa_delete_message
    Server->>Server: Store the exact action
    Server-->>Client: approval_id and link
    Client-->>Owner: The link
    Owner->>Server: Open the page
    Server-->>Owner: Only the PIN step
    Owner->>Server: Pick an account, Send PIN
    Server->>Owner: PIN in the account's own chat, hidden from clients
    Owner->>Server: The PIN
    Server-->>Owner: Account, chat and content, escaped
    Owner->>Server: Approve
    Server->>Server: Run the stored action once
    Client->>Server: wa_get_approval
    Server-->>Client: done and the result
```

- A request names a public ID for the client and a secret token of 32 random bytes for the page. It runs the action that was stored when the client asked, so the client cannot change it afterwards. It runs at most once: the state changes before the action starts.
- A request expires after 10 minutes. Five wrong PINs lock it. Decline needs no PIN. At most 200 requests are kept, in memory, so a restart forgets them.
- The page has no script, a CSP of `default-src 'none'`, no framing, and forms only to itself. Every value is escaped. Posts must come from the public origin, and a form larger than 4 KB is refused.
- An approved send uses the same journal as ordinary sends, so an unknown result is reported and never repeated. Messages to several chats are sent one after another, and each gets its own result.
- A failed action shows only messages that were written for the caller.

Tested with a real account in its own chat, by a script that posted the form with the public origin: the page showed the message only after the PIN, a wrong PIN got 403, and Approve deleted the message for everyone in 0.3 seconds. WhatsApp Web listed the message for a few more seconds before it disappeared.

## Owner check

`src/owner-check` confirms the owner on the approval, webhook and consent pages (D45). `SelfChatMessenger` writes security messages to an account's own chat through `AccountManager.ownerPort()`, the only port without the shield: it registers the message ID after sending, and the text starts with `🔐 wa-mcp`. `OwnerCheck` keeps one PIN state per link in memory, keyed by page and token: the PIN, its account, the action line it was sent for, and its expiry. Wrong PINs use the page's own attempt counter; a used, expired or replaced PIN is deleted for everyone, best effort. `OwnerAlerts` and `DisableLinks` send the alert after a change and serve `/disable/<token>`, which needs the public origin for its POST. Until the right PIN, a page shows only its title, one line and the PIN step. The right PIN gives the browser a session cookie named after the link, with `HttpOnly`, `Secure`, `SameSite=Strict` and the page's own `Path`; it lasts 30 minutes at most and ends with the link, and the server keeps only its hash (D46). All of it is in memory: a restart ends PINs, sessions and Disable links, and the prefix keeps old security messages hidden.

With no connected account, owner pages say to connect one first. `node dist/connect-account.js <name>`, run inside the container, posts to `/local/sign-in` on `127.0.0.1` with `MCP_ACCESS_TOKEN`. The server adds the account, or reuses one with that name, starts it and answers with a sign-in link, which the command prints.

## Webhooks

A webhook sends new messages from chosen chats of an account to the owner's endpoint (decisions D38 to D40). Only the owner adds one or changes where it sends; clients choose its chats and manage it.

```mermaid
sequenceDiagram
    participant Client as MCP client
    participant Server
    actor Owner
    participant Endpoint as Owner's endpoint
    Client->>Server: wa_get_webhook_setup_link
    Server-->>Client: One-time link
    Client-->>Owner: The link
    Owner->>Server: Send PIN, then the PIN from the own chat
    Owner->>Server: Address, own headers and secret
    Server->>Server: Check the address and store
    Client->>Server: wa_set_webhook_chats
    Note over Server: Later, someone writes in a chosen chat
    Server->>Server: Store the delivery
    Server->>Endpoint: POST with the message IDs and the owner's headers
    Endpoint-->>Server: 2xx
    Server->>Server: Mark delivered, drop the content
```

- `src/whatsapp` reports the library's `message` event, which fires only for messages from others. Statuses, broadcast lists and channel posts are left out. The account manager passes the event on only for the current session of the account.
- For a webhook with chosen chats, the server asks WhatsApp Web once for the other ID of a person, with `getContactLidAndPhone`, because a chat chosen as `923001234567@c.us` can receive a message as `123@lid`. Groups need no lookup, and a lookup that fails or takes 10 seconds keeps only the chat's own ID.
- A delivery holds only the IDs of the account, the chat, the sender and the message, and the time; the owner's system reads the message through MCP. It is stored before it is sent, so that a restart sends it. Deliveries go out at once and side by side, up to 16 at a time, so messages that arrive together are reported together; each failed one is tried again on its own. A try that ends without a status from 200 to 299 is repeated after 5 seconds, 30 seconds, 2, 10, 30 and 60 minutes. A failed delivery counts against the webhook, and a successful one resets the count.
- Pausing a webhook, changing its endpoint, headers or secret, or turning it off cancels its waiting deliveries, so old messages never arrive late at a new address.
- The page opens only after a PIN from the owner's own chat (D46), then asks in three numbered steps: a name, the web address and the chats. Saving needs no second confirmation. The same session also deletes an existing webhook. Headers, the signing secret and chat IDs typed by hand sit under "More options". It lists up to 500 chats of the account as rows with a round letter avatar, newest first, groups apart from contacts. It works also while the account is disconnected, without the list.

## Environments

Development, staging and production use separate volumes, tokens and WhatsApp numbers. `NODE_ENV` names the environment, and production requires HTTPS.

## Deployment

The `Dockerfile` builds the server in one stage and copies only the compiled code and the production dependencies into the image, which adds Debian's Chromium and `tini`. The process runs as the user `node`, `tini` forwards signals and collects the processes that browsers leave behind, and the health check calls `/health`, on 3000 when `PORT` is empty, as the server does. `compose.yaml` runs the image without capabilities, with no swap, with the volume `sessions` for the accounts, and with a memory limit of `MEMORY`, 1536 MB by default.

There is one Compose file for each way to run the server (decision D33), all in the repository root:

| File | Image | Also starts | Use |
|---|---|---|---|
| `compose.yaml` | Published, `ghcr.io/manaslatif/wa-mcp`, or the version in `IMAGE` | Caddy | A server, without the source |
| `compose.dev.yaml` | Built from the source, `wa-mcp:local` | Nothing | Development at `http://localhost:3000` |
| `compose.tunnel.yaml` | Built from the source, `wa-mcp:local` | `cloudflared` | A test with Claude on a computer |

`compose.dev.yaml` extends the server of `compose.yaml`, and `compose.tunnel.yaml` extends that of `compose.dev.yaml`, so the server's settings are written once. All three belong to the Compose project of their folder and share its volume `sessions`, so switching keeps the accounts; the volume lock lets only one run at a time. A test checks that the README shows `compose.yaml` exactly, that it needs no source, and that `.env.example` names every setting the files use.

The server runs only in its Docker image (decision D25). It uses the image's Chromium through the wrapper `/usr/local/bin/chromium-background`, and never a browser of the device. Started outside the image, it stops and says to use Docker Compose. At startup it starts the browser once, headless, with its sandbox and a temporary profile. If that works, sessions keep the sandbox. If not, they run with `--no-sandbox`, and the log has the warning `browser.sandbox`. Docker's default seccomp profile blocks the user namespaces that the sandbox needs, so the Compose files use `chromium-seccomp.json` (decision D35): Docker 29.10.1's default profile, plus an allow rule for `chroot`, `clone` and `unshare`. Those three were found by trying each smaller set; without any one of them the sandbox fails. The container still drops every capability and keeps `no-new-privileges`. With it, the check passes, the log says `browser.sandbox` with `on`, and no browser process has `--no-sandbox`. Tested with the real account: it connected again in 12 seconds, used about 600 MB, and read chats and downloaded a file as before. A host that limits user namespaces in another way still falls back, with the warning.

The image starts Chromium at the lowest priority, so that the server keeps answering while a browser loads WhatsApp Web. With a tenth of a processor, Chromium otherwise took all of it and the server missed its health checks for three minutes.

Measured with the Docker image and one processor, for one account signed in with a phone:

| Measure | Value |
|---|---|
| Memory of the container while connected and idle | 547 to 595 MB |
| Highest memory, while syncing after a reconnect | 714 MB |
| Processor while connected and idle | 2 to 3% of one processor |
| From connecting to the first QR code | 17 to 20 s |

Plan about 700 MB for each connected account, plus about 100 MB for the server, and set `MEMORY` to match. The default fits two accounts.

### Public servers

On a server, `compose.yaml` starts Caddy next to the server (decisions D24 and D33). Caddy's `reverse-proxy` command takes its address from `PUBLIC_URL`, gets a certificate from Let's Encrypt, renews it, and redirects HTTP to HTTPS. It keeps the Host header, so the server's host check still applies. Certificates stay in the volume `certificates`. Caddy waits until the server is healthy.

```mermaid
flowchart LR
    client["MCP client"] -->|"HTTPS 443"| caddy["Caddy"]
    caddy -->|"HTTP, Compose network"| server["wa-mcp"]
    server --> sessions[("Volume sessions")]
    caddy --> certificates[("Volume certificates")]
```

Tested on one machine with `PUBLIC_URL=https://localhost` and `NODE_ENV=production`, where Caddy uses its own local authority instead of Let's Encrypt:

- `/health` answered 200 and `/mcp` answered 401 without a token. HTTP redirected with 308.
- An MCP client connected over HTTPS in 236 ms and received a QR code.
- After `down` and `up`, Caddy used the stored certificate.

A backup made with `tar` from the stopped container was 91 MB for one account. After the volume was deleted and the backup restored, the account was connected again in 18 seconds, without a QR code.

### Behind another proxy

Caddy can be left out where another proxy owns ports 80 and 443: `docker compose up wa-mcp` starts only the server, on `127.0.0.1`. The server reads no forwarded header and trusts no proxy. It checks `Host` and, for forms and browsers, `Origin`, and builds every link from `PUBLIC_URL`. So a forged `X-Forwarded-*` header changes nothing, and the server knows no client address: its limits for registrations and PINs count all clients together.

On the owner's server, the published 0.2.0 ran behind nginx 1.28.3 on Ubuntu, with a certificate from Let's Encrypt; from outside, HTTP redirected, a request without a token got 401, and TLS 1.0 and 1.1 were refused. Tried with the block and the certbot command of the README, taken from the file: nginx 1.22.1 and certbot 2.1.0 on Debian, against Pebble, the test server of Let's Encrypt, which checked the domain over HTTP. The certificate was issued and installed without a question, HTTP redirected to HTTPS, and the tools, OAuth and a request of 20 MB worked through nginx.

### Testing on a computer behind a Cloudflare Tunnel

The server is meant to run on a public server, as above. The tunnel is only for testing on the owner's computer. Claude's custom connectors reach a server from Anthropic's cloud, over HTTPS on port 443, so a server on `localhost` cannot be used. `compose.tunnel.yaml` starts `cloudflared` next to a server built from the source (decisions D26 and D33). It connects out to Cloudflare, so the computer needs no open port, and Cloudflare answers HTTPS at the tunnel's hostname. `cloudflared` reads only `TUNNEL_TOKEN` and `TUNNEL_URL` from its environment, and sends every request to `http://wa-mcp:3000`. The server still checks the host and the token.

```mermaid
flowchart LR
    claude["Claude, from Anthropic's cloud"] -->|"HTTPS"| edge["Cloudflare, wa.example.com"]
    edge -->|"Outbound tunnel"| cloudflared["cloudflared"]
    cloudflared -->|"HTTP, Compose network"| server["wa-mcp"]
```

### Releases

Pushing a tag `vX.Y.Z` runs `.github/workflows/release.yml` (decision D32):

```mermaid
flowchart LR
    tag["Tag vX.Y.Z"] --> verify["Check the tag against package.json, then pnpm verify and audit"]
    verify --> publish["Build amd64 and arm64, push to ghcr.io/manaslatif/wa-mcp, attest provenance"]
    publish --> release["GitHub release with its part of the changelog and the three files"]
```

- The notes are the part of `CHANGELOG.md` for the version, and a missing part fails before anything is published.
- The release carries `compose.yaml`, `chromium-seccomp.json` and `.env.example` of its tag, so `releases/latest/download/` always gives the files that match the latest image. GitHub drops the leading dot of a release file, so `.env.example` is attached as `env.example`.
- A tag that differs from the version in `package.json` fails before anything is built, and nothing is pushed unless the verification passes.
- The image gets the tags `X.Y.Z`, `X.Y` and `latest`, an SBOM, and signed build provenance. Its labels link the package to this repository.
- Every job starts without permissions and gets only what it needs: `packages: write`, `id-token: write` and `attestations: write` to publish, and `contents: write` to create the release. Actions are pinned to commit SHAs, and the tag reaches the shell only through an environment variable.
- A pull request that changes the `Dockerfile`, the dependencies or the workflow builds both architectures without pushing.
- A new package on the GitHub Container Registry starts private. The owner makes it public once, under the package's settings, because the API cannot change its visibility.

## Recovery

| Event | Recovery |
|---|---|
| Process or container restart | Read the account list from the volume, and connect again every account that was connected |
| Damaged session folder | Ask for a new QR code for that account. Other accounts are not affected |
| Session revoked by WhatsApp | Ask for a new QR code or pairing code |
| Lost volume | Restore the latest snapshot, or connect every account again |
| Unfinished send | Report it as unknown, and let the owner check the chat |
| Unfinished webhook delivery | Send it again after the restart, with the same `webhook-id` |
| Endpoint down | Try again for about two hours, then turn the webhook off after five failed deliveries in a row. The owner resumes it |
| Damaged webhook database | Move it aside and start without webhooks. The owner adds them again |

Restoring a backup of the volume was tested, as described under Public servers. Rolling back the image does not roll back the volume, so a release must be able to read the files of the version before it.

Tried with throwaway projects before v0.2.0, with the published 0.1.0 and an account that was not signed in:

- From 0.1.0 to 0.2.0 with `docker compose up --detach --remove-orphans`: the account stayed and HTTPS answered. Without `--remove-orphans`, the service `https` of 0.1.0 kept port 80 and Caddy could not start.
- Back to 0.1.0 with `IMAGE`, and forward again: the account stayed both times. 0.1.0 ignores `oauth.json`, so OAuth clients do not work there.
- A backup through a pipe, restored into a new volume before the first start: the account was there, with modes 700 and 600. Mounting a folder of root, as the guide said before, failed.

## Verification

`pnpm verify` runs the format and lint check, type check, tests and build. Git hooks run part of it before each commit and all of it before each push. A workflow runs it, together with a dependency audit, on every pull request and every push to `main`. Pull requests from forks run with a read-only token and no secrets. Code analysis runs on every push to `main`.

Once a day, `.github/workflows/upstream-release.yml` runs `.github/scripts/upstream-release.sh`, which compares the latest whatsapp-web.js on npm with the version in `package.json`. For a newer version it opens one issue, labeled `area: deps`, with the release notes, the changes, whether the event edit code changed (#79), and the steps to upgrade, and comments on #79. It checks both packages against npm's integrity hash and runs nothing from them, and its token may only read the code and write issues. `DRY_RUN=1 INSTALLED=1.34.7 .github/scripts/upstream-release.sh` prints the issue without opening it. GitHub pauses scheduled workflows after 60 days without activity in the repository; a run by hand starts it again.
