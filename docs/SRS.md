# SRS — WhatsApp MCP Server

## 1. Project Overview

Build an open-source, self-hosted, remote WhatsApp MCP Server using `whatsapp-web.js` that allows users to manage their WhatsApp conversations through ChatGPT, Codex, Claude Code, and any other compatible MCP client.

- Anyone can deploy their own server and connect their own WhatsApp accounts.
- Each deployment has one owner, who may connect many WhatsApp accounts.
- Each owner provides their own server and secrets. The project hosts no central service and holds no user data.
- The server contains no AI. It exposes WhatsApp as MCP tools, and the connected client provides the intelligence.

Official library: https://wwebjs.dev/

## 2. Technology Stack

- Node.js and TypeScript
- whatsapp-web.js
- Official MCP SDK
- Puppeteer and Chromium
- Docker and Docker Compose
- Streamable HTTP transport

Chromium is the default browser. The library documentation states that sending video requires Google Chrome. Tested with the packaged Chromium, an MP4 video was sent and arrived as a video with its caption, so Google Chrome is not needed.

## 3. Multi-Account Support

- A single MCP server must support multiple WhatsApp accounts simultaneously, such as personal, WhatsApp Business app, and company numbers.
- The number of accounts must have no fixed limit other than the resources of the host.
- Each account must have a unique ID, custom name, independent session, and connection status.
- Users must be able to add, connect, disconnect, reconnect, remove, and switch between accounts through MCP tools.
- Disconnecting an account must keep its session. Removing an account must log it out and delete its session.
- Switching accounts only sets the default account for reading, separately for each connected client.
- Every operation that sends or changes anything must explicitly name its account.
- All WhatsApp operations must remain isolated between accounts.

## 4. WhatsApp Functionality

Expose all applicable functionalities provided by the `whatsapp-web.js` library through MCP tools, including:

- Messages and conversation history.
- Sending, replying, forwarding, editing, and deleting messages.
- Chats, contacts, and groups.
- Images, videos, documents, and voice notes.
- Polls, channels, statuses, and profile management.
- All other supported WhatsApp functionalities.

Research the complete library documentation to ensure maximum API coverage. Coverage is measured against the version of the library that the project pins.

Read conversation history live from WhatsApp. Do not keep a message database. A webhook keeps only the IDs of a received message, never its content (D38).

Provide separate tools for reading, writing, and destructive actions, and annotate them accordingly, so that clients can apply the correct approval to each.

Voice and video calling are excluded.

## 5. AI Integration and Media

Users should be able to interact with WhatsApp using natural language through connected AI clients.

The server must provide access to messages, conversation history, images, documents, and audio so that AI clients can, within their own capabilities:

- Understand and summarize conversations.
- Generate and send appropriate replies.
- Analyze images and screenshots.
- Receive original documents, including PDF, Word, and Excel, and read them if able.
- Receive original voice messages, and transcribe and understand them if able.

The server must pass received WhatsApp content to the client unchanged:

- Provide files exactly as received, as direct downloads.
- Provide message text and captions exactly as received.
- Do not transcribe, extract text from, convert, or summarize it.
- Deliver downloads through secure, short-lived links, and also as unmodified inline content where the client supports it.

Use the connected AI client's intelligence instead of introducing a separate AI provider or requiring additional AI API keys.

The server acts only on client requests. It must not reply to incoming messages automatically. It may forward new messages to the owner's webhooks, as section 14 describes, but never replies itself.

## 6. Authentication and Session Recovery

- Connect WhatsApp accounts through QR codes.
- Offer a pairing code as an alternative, for users whose only screen is the phone being linked.
- Allow account authentication directly through MCP.
- Show QR codes on a secure temporary webpage, whose link the AI conversation gives, and not as images in the conversation (D41).
- Automatically detect disconnected or expired sessions.
- Inform the user when reauthentication is required and provide a fresh QR code.
- Resume functionality after successful authentication.

