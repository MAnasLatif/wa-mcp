# Changelog

Notable changes are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.6.1] - 2026-12-05

**Update if you run 0.6.0:** run the update command. Nothing else changes.

### Fixed

- The webhook page says "1 chosen chat" instead of "1 chosen chats" (#148)

## [0.6.0] - 2026-12-04

**Update if you run 0.5:** delete the `OWNER_PASSWORD` line from `.env`, then run the update command. Owner pages now open only after a PIN from your own WhatsApp chat. If no account is connected, connect one with `docker compose exec wa-mcp node dist/connect-account.js Personal`.

### Added

- `docker compose exec wa-mcp node dist/connect-account.js Personal` connects the first WhatsApp account from the server and prints its sign-in link. It works only on the server itself, with the access token (#143)

### Changed

- Owner pages show nothing but the PIN step until the right PIN is typed: the webhook page no longer shows chats, the approval page the action, or the consent page the app's request before it. The PIN then opens the page for 30 minutes in that browser, and saving needs no second confirmation (#141, #142)
- The PIN message shows the PIN alone in bold, split in two groups of three, and says what it opens. It no longer carries an ID line (#141)
- Sign-in for apps (OAuth) is always on (#143)

### Removed

- `OWNER_PASSWORD`. Owner pages confirm only with a PIN from your own WhatsApp chat; with no connected account they say to connect one first. Delete the line from `.env` (#143)

## [0.5.0] - 2026-12-04

**Update if you run 0.4:** run the update command. No setting changes. Owner pages now send a PIN to your own WhatsApp chat ("Message yourself") instead of asking for the owner password, as long as an account is connected. Keep the password: it is still used when no account is connected.

### Added

- Owner pages confirm with a PIN: the approval, webhook and consent pages list your connected WhatsApp accounts with masked numbers, and send a 6-digit PIN to the account's own chat ("Message yourself"). It works for 5 minutes, once, only for what the page shows. With no connected account, the page asks for the owner password as before (#135)
- The server's security messages, PINs and alerts, are hidden from every tool and webhook, and clients cannot send a text that looks like one (#134)
- After a webhook is added, changed or deleted, or an app is allowed, your own chat gets an alert with a one-time link that pauses the webhook or revokes the app (#136)
- Results with an approval, webhook or sign-in link say `human_only`, and clients are told never to open such links themselves (#133)

## [0.4.0] - 2026-12-04

**Update if you run 0.3:** run the update command. No setting changes. Clients see the new `mentions` input after they connect again.

### Added

- `wa_send_message` tags people for real: list them in `mentions` and write `@<number>` in the text, and their name shows in blue and they are notified. In a group, `@<number>` of a member is tagged even without `mentions` (#125)

## [0.3.1] - 2026-12-03

**Update if you run 0.3.0:** run the update command. Nothing else changes. To give an app that can only read the right to send, connect it again and choose **Read and send**.

### Added

- The skill `wa-mcp-setup`, with which any AI assistant sets up the server for the user: it asks plain questions, deploys the published image on a cloud server or the user's computer, connects WhatsApp and the user's AI apps with test prompts, and answers later questions about the server. Install it with `npx skills add MAnasLatif/wa-mcp --skill wa-mcp-setup -g` (#116)
- The README starts with how to set up with an AI assistant (#116)
- The setup skill helps users report a problem, a wish or a question to the project, without private data, and reports it for them from their own GitHub account when it is connected and they agree (#118)

### Changed

- The page that allows an app uses plain words and asks for the accounts in one place. It no longer chooses reading by itself, so the owner picks reading or sending, chooses the only account in advance, moves Manage under More options with all accounts, and sets the account read by default without asking (#120)

## [0.3.0] - 2026-12-02

**Update if you run 0.2:** run `docker compose pull && docker compose up --detach`; behind your own nginx, `docker compose pull wa-mcp && docker compose up --detach wa-mcp`. The accounts and clients stay, and no setting changed. Clients see the new tools after they connect again.

### Added

- Approve a contact once, also ahead of time without a message, and let the client keep writing to it like to an existing chat: `wa_approve_contacts`, `wa_list_approved_contacts` and `wa_remove_approved_contact`. An approved first message to a new number approves its contact too (#102)
- Webhooks: when a new message arrives in chosen contacts and groups, or in any chat, the owner's own endpoint gets a `POST` with the IDs of the account, chat, sender and message, at once and side by side. The owner's system reads the message through MCP (#98)
- A one-time page, protected by the owner password, on which the owner adds, changes or deletes a webhook, with their own headers, such as a token, and an optional signing secret of their own
- The tools `wa_get_webhook_setup_link`, `wa_list_webhooks`, `wa_list_webhook_deliveries`, `wa_set_webhook_chats`, `wa_test_webhook`, `wa_set_webhook_enabled` and `wa_delete_webhook`, for clients with the manage permission. A webhook's contacts and groups can be chosen in the conversation, also after it was added
- `webhooks.db` on the data volume, which the SQLite module of Node.js keeps, and which backups now include

### Changed

- `wa_list_clients` shows where each client returns after sign-in, when it last renewed its sign-in, and when its permission ends unless used, so that several entries of one name can be told apart (#91)
- The consent page never chooses Manage by itself, also when a client asks for it, and says what it allows (#91)
- `wa_get_sign_in_code` returns a link to the sign-in page instead of the QR code as an image. The page shows the newest code by itself, then "Scan complete" and "Sign-in complete" (#100)
- Every page of the server has one simple look in the spirit of WhatsApp, with plainer words, in light and dark themes, and the project's logo, which is also the favicon (#100)
- The README starts with the logo, badges, features, a diagram and a quick start, and groups the tools (#100)

### Fixed

- A webhook delivery that waited for its retry could wait until another delivery in progress ended, up to 10 seconds, instead of the planned few seconds (#99)
- A server that lost its data volume to another server could report it twice, because a renewal already waiting reported it again (#99)

## [0.2.1] - 2026-12-01

**Update if you run 0.2.0:** with the documented empty `PORT`, its container never becomes healthy and Caddy never starts, and an owner password that breaks a rule stops it again and again. Run `docker compose pull && docker compose up --detach --remove-orphans`; behind your own nginx, `docker compose pull wa-mcp && docker compose up --detach wa-mcp`. The accounts stay.

### Added

- A guide to run the server behind an existing nginx, and which headers it reads

### Changed

- The owner password may have 4 to 200 characters, instead of 12 to 200. 12 or more are still recommended
- After five wrong owner passwords, every page refuses all of them for 15 minutes, then twice as long each time, up to a day, instead of 15 minutes after 20

### Fixed

- An owner password that broke a rule stopped the server again and again, with every account and client. Now approvals and OAuth are off, the log says why, and the server keeps running (#94)
- With an empty `PORT`, as the guide had it, the container never became healthy and Caddy never started. 0.1.0 and 0.2.0 are affected; `PORT=3000` in `.env` avoids it (#92)

## [0.2.0] - 2026-12-01

**Update if you run 0.1.0:** it cannot give approvals in a browser. Download `compose.yaml` and `chromium-seccomp.json` again, then run `docker compose pull && docker compose up --detach --remove-orphans`. The accounts stay. Without `--remove-orphans`, the old HTTPS service keeps ports 80 and 443. See [From 0.1 to 0.2](https://github.com/MAnasLatif/wa-mcp#maintain-your-server).

### Added

- OAuth for clients, with a consent page that chooses each client's accounts and actions, and tokens that expire and can be revoked. It is on when `OWNER_PASSWORD` is set
- `wa_set_default_account`, `wa_list_clients` and `wa_revoke_client`
- A sign-in page at a link that expires, which shows the current QR code or pairing code and the result
- `wa_request_pairing_code`, to link a phone by typing a code instead of scanning
- Tools to send and answer WhatsApp events: `wa_send_event` and `wa_respond_to_event`
- `wa_update_channel` also changes a channel's picture and allowed reactions
- A step-by-step guide to run, update, back up and move your own server, the limitations, and a threat model
- `compose.yaml`, `chromium-seccomp.json` and `env.example` with every release, and its part of this changelog in its notes

### Changed

- `compose.yaml` runs the published image with Caddy, with `docker compose up` and no profile. Building from the source moved to `compose.dev.yaml`, and the tunnel to `compose.tunnel.yaml`. The HTTPS service is now called `caddy`
- Reading tools accept calls without `account_id` and then use the client's default account. `wa_list_accounts` also returns `default_account_id`

### Fixed

- Approvals could not be given in a browser, because the policy of the page made the browser hide the origin of the form (#83)
- The documented backup failed in a folder that belongs to root (#88)
- A channel without a name is listed with an empty name

### Security

- Chromium runs with its own sandbox in Docker, through `chromium-seccomp.json` (#77)
- `cross-spawn`, a development dependency with a critical advisory, is no longer installed. The images never contained it (#85)

## [0.1.0] - 2026-12-01

The first release. The image is `ghcr.io/manaslatif/wa-mcp:0.1.0`, for `linux/amd64` and `linux/arm64`.

### Added

- Software requirements specification
- Repository structure, community files, workflows and checks
- Validation of the configuration at startup
- MCP endpoint over Streamable HTTP, with an access token
- Several WhatsApp accounts, each with its own browser, that sign in with a QR code
- Docker image and Compose file
- Accounts and sessions kept on the data volume, and connected again after a restart
- HTTPS through Caddy with the Compose profile `https`, and a guide for any Docker server
- A Cloudflare Tunnel with the Compose profile `tunnel`, for testing on a computer, and a guide to connect Claude Desktop
- Tools that read chats, messages and contacts, and look up phone numbers
- Files of messages, unchanged, inline and through short-lived download links
- Sending messages and files, reactions, edits, forwards, stars and chat changes, with protection against repeats
- Approval outside the conversation for deletes, new recipients and several recipients, with `OWNER_PASSWORD`
- Renaming and removing accounts, and connecting again by itself after a lost connection
- Message details, profile pictures, pins, status updates, labels, blocked contacts and common groups; polls, locations, contact cards and votes
- Groups, invites, members, blocking, saved contacts and the own profile, with approval for the actions that affect other people
- Channels, status posts, chat deletion and customer notes, and a map of every library method to its tool, checked by a test
- Releases from version tags, with a public Docker image for amd64 and arm64 on the GitHub Container Registry

### Removed

- `CHROME_LOW_MEMORY` and the limits of 512 MB and a tenth of a processor in `compose.yaml`
- `CHROME_PATH` and `CHROME_SANDBOX`: the server finds the browser and checks its sandbox itself
- `pnpm start` and `DATA_DIRECTORY`: the server runs only in its Docker image, with its Chromium and the volume at `/data`

[Unreleased]: https://github.com/MAnasLatif/wa-mcp/compare/v0.6.1...HEAD
[0.6.1]: https://github.com/MAnasLatif/wa-mcp/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/MAnasLatif/wa-mcp/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/MAnasLatif/wa-mcp/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/MAnasLatif/wa-mcp/compare/v0.3.1...v0.4.0
[0.3.1]: https://github.com/MAnasLatif/wa-mcp/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/MAnasLatif/wa-mcp/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/MAnasLatif/wa-mcp/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/MAnasLatif/wa-mcp/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/MAnasLatif/wa-mcp/releases/tag/v0.1.0
