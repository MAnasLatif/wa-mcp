# User Flow

The journeys of the owner and of a client that calls the server. Requirements are in [SRS.md](SRS.md), and the design is in [ARCHITECTURE.md](ARCHITECTURE.md).

Every journey is implemented. What was tried with which client is in the README and in [#25](https://github.com/MAnasLatif/wa-mcp/issues/25).

## Set up with an AI assistant

1. The owner installs the skill `wa-mcp-setup`, with `npx skills add MAnasLatif/wa-mcp --skill wa-mcp-setup -g`, or gives the assistant the link to its `SKILL.md`, and asks it to set up the server.
2. The assistant asks one question at a time: a cloud server or this computer, which AI apps, how many numbers, whether the owner can use a terminal, and for a cloud server the provider and the domain. It repeats the plan with any cost, and waits for a yes.
3. On a cloud server, it creates the machine with the provider's signed-in CLI, or guides the owner through the provider's console, then installs Docker and the release files over SSH. On this computer, it runs only the server, without Caddy, at `http://localhost:3000`.
4. It creates the access token into `.env` without showing it.
5. It starts the server as in "Start the server" and checks the health. It connects the first number with the command on the server and guides its sign-in, because owner pages need a connected account for their PIN. Then it connects the owner's AI apps and gives two or three test prompts.
6. Later, the owner asks the same assistant how to connect another app, add a webhook, catch replies, update or back up, and it answers from the skill.

## Start the server

1. On a server with Docker and a domain, the owner downloads `compose.yaml`, `chromium-seccomp.json` and `env.example` from the latest release, the last one as `.env`, and fills it in.
2. The owner runs `docker compose pull` and `docker compose up --detach`. Compose downloads the published image and Caddy, and Caddy gets the certificate. The server runs only in its Docker image. A developer builds from the source with `compose.dev.yaml` instead.
3. The server starts, or lists every problem by variable name and ends with exit code 1.
4. On `SIGTERM` or `SIGINT` it finishes the requests in progress and ends with exit code 0.

## Connect a client

1. The owner adds the address of the server to an MCP client.
2. The client registers itself and opens the consent page in the owner's browser. A client that cannot use OAuth sends the static token instead, and steps 3 and 4 do not apply.
3. The owner checks the app's name and address, chooses its accounts and whether it may only read or also send, and allows it with a PIN from their own WhatsApp chat, or denies it (see [Confirm on an owner page](#confirm-on-an-owner-page)). With one account, that account is chosen already.
4. The client gets its own tokens, sees only the tools it may use, and renews its tokens by itself.
5. The owner asks a managing client to list or disconnect clients. A disconnected client must ask again.

## Connect a WhatsApp account

```mermaid
sequenceDiagram
    actor Owner
    participant Client as MCP client
    participant Server
    participant WhatsApp

    Owner->>Client: Add my work number
    Client->>Server: Add account
    Server->>WhatsApp: Start a session
    WhatsApp-->>Server: QR code
    Server-->>Client: Temporary sign-in page link
    Client-->>Owner: The link
    Owner->>WhatsApp: Scan with the phone, or enter a pairing code
    WhatsApp-->>Server: Ready
    Server->>Server: Keep the session on the data volume
    Client->>Server: Check status
    Server-->>Client: Connected
```

The link opens a page that shows the current QR code and updates itself, then says "Scan complete" and "Sign-in complete"; it works for 10 minutes and ends with the sign-in. When the owner's only screen is the phone being linked, the client asks for a pairing code for its number instead, and the owner types it on the phone under Linked devices, Link with phone number instead. If the code expires, the client asks for a new one. After ten codes without a scan the account disconnects, and connecting it again gives a new code.

The first account is connected on the server, before any client, because owner pages send their PIN to a connected account (D46). The owner, or the setup assistant, runs `docker compose exec wa-mcp node dist/connect-account.js Personal`, which prints the same sign-in link. Later accounts are added through a client, and the owner never needs the hosting dashboard or a terminal for them.

## Read

1. The client asks for chats, messages, contacts or files of an account. It names the account, or leaves it out to use its own default account.
2. The server checks that the client may use the account.
3. The server returns text unchanged, marked as untrusted data, and files as short-lived links or unmodified content.
4. When a chat has no older messages yet, the server asks the phone for them and says so.

## Send and change

```mermaid
flowchart TD
    request["Client requests an action and names the account"] --> allowed{"Does the client have permission?"}
    allowed -->|No| refused["Refuse, and explain why"]
    allowed -->|Yes| risk{"Which confirmation applies?"}
    risk -->|"Single message, existing chat"| preview["Preview, and the client's own prompt"]
    risk -->|"Destructive, multiple recipients or new recipient"| outside["Approval by the owner outside the conversation"]
    preview -->|Confirmed| run["Run once"]
    outside -->|Approved| run
    preview -->|Declined| stopped["Nothing is sent or changed"]
    outside -->|"Declined or expired"| stopped
    run --> known{"Is the result known?"}
    known -->|Yes| result["Report the result"]
    known -->|No| unknown["Report it as unknown, and never retry"]
```

To write to someone new more than once, the owner approves the contact once: either the first message, with `wa_send_to_new_chat`, or the contact alone, ahead of time, with `wa_approve_contacts`. After that the contact counts as an existing chat, and each message needs only the client's own prompt. The client can list approved contacts and take one back.

## Confirm on an owner page

The approval, webhook and consent pages are confirmed the same way, and show nothing else until then (D45, D46).

```mermaid
flowchart TD
    open["Owner opens the page from the link"] --> reachable{"Is a WhatsApp account connected?"}
    reachable -->|No| connect["The page says to connect an account first"]
    reachable -->|Yes| pick["The page shows only its title and the accounts, with masked numbers. Owner picks one and presses Send PIN"]
    pick --> sent{"Could the PIN be sent?"}
    sent -->|No| phone["The page says to check that the phone is online"]
    phone --> pick
    sent -->|Yes| chat["The PIN arrives in bold in that account's own chat. No client or webhook can see it"]
    chat --> type["Owner types the PIN within 5 minutes and presses Open"]
    type --> right{"Right PIN?"}
    right -->|No| counted["Counted. After five wrong ones the link locks"]
    right -->|Yes| shown["The page now shows its details and form. The PIN message is deleted"]
    shown --> save["Owner saves, approves or allows, with no second confirmation"]
    save --> alert["For a webhook or app change: an alert in the own chat, with a one-time Disable link"]
```

A client may open such a link itself, for example after a message told it to. It sees only the PIN step, and cannot go further, because it cannot read the PIN.

Section 8 of the SRS assigns every change to a row of the table (decisions D27 and D28). A message to a chat in the list, or to the account's own chat, is ordinary. A repeat of the same message within 10 minutes is refused unless the client says it is meant.

## Webhooks

```mermaid
flowchart TD
    ask["Owner asks the client to add a webhook"] --> link["Client gives a one-time link"]
    link --> pin{"PIN from the own chat right?"}
    pin -->|No| retry["Nothing shown. After five wrong ones the link locks"]
    pin -->|Yes| page["Owner enters a name, the web address, and optionally own headers and secret"]
    page --> check{"https and a public address?"}
    check -->|No| fix["The page shows the problem and keeps the input"]
    check -->|Yes| saved["Saved, and an alert with a pause link goes to the owner's own chat"]
    saved --> chats["Owner tells the client which contacts and groups to listen to"]
    chats --> deliver["New messages from those chats reach the endpoint"]
```

1. The receiver checks the owner's token in the headers, or the signature made with the owner's secret.
2. The owner asks the client to add or remove contacts and groups of a webhook, or to listen to all chats, at any time.
3. The owner asks the client how many webhooks there are, or what happened to the deliveries. The client lists them without header values, secrets or content.
4. The owner asks the client to test, pause, resume or delete a webhook. To change the web address, headers or secret, the client gives a link to the same page for that webhook.
5. When the endpoint keeps failing, the server turns the webhook off, and the list says so. The owner fixes the endpoint and asks the client to resume it.

## Session expires

1. The server notices that an account is disconnected. After a lost connection or a failed start it tries again by itself, up to five times, and `wa_list_accounts` shows when.
2. If WhatsApp has revoked the session, or WhatsApp Web was opened elsewhere, it does not try again, and the next call for that account says what to do.
3. The client requests a new QR code or pairing code, and the owner signs in.
4. Other accounts keep working.

## Rename, disconnect or remove an account

- **Rename** changes the owner's name for the account.
- **Disconnect** stops the account and keeps its session, so that it can reconnect without a QR code.
- **Remove** needs approval outside the conversation. It logs the account out, deletes its session from the volume, and deletes its webhooks. An account that is not connected cannot be logged out, so the owner also removes it on the phone under Linked devices.

## Update, back up and move the server

1. The owner reads the release notes, downloads the named files again, and runs the update command. The accounts and clients stay.
2. To go back, the owner sets the earlier version in `IMAGE` and runs the same command.
3. For a backup, the owner stops the server for a moment and copies the volume into one file.
4. To move, the owner stops the old server, restores that file on the new one before its first start, and points the domain at it.
