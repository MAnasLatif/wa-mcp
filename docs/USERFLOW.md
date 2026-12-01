# User Flow

The journeys of the owner and of a client that calls the server. Requirements are in [SRS.md](SRS.md), and the design is in [ARCHITECTURE.md](ARCHITECTURE.md).

**Implemented:** starting the server, connecting a client with a token, signing in to WhatsApp with a QR code, keeping the accounts across restarts, and reading. **Planned:** every other journey.

## Start the server (implemented)

1. On a server with Docker and a domain, the owner downloads `compose.yaml` and `.env.example` from the latest release, as `compose.yaml` and `.env`, and fills in `.env`.
2. The owner runs `docker compose up --detach`. Compose pulls the published image and Caddy, and Caddy gets the certificate. The server runs only in its Docker image. A developer builds from the source with `compose.dev.yaml` instead.
3. The server starts, or lists every problem by variable name and ends with exit code 1.
4. On `SIGTERM` or `SIGINT` it finishes the requests in progress and ends with exit code 0.

## Connect a client (implemented, not yet tested with ChatGPT, Codex and Claude Code)

1. The owner adds the address of the server to an MCP client.
2. The client registers itself and opens the consent page in the owner's browser. A client that cannot use OAuth sends the static token instead, and steps 3 and 4 do not apply.
3. The owner checks the client's name and address, chooses its accounts, what it may do and the account it reads by default, and allows it with the owner password, or denies it.
4. The client gets its own tokens, sees only the tools it may use, and renews its tokens by itself.
5. The owner asks a managing client to list or disconnect clients. A disconnected client must ask again.

## Connect a WhatsApp account (implemented)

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
    Server-->>Client: QR image and temporary page link
    Client-->>Owner: Show the QR code or the link
    Owner->>WhatsApp: Scan with the phone, or enter a pairing code
    WhatsApp-->>Server: Ready
    Server->>Server: Keep the session on the data volume
    Client->>Server: Check status
    Server-->>Client: Connected
```

The link opens a page that shows the current QR code and updates itself until the account is signed in; it works for 10 minutes and ends with the sign-in. When the owner's only screen is the phone being linked, the client asks for a pairing code for its number instead, and the owner types it on the phone under Linked devices, Link with phone number instead. If the code expires, the client asks for a new one. After ten codes without a scan the account disconnects, and connecting it again gives a new code. The owner never needs the hosting dashboard or a terminal.

## Read (chats, messages, contacts and files implemented, permissions planned)

1. The client asks for chats, messages, contacts or files of an account, and names the account.
2. The server checks the permissions of the client.
3. The server returns text unchanged, marked as untrusted data, and files as short-lived links or unmodified content.
4. When a chat has no older messages yet, the server asks the phone for them and says so.

## Send and change (implemented, permissions for each client planned)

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

Section 8 of the SRS assigns every change to a row of the table (decisions D27 and D28). A message to a chat in the list, or to the account's own chat, is ordinary. A repeat of the same message within 10 minutes is refused unless the client says it is meant.

## Session expires (implemented)

1. The server notices that an account is disconnected. After a lost connection or a failed start it tries again by itself, up to five times, and `wa_list_accounts` shows when.
2. If WhatsApp has revoked the session, or WhatsApp Web was opened elsewhere, it does not try again, and the next call for that account says what to do.
3. The client requests a new QR code or pairing code, and the owner signs in.
4. Other accounts keep working.

## Rename, disconnect or remove an account (implemented)

- **Rename** changes the owner's name for the account.
- **Disconnect** stops the account and keeps its session, so that it can reconnect without a QR code.
- **Remove** needs approval outside the conversation. It logs the account out and deletes its session from the volume. An account that is not connected cannot be logged out, so the owner also removes it on the phone under Linked devices.