Users should never need to access the hosting dashboard or server terminal to authenticate WhatsApp.

## 7. Session Storage on the Data Volume

- Keep all account sessions and the necessary account metadata on the data volume that the host mounts into the container. Use no third-party storage.
- Keep each account's session in its own folder, readable only by the server's user.
- Restore accounts automatically after the server or the container restarts, and reconnect each account that was connected before.
- Keep sessions after a container is replaced or the image is updated, as long as the same volume is mounted.
- Allow a server to move to another host by copying the volume.
- A failed write must not stop the server or affect any other account.
- Delete a session only when the user removes the account or WhatsApp confirms a logout. A temporary disconnection or conflict must never destroy a usable session.
- Allow only one running copy of each account at a time, so only one server may use a volume.
- Request QR authentication again if WhatsApp revokes a session.

## 8. Security and Reliability

- Secure and authenticated MCP access, using OAuth, with a static token option for clients that cannot use OAuth.
- Account-level data isolation and permissions, configurable for each connected client.
- User confirmation based on risk, as described below.
- Automatic reconnection and error recovery.
- Prevent duplicate message sending. If the result of a send is unknown, report it as unknown and never retry it automatically.
- Protect session credentials and private conversation data.
- Treat all content received from WhatsApp as untrusted data, never as instructions.

Confirmation requirements:

| Action | Required confirmation |
|---|---|
| Reading | None beyond the client's permissions |
| Sending a single message to an existing chat | Preview of the account, recipient, and content, plus the client's own approval prompt |
| Deleting or other destructive actions | Approval by the user outside the AI conversation |
| Sending to multiple recipients | Approval by the user outside the AI conversation |
| Sending to a new recipient | Approval by the user outside the AI conversation. An approved recipient then counts as an existing chat (D42) |
| Approving contacts ahead of time, without a message | Approval by the user outside the AI conversation (D42) |
| Ordinary changes: editing or reacting to a message, starring or pinning, archiving, muting, marking as read or unread, labels, the profile, a group's subject, description and settings, adding members, and unblocking | Preview of the account, target, and change, plus the client's own approval prompt (D27) |
| Changes that affect other people or are hard to undo: removing members, promoting or demoting administrators, leaving a group, and blocking a contact | Approval by the user outside the AI conversation (D27) |
| Posting a status or a channel post | Approval by the user outside the AI conversation, as multiple recipients (D28) |
| Creating a group with members | Approval by the user outside the AI conversation, as multiple recipients (D27) |
| Adding a webhook, or changing its address, headers or secret | A PIN in the owner's own WhatsApp chat, before the webhook page shows anything, never through the AI conversation (D38, D45, D46) |
| Choosing a webhook's chats, listing, testing, pausing, resuming or deleting webhooks | The client's own approval prompt, for clients with the manage permission (D39) |

Approval outside the AI conversation uses the client's own dialog where supported, and otherwise a secure temporary webpage. The AI must not be able to grant this approval itself. The webhook, approval and consent pages show nothing until the owner types a PIN sent to the own chat of a connected account, which no client can read (D45, D46).

## 9. Deployment

- Package the complete application using Docker.
- Make deployment easy for anyone, using a small number of settings and one Docker command. Everything after that must be possible through MCP and the secure temporary webpages.
- Support deployment on any always-on host that runs Docker, such as Amazon EC2 or Google Compute Engine, with a mounted volume for sessions.
- Provide a single remote MCP endpoint for all connected accounts.
- Support concurrent AI client connections.
- Provide complete configuration, setup, and deployment documentation.
- Publish memory and sizing guidance based on measurements. Each account runs its own browser.

## 10. Development Instructions

Research the official documentation of all selected technologies before implementation.

Independently determine the best architecture, project structure, dependencies, MCP tool definitions, storage design, security implementation, and testing strategy.

Use stable, compatible libraries and follow production-quality development practices.

Build to the MCP standard so that any compatible client can connect. Detect what each client supports, and do not add behavior specific to a client's subscription or plan.

Verify actual functionality and compatibility with ChatGPT, Codex, and Claude Code. Clearly document any library or client limitations.

Avoid unnecessary dependencies, infrastructure, databases, and paid services.

Provide an open-source license, a contributing guide, and a security policy.

The final product must be a complete, secure, reliable, multi-account WhatsApp MCP Server, not just a basic messaging integration.

## 11. Limitations and Risks

These must be explained to users in the documentation:

- `whatsapp-web.js` is an unofficial library. WhatsApp may block a connected number, and changes to WhatsApp Web may break features.
- The library has deprecated buttons and lists, and does not support communities.
- Posting statuses must be tested on a live account before it is documented as supported.
- Conversation history reaches only as far back as WhatsApp has synced.
- Exactly-once sending cannot be guaranteed if the server stops in the middle of a send.
- Clients differ in how they handle images, audio, files, and dialogs. A client that cannot open a file or audio format cannot read or transcribe it.
- ChatGPT does not accept custom API keys, so it connects through OAuth. Its access to write tools may depend on the user's plan, and OpenAI's own pages differ on this.
- Received messages may attempt to instruct the AI. Confirmation and permissions reduce this risk but cannot remove it.
- A single message to an existing chat relies on the client's own approval prompt, which a user may have turned off.

## 12. Out of Scope

- Transcription, text extraction, or any other processing of received message content or files.
- Central hosting, customer sign-up, and multi-customer deployments.
- Automatic replies to incoming messages.
- A web dashboard, beyond the temporary pages for authentication, approval and webhook setup.
- Numbers that exist only on Meta's WhatsApp Business Platform API. The WhatsApp Business app is supported.

## 13. Decisions

Decisions keep their number. A decision that changes is marked as replaced, and the new one gets the next number.

| Number | Decision |
|---|---|
| D1 | The project is open source and self-hosted. Each deployment has one owner with many accounts. |
| D2 | The server follows the MCP standard and has no behavior specific to a client's subscription or plan. |
| D3 | Confirmation depends on risk, as described in section 8. |
| D4 | Received content passes through unchanged. Clients do all reading and transcription. |
| D5 | The license is MIT. |
| D6 | The toolchain is Node.js 26, pnpm, TypeScript 7, Biome, Vitest, Lefthook and commitlint. Biome is used because `typescript-eslint` does not support TypeScript 7. |
| D7 | Dependency versions are exact, releases younger than seven days are refused, and dependencies may not run install scripts unless listed. |
| D8 | Configuration comes only from environment variables and is validated at startup. Errors never contain a value. |
| D9 | Replaced by D12. Workflows run only on pushes to `main`. |
| D10 | Pull requests are merged with a merge commit or rebased, so that each logical commit is kept. |
| D11 | Security reports go through GitHub private vulnerability reporting. |
| D12 | The verification workflow runs on pull requests and on pushes to `main`. Pull requests from forks get a read-only token and no secrets, and `pull_request_target` is never used. Code analysis runs only on pushes to `main`. |
| D13 | Replaced by D23. In the Docker image the sandbox of Chromium is off, because the default profile of container runtimes blocks what it needs. The container runs without root rights and without capabilities. `CHROME_SANDBOX=on` restores it where the host allows. |
| D14 | Replaced by D19. The R2 variables are optional until session storage uses them. Either all four are set or none. |
| D15 | Replaced by D18. On Render's free plan, a scheduled workflow requests `/healthz` every five minutes, so that the service does not sleep. The owner asked for it, as an exception to the rule that CI runs no product jobs. It stops when the secret `RENDER_URL` is removed. |
| D16 | Replaced by D22. With 512 MB, Chromium runs in one process without site isolation (`CHROME_LOW_MEMORY=on`), and the image starts it at the lowest priority. Otherwise the container is killed for memory, or misses its health checks. It is less isolated, so it is off by default. |
| D17 | Replaced by D18. With `KEEP_AWAKE=on`, the server requests its own public health check every five minutes, because GitHub started no scheduled run of the workflow of D15 in two hours and the free service fell asleep. The workflow stays as a second source. |
| D18 | Replaced by D20. The project is not deployed on Render, at the owner's request, and nothing requests the server to keep it awake. The owner chose Vercel, which builds the `Dockerfile` with its Container Runtime. |
| D19 | Replaced by D21. Sessions are stored in a private Vercel Blob store instead of Cloudflare R2, at the owner's request, because the server runs on Vercel, which provides it. Sessions are still encrypted before upload. The `R2_*` variables are no longer read. |
| D20 | The project is not deployed on Vercel, at the owner's request, because its functions stop after a short time without requests and lose every account. The server is a container for any always-on host that runs Docker, such as Amazon EC2 or Google Compute Engine, and is started with Docker Compose. |
| D21 | Accounts and sessions are kept on the data volume mounted at `DATA_DIRECTORY`, at the owner's request, and no third-party storage is used. Backups of the volume, and encryption of the disk, are left to the host, such as snapshots of an encrypted disk. |
| D22 | Chromium always runs with its normal process isolation, at the owner's request. The low-memory mode of D16 and the limits of 512 MB and a tenth of a processor in `compose.yaml` are removed, because the server targets real servers (D20). One connected account uses about 550 MB when idle and up to about 700 MB. |
| D23 | Replaced by D25. The server has no browser settings, at the owner's request. It finds Google Chrome or Chromium itself, and checks at startup whether the host allows the sandbox of Chromium. It keeps the sandbox where it works, and otherwise turns it off with a warning in the log. `CHROME_PATH` and `CHROME_SANDBOX` are no longer read. The container still runs without root rights and without capabilities. |
| D24 | On a public server, Compose also starts Caddy with the profile `https`. It takes its address from `PUBLIC_URL`, gets and renews the certificate itself, and forwards to the server. Without the profile, only the server starts, on `127.0.0.1`. |
| D25 | The server runs only in its Docker image, at the owner's request. It uses the image's Chromium and keeps the accounts in the volume at `/data`, so the device needs no browser. It still checks at startup whether the host allows the sandbox of Chromium, and turns it off with a warning where it does not. `pnpm start` and `DATA_DIRECTORY` are removed. Node.js and pnpm are needed only to change the code. |
| D26 | The server is meant to run on a public server (D24). Only for testing, a server on the owner's computer can be published through a Cloudflare Tunnel, at the owner's request, with the Compose profile `tunnel`. Claude's custom connectors reach servers from Anthropic's cloud, so `localhost` is not enough. `cloudflared` gets only the tunnel token, from `.env`. |
| D27 | Changes that section 8 did not name are split by their effect. Ordinary changes need a preview and the client's own prompt. Removing members, promoting or demoting administrators, leaving a group and blocking a contact need approval outside the conversation, because they affect other people or are hard to undo. Creating a group with members counts as sending to multiple recipients. |
| D28 | A status and a channel post count as sending to multiple recipients, because many people receive them, and need approval outside the conversation. A message to a group goes to one chat and stays an ordinary message. |
| D29 | An ordinary send goes only to a chat in the account's chat list or to the account's own chat; any other chat is a new recipient. The same send within 10 minutes is refused unless the client asks for it, and every failure after the hand-over to WhatsApp counts as an unknown result. |
| D30 | Approval outside the conversation uses a one-time page at the public address. The owner approves with a PIN from their own WhatsApp chat, which no client can read (D45), and the server then runs the stored action once. It replaces the client's own dialog for now, because the server keeps no state between requests and cannot wait for a client's answer. |
| D31 | After a lost connection or a failed start, an account that should be connected tries again by itself up to five times, after 5 s, 15 s, 45 s, 2 min and 5 min. A sign-out, an expired code and a conflict are not retried, because they need the owner or would push out WhatsApp Web on another device. The default account for each client waits for client identities from OAuth (#16). |
| D32 | A version tag that matches `package.json` publishes a release: after the full verification, the image is built for amd64 and arm64, pushed to the GitHub Container Registry as `ghcr.io/manaslatif/wa-mcp`, attested, and announced in a GitHub release, at the owner's request, so that anyone can run it without building it. |
| D33 | Each way to run the server has its own Compose file in the repository root, at the owner's request, in place of the profiles of D24 and D26. `compose.yaml` runs the published image with Caddy and needs no source code; anyone can download it from a release, or copy it from the README, and start it with `docker compose up`. `compose.dev.yaml` builds from the source for development, and `compose.tunnel.yaml` adds the Cloudflare Tunnel for a test with Claude. The source files extend `compose.yaml`, so the server's settings live in one place, and all three share the volume `sessions`. Every release carries `compose.yaml`, since D35 `chromium-seccomp.json`, and `.env.example`, which is named `env.example` there because GitHub drops a leading dot. |
| D34 | Events are sent and answered, but not changed, canceled or given a call link. whatsapp-web.js 1.34.8, the latest release, does those with WhatsApp Web modules that no longer exist, which was checked with a real account. The server does not use undocumented modules of WhatsApp Web itself, because they break without warning. Edits wait for the library (#79), and call links stay out of scope with calls. |
| D35 | Chromium runs with its own sandbox in Docker, through `chromium-seccomp.json`: Docker's default seccomp profile plus `chroot`, `clone` and `unshare`, the smallest set with which the sandbox starts. The container keeps no capabilities and `no-new-privileges`. Every page renders files from strangers, so isolating it is worth a third file next to `compose.yaml`, which every release carries. A host that blocks the sandbox in another way falls back with a warning. |
| D36 | The server is its own OAuth authorization server, so that no other service is needed. Only the owner, with a PIN on the consent page (D45), grants anything, and it is asked for each client. A client gets a set of accounts, reading or also sending and changing, and optionally managing, which needs all accounts. The static token stays, with every permission, for clients that cannot use OAuth. The default account of D31 is kept for each client and used only for reading. |
| D37 | Wrong PINs count against the link they were typed on. After 5, an approval, a consent request or a webhook link stops working, and the owner asks the client for a new link. Together with the few PINs a link may send (D45), this keeps a 6-digit PIN from being guessed. |
| D38 | Webhooks tell an endpoint of the owner, at the owner's request, that someone else wrote a new message in the chosen chats of an account. A delivery carries only the IDs of the account, the chat, the sender and the message, with times, and never its text or file; the owner's system reads the message through MCP when it needs it, and replies there too. A webhook is added, and its address, headers and secret are changed, only on a one-time page that opens with a PIN (D45), so that no client can send the account's messages elsewhere. The owner gives the authorization that their receiver expects: headers that every delivery carries, such as their own token, and optionally their own secret, with which every delivery is signed as Standard Webhooks describes. The server creates no secret, and never shows a header value or the secret again. Webhooks and waiting deliveries are kept in `webhooks.db` on the data volume, with the SQLite module built into Node.js, so no dependency or service is added. Endpoints must use https and resolve only to public addresses, except in development. |
| D39 | Clients choose the chats of a webhook, and list, test, pause, resume and delete webhooks, in the conversation, at the owner's request, and only with the manage permission. A webhook may start without chats. Choosing chats needs only the client's own prompt, because messages still go only to the address that the owner chose. Deleting needs only the client's own prompt too: it stops sending and reveals nothing, and adding the webhook again needs the owner. No tool shows a header value, a secret, the path of an endpoint, or message content. |
| D40 | Deliveries are sent at once and side by side, at the owner's request: messages that arrive together give calls at the same time, and a failed one is tried again on its own, so the receiver orders them by their time if it needs to. A delivery is sent at least once: it is stored before it is sent, tried up to seven times within about two hours with the same `webhook-id`, and sent again after a restart. After five failed deliveries in a row, the webhook is turned off. Only new messages from other people are sent, without the account's own messages, statuses and channel posts. Messages that arrive while an account is disconnected or a webhook is paused are not sent later. |

| D41 | QR codes are shown only on the sign-in page, at the owner's request, and no longer as images in the conversation: `wa_get_sign_in_code` returns the page's link. The page loads the newest code by itself while WhatsApp replaces it, says when the scan is complete and when the sign-in is complete, so the owner never asks for a new code by hand. A pairing code is still given as text, because the owner types it on the phone. All pages share one simple look in the spirit of WhatsApp, with plain words, no script, no images and nothing loaded from elsewhere. |
| D42 | Replaces part of D29, at the owner's request. The owner can approve contacts of an account outside the conversation, with a PIN (D45), also without sending a message, and an approved first message to a new number approves its contact too. An approved contact counts as an existing chat of that account, so later messages need only the client's own prompt, as section 8 says for existing chats. Approvals are kept in `approved-contacts.json` on the data volume, at most 1,000 per account, and are deleted with the account. Clients can list them and take one back with their own prompt. |
| D43 | The project publishes one agent skill, `wa-mcp-setup` in `skills/`, at the owner's request, so that people who are not technical can ask any AI assistant to set up the server, connect their apps and answer their questions. The skill installs with the skills CLI and is listed on skills.sh. It sets up only the published image as the README describes (D20, D21, D33), on a cloud server or the user's own computer, and asks before anything that costs money. It connects the first account with the command on the server (D46), before it connects an app. A test keeps the skill in step with `.env.example`, the release files and the README. |
| D44 | The consent page uses plain words and asks for the accounts in one place, at the owner's request, because owners who are not technical approved apps that could only read when they meant to send, and chose an account up to three times. Reading and sending both start unchosen, since a client such as ChatGPT does not say what it needs. The only account is chosen in advance, as the other answer is to deny. Managing, under More options, gives all accounts. The default account of D36 is no longer asked: it is the only account that the client can use, and otherwise none, and the client can change it (#120). |
| D45 | Owner pages confirm with a PIN in the owner's own WhatsApp chat, at the owner's request, because clients increasingly have browser tools and could open a link they were given and finish the page themselves, for example after a prompt injection. The page lists the connected accounts with masked numbers; the owner picks one and gets a 6-digit PIN in its own chat ("Message yourself"). A PIN is random, works for 5 minutes, once, for this link and only for the action it names; wrong PINs count against the link. A link sends at most 3 PINs and the server at most 10 in 10 minutes. When the PIN cannot be sent, the page says so and the owner sends a new one. The server's security messages, PINs and alerts, start with a fixed prefix and are hidden from every tool and webhook in one place, `AccountManager.port()`; clients may not send that prefix. After a webhook or app change the owner gets an alert there, with a one-time Disable link for 24 hours that pauses the webhook or revokes the app without a PIN. Links for the owner carry `human_only` and say never to open them. The sign-in page keeps its link as the only credential (#131). |
| D46 | An owner page shows nothing but the PIN step until the right PIN is typed, at the owner's request, because a link that a client holds must not reveal the account's chats, webhooks or what an app asks for. The PIN step names the page and lists the connected accounts with masked numbers. The right PIN gives this browser a session cookie for the link alone, valid for 30 minutes and never longer than the link, so the owner saves without confirming again; the server keeps only the session's hash. With no connected account no PIN can be sent, so the page says to connect one first. The first account is connected with `node dist/connect-account.js` inside the container, which calls the server from the same machine with the access token and prints a sign-in link, so a stranger cannot link their own WhatsApp to receive the PINs. A PIN message shows the PIN alone in bold, split in two groups of three, and says what it opens (#140). |
